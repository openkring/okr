// apps/functions/src/workflow/outbox.ts
//
// Side-effect actions of the workflow engine — sendEmail, sendMessage, esign
// (planning/specs/2026-08-15-approval-workflow-spec.md §2).
//
// WHY AN OUTBOX. Every send needs secrets (Mailgun/Mailtrap, MATRIX_BOT_TOKEN, the
// DeepSign set), and a Gen-2 secret is bound to the FUNCTION that uses it. Sending
// straight from the engine would mean binding all of them onto every event producer —
// createExpense, submitForm, the membership sync, every future trigger — where a
// forgotten binding fails at runtime, inside a swallowed rule, i.e. silently.
//
// So the engine writes an intent, and exactly one function (this one) holds the secrets
// and performs it. Firestore trigger retries come for free, and the outbox doubles as the
// per-rule daily send counter.

import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { effectiveSender, getAppEmailConfig, getEmailProvider, isBareAddress } from '../auth/email-templates';
import { EmailAttachment, sendEmailViaProvider } from '../auth/email-transport';
import { activeGroupMemberKeys, ensurePersonInRoom, MATRIX_HOMESERVER, matrixAdminToken, resolveChatRoomForPerson } from '../matrix-simple/shared';
import { logWorkflowActivity } from './activity';
import { matrixBotToken, postGroupChatMessage, sendBotDirectMessage } from './matrix-bot';
import { ALL_ESIGN_SECRETS } from '../esign/shared';
import { startSignatureRun } from '../esign/esign-send-document';
import { renderDocument } from '../pdf/render-document';
import { emitEvent } from './emit';

const REGION = 'europe-west6';
const CF_NAME = 'onWorkflowOutbox';

export const WorkflowOutboxCollection = 'workflow-outbox';

export interface OutboxDoc {
  tenants: string[];
  kind: 'sendEmail' | 'sendMessage' | 'esign' | 'openChat' | 'signContract';
  ruleKey: string;
  day: string;                       // StoreDate — the per-rule daily cap counts on this
  state?: 'pending' | 'sent' | 'failed';
  error?: string;
  /** `transient: '1'`: the `body` is blanked once the row is handled (chat content, TOC 1.139). */
  payload: Record<string, string>;
}

/** One UTF-8 text attachment (e.g. an .ics file) that travels through the outbox. */
export type MailAttachment = { filename: string; contentType: string; content: string };

/** The outbox payload is Record<string,string>, so the bytes travel as base64. {} without an attachment. */
export function attachmentPayload(a: MailAttachment | undefined): Record<string, string> {
  if (!a) return {};
  return {
    attachmentName: a.filename,
    attachmentType: a.contentType,
    attachmentBase64: Buffer.from(a.content, 'utf8').toString('base64'),
  };
}

/** The attachments a payload carries; [] when it has none. */
export function attachmentsOf(payload: Record<string, string>): EmailAttachment[] {
  const base64 = payload['attachmentBase64'];
  if (!base64) return [];
  return [{
    filename: payload['attachmentName'] || 'attachment',
    contentType: payload['attachmentType'] || 'application/octet-stream',
    content: Buffer.from(base64, 'base64'),
  }];
}

const EMAIL_SECRETS = ['MAILGUN_SMTP_PASSWORD', 'MAILTRAP_APIKEY', 'NETZONE_SMTP_PASSWORD', 'MAILTRAP_TEST_USER', 'MAILTRAP_TEST_PASS'];

/**
 * Refuse rather than invent a room.
 *
 * An `openChat` step is fired by a domain event, not by a person opening a chat tab, and it
 * resolves with `create: true` — so without this gate a report against a dissolved group would
 * conjure a brand-new empty room nobody watches, and a report against an ordinary closed group
 * would drag a stranger into it.
 *
 * The gate lives HERE and not in `resolveChatRoomForPerson`, whose other caller
 * (`requestGroupRoomAccess`) deliberately serves non-members of ordinary shared groups —
 * training-course participants and past members reach their group chat that way.
 */
async function assertOpenChatAllowed(groupId: string, personKey: string): Promise<void> {
  const snap = await getFirestore().collection('groups').doc(groupId).get();
  const group = snap.data();
  if (!group) throw new Error(`openChat: group '${groupId}' does not exist`);
  if (group['isArchived']) throw new Error(`openChat: group '${groupId}' is archived`);

  // 'ask' groups are open by definition — Support and Notfall exist to be written to by
  // people who are not on them.
  const chatMode = (group['chatMode'] as string) ?? 'shared';
  if (chatMode === 'ask') return;

  const localpart = personKey.toLowerCase();
  const memberKeys = await activeGroupMemberKeys(groupId);
  // A group admin without a formal membership counts as a member, same as in resolveChatRoomForPerson.
  const adminKeys = ((group['admins'] ?? []) as Array<{ key?: string }>).map((a) => a.key ?? '');
  const isMember = [...memberKeys, ...adminKeys].some((k) => k.toLowerCase() === localpart);
  if (!isMember) {
    throw new Error(`openChat: ${personKey} is not a member of group '${groupId}' (chatMode '${chatMode}')`);
  }
}

export async function dispatch(doc: OutboxDoc): Promise<void> {
  const tenantId = doc.tenants[0] ?? '';
  const p = doc.payload;

  switch (doc.kind) {
    case 'sendEmail': {
      // a payload may name its own sender (travel journals); outside the tenant's mail domain the tenant's own is used
      const from = effectiveSender(p['from'], await getAppEmailConfig(tenantId));
      const replyTo = p['replyTo'] && isBareAddress(p['replyTo']) ? p['replyTo'] : undefined;
      const attachments = attachmentsOf(p);
      await sendEmailViaProvider(await getEmailProvider(tenantId), {
        from,
        ...(replyTo ? { replyTo } : {}),
        to: [p['to']],
        subject: p['subject'],
        html: p['body'],
        template: p['template'] || undefined,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      // Recipient count, not the address — PII (privacy inventory §7.2).
      logger.info(`${CF_NAME}: rule ${doc.ruleKey} mailed 1 recipient (tenant ${tenantId})`);
      return;
    }
    case 'sendMessage': {
      await sendBotDirectMessage(p['matrixUserId'], p['body'], p['txnId']);
      logger.info(`${CF_NAME}: rule ${doc.ruleKey} messaged 1 recipient (tenant ${tenantId})`);
      return;
    }
    case 'esign': {
      await startSignatureRun({
        tenantId,
        storagePath: p['storagePath'],
        documentName: p['documentName'],
        sourceRef: p['relatedKey'],
      });
      logger.info(`${CF_NAME}: rule ${doc.ruleKey} started an esign run for ${p['relatedKey']}`);
      return;
    }
    case 'signContract': {
      try {
        const rendered = await renderDocument({
          templateId: p['templateId'],
          payload: JSON.parse(p['payloadJson'] || '{}'),
          options: { outputFormat: 'pdf', format: 'A4', orientation: 'portrait', filename: p['filename'],
            storageMode: 'persist', metadata: { entityType: 'approval', entityId: p['sourceRef'] } },
        }, 'system', tenantId);
        await startSignatureRun({ tenantId, storagePath: rendered.storagePath, documentName: p['documentName'],
          sourceRef: p['sourceRef'], sendMail: 'all' });
        // DeepSign holds its own copy now. The rendered contract sits in the default bucket under
        // a tenant-readable prefix, so it goes; the esignList record keeps `storagePath` only as
        // metadata (esignDelete removes it with not-found ignored). Cleanup never fails the run.
        try {
          await getStorage().bucket().file(rendered.storagePath).delete({ ignoreNotFound: true });
        } catch (e) {
          logger.warn(`${CF_NAME}: could not delete rendered contract PDF for ${p['sourceRef']}`,
            { error: e instanceof Error ? e.message : String(e) });
        }
      } catch (error) {
        // The member was told "approved, the contract follows" — the chat must hear that it did not.
        await emitEvent('esign.failed', tenantId, p['sourceRef'], { personKey: p['personKey'],
          params: { kind: p['kind'], reason: 'setup', approvalKey: p['sourceRef'].slice('approval.'.length) } });
        throw error;
      }
      logger.info(`${CF_NAME}: rule ${doc.ruleKey} started contract signing for ${p['sourceRef']}`);
      return;
    }
    case 'openChat': {
      // Both tokens live here and nowhere else: a Gen-2 secret binds to the function that uses
      // it, and binding MATRIX_ADMIN_TOKEN onto every event producer is exactly what the
      // outbox exists to avoid.
      const adminToken = matrixAdminToken.value();
      const hostname = new URL(MATRIX_HOMESERVER).hostname.replace('matrix.', '');
      await assertOpenChatAllowed(p['groupId'], p['personKey']);
      const roomId = await resolveChatRoomForPerson(p['groupId'], p['personKey'], hostname, adminToken, { create: true });
      if (!roomId) throw new Error(`openChat: no room for group '${p['groupId']}'`);
      // The reporter must be IN the room before the report lands in it: resolveAskRoom joins the
      // group's members and postGroupChatMessage joins the bot, so without this the one person the
      // conversation is about never sees it — no room in their list, no push, no reply.
      await ensurePersonInRoom(roomId, p['personKey'], hostname, adminToken);
      await postGroupChatMessage(roomId, p['body'], p['txnId'], adminToken);
      logger.info(`${CF_NAME}: rule ${doc.ruleKey} opened a chat with group ${p['groupId']} (tenant ${tenantId})`);
      return;
    }
  }
}

/** The update that blanks a transient body; the row stays as the record of the send. */
export function blankedBody(doc: OutboxDoc): Record<string, string> {
  return doc.payload['transient'] ? { 'payload.body': '' } : {};
}

/**
 * Perform one queued action.
 *
 * A failure is written onto the outbox document and NOT rethrown: a retry storm on a
 * misconfigured provider would re-send every message that did succeed in the same batch.
 * The failed row stays in the collection as the record of what did not happen.
 */
export const onWorkflowOutbox = onDocumentCreated(
  {
    document: `${WorkflowOutboxCollection}/{id}`,
    region: REGION,
    secrets: [...EMAIL_SECRETS, matrixBotToken, matrixAdminToken, ...ALL_ESIGN_SECRETS],
    // headless Chrome for signContract (pdf/generate-document.ts uses the same 2 GiB)
    memory: '2GiB',
    timeoutSeconds: 300,
  },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    const doc = snap.data() as OutboxDoc;

    try {
      await dispatch(doc);
      await snap.ref.update({ state: 'sent', ...blankedBody(doc) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`${CF_NAME}: ${doc.kind} failed for rule ${doc.ruleKey}: ${message}`);
      await snap.ref.update({ state: 'failed', error: message, ...blankedBody(doc) });
      // Nothing in the app reads `workflow-outbox`, so the failed row alone is invisible. The
      // engine's own rejections land in the activity log; the ones that depend on live Matrix
      // or mail state fail HERE, and they are exactly the ones an admin has to hear about —
      // the member has already been told their report went through.
      await logWorkflowActivity(doc.tenants[0] ?? '', { rule: doc.ruleKey, kind: doc.kind, error: message });
    }
  },
);
