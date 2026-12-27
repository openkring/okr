// apps/functions/src/workflow/firestore-deps.ts
//
// The Firestore implementation of WorkflowDeps
// (planning/specs/2026-08-12-workflow-trigger-rules-design.md).
//
// Every query filters on ONE indexed equality field and narrows the rest in memory.
// The result sets are tiny (a handful of rules per tenant, the ownerships/invoices of
// one person) and this keeps the feature from needing new composite indexes — the
// firestore.indexes.json file is known to drift from the deployed set.

import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';

import { AddressModel, ApprovalCollection, ApprovalModel, ApprovalModelName, AvatarInfo, ContractCollection, ContractKindCollection, DeliveryChannel, EsignCollection, TaskModel, WorkflowRuleCollection } from '@okr/shared-models';
import { DateFormat, getTodayStr, pickCurrentFavoritePostal, zurichStoreDate } from '@okr/shared-util-core';
import { getTaskIndex } from '@okr/project-task-util';

import { fileSignedContract } from '../contract/file-contract';
import { appBaseUrl } from '../alias/tenant-domains';
import { PostalAddress, formatPostalAddress } from '../contract/contract-request.util';
import { shiftDaysBack } from '../auth/account-sync.decide';
import { serverHostname } from '../matrix-simple/shared';
import { renderDocument } from '../pdf';
import { SYSTEM_AUTHOR, logWorkflowActivity } from './activity';
import { channelsFrom } from './delivery-prefs';
import { OutboxDoc, WorkflowOutboxCollection } from './outbox';
import { ContractKindDoc, InvoiceDoc, InvoiceWithPositions, LetterPdfResult, NewTask, OwnershipDoc, ResponsibilityDoc, WorkflowDeps, WorkflowRuleDoc } from './types';

const CF_NAME = 'workflow';

export { SYSTEM_AUTHOR };

/** '@workflow/messages.exitTreasurer' → module 'workflow/messages', key 'exitTreasurer'. */
export function splitMessageKey(messageKey: string): { module: string; key: string } {
  const bare = messageKey.startsWith('@') ? messageKey.slice(1) : messageKey;
  const dot = bare.indexOf('.');
  if (dot < 0) return { module: '', key: bare };
  return { module: bare.slice(0, dot), key: bare.slice(dot + 1) };
}

/**
 * Cloud Functions have no Transloco, so the message is read from the same Firestore
 * i18n rows the CMS edits: the tenant override wins, the default catalog is the
 * fallback, and an unknown key degrades to itself (visible, not silent).
 *
 * German by default — a task name is written once, for one assignee, and every tenant today
 * runs on the default language. A document passes the language of its template.
 */
export async function translateMessage(
  tenantId: string, messageKey: string, params: Record<string, string>, language = 'de',
): Promise<string> {
  if (!messageKey) return '';
  const db = getFirestore();
  const { module, key } = splitMessageKey(messageKey);

  const read = async (collection: string, extra?: [string, string]): Promise<string> => {
    let query = db.collection(collection).where('key', '==', key).where('module', '==', module);
    if (extra) query = query.where(extra[0], '==', extra[1]);
    const snap = await query.limit(5).get();
    const row = snap.docs.map((d) => d.data()).find((d) => !d['isArchived']);
    return (row?.[language] as string | undefined) ?? '';
  };

  const text = (await read('i18nTenantOverride', ['tenantId', tenantId])) || (await read('i18nDefault')) || messageKey;
  // single braces: translateAll()/Transloco would consume {{…}} params before this text
  // ever reaches the engine (see the i18n skill), so the placeholders are {name},
  // {category}, {fromCategory}. An unknown placeholder is left standing, not blanked.
  // trimmed: a report started outside a trip leaves '{tripName}' empty, and a message must not
  // end in the dangling space that would leave behind
  return text.replaceAll(/\{(\w+)\}/g, (match, key: string) => params[key] ?? match).trim();
}

/**
 * Queue a side effect for `onWorkflowOutbox`, which is the only function holding the mail
 * / Matrix / DeepSign secrets. See outbox.ts for why the engine does not send directly.
 */
async function enqueue(
  db: FirebaseFirestore.Firestore,
  tenantId: string,
  ruleKey: string,
  kind: OutboxDoc['kind'],
  payload: Record<string, string>,
): Promise<void> {
  const doc: OutboxDoc = {
    tenants: [tenantId],
    kind,
    ruleKey,
    day: getTodayStr(DateFormat.StoreDate),
    state: 'pending',
    payload,
  };
  await db.collection(WorkflowOutboxCollection).add(doc);
  logger.info(`${CF_NAME}: queued ${kind} for rule ${ruleKey} (tenant ${tenantId})`);
}

/** AvatarInfo for a user document (the tenant-admin fallback). */
function avatarFromUser(u: Record<string, unknown>): AvatarInfo {
  return {
    key: (u['personKey'] as string) ?? '',
    name1: (u['firstName'] as string) ?? '',
    name2: (u['lastName'] as string) ?? '',
    modelType: 'person',
    type: '',
    subType: '',
    label: '',
  };
}

/** The current postal address of a person or an organisation; `parentKey` is 'person.<okey>' or 'org.<okey>'. */
export async function readPostalAddress(parentKey: string, tenantId: string): Promise<PostalAddress | undefined> {
  const snap = await getFirestore().collection('addresses').where('parentKey', '==', parentKey).get();
  // the CURRENT favorite only — never a past or future residence (spec 1.164 §7.3)
  const rows = snap.docs.map((d) => ({ ...d.data(), okey: d.id }) as AddressModel)
    .filter((a) => (a.tenants ?? []).includes(tenantId));
  const current = pickCurrentFavoritePostal(rows, zurichStoreDate());
  const postal = formatPostalAddress(current as unknown as Record<string, unknown> | undefined);
  return postal && { ...postal, countryCode: current?.countryCode ?? '' };
}

export function createFirestoreDeps(): WorkflowDeps {
  const db = getFirestore();

  return {
    async rules(tenantId, event): Promise<WorkflowRuleDoc[]> {
      const snap = await db.collection(WorkflowRuleCollection).where('event', '==', event).get();
      return snap.docs
        .map((d) => ({ ...(d.data() as WorkflowRuleDoc), okey: d.id }))
        .filter((r) => !r.isArchived)
        .filter((r) => ((r as unknown as { tenants?: string[] }).tenants ?? []).includes(tenantId));
    },

    async ownerships(personKey, tenantId): Promise<OwnershipDoc[]> {
      const snap = await db.collection('ownerships').where('ownerKey', '==', personKey).get();
      return snap.docs
        .map((d) => d.data() as OwnershipDoc & { tenants?: string[]; ownerModelType?: string })
        .filter((o) => (o.tenants ?? []).includes(tenantId) && o.ownerModelType !== 'org');
    },

    async invoices(personKey, tenantId): Promise<InvoiceDoc[]> {
      const snap = await db.collection('invoices').where('receiver.key', '==', personKey).get();
      return snap.docs
        .map((d) => d.data() as InvoiceDoc & { tenants?: string[] })
        .filter((i) => (i.tenants ?? []).includes(tenantId));
    },

    async contractKind(kind, tenantId): Promise<ContractKindDoc | undefined> {
      const d = (await db.collection(ContractKindCollection).doc(kind).get()).data();
      if (!d || !((d['tenants'] as string[]) ?? []).includes(tenantId)) return undefined;
      return d as ContractKindDoc;
    },

    async postalAddressFor(personKey, tenantId): Promise<PostalAddress | undefined> {
      const postal = await readPostalAddress(`person.${personKey}`, tenantId);
      return postal && { street: postal.street, zipCity: postal.zipCity };
    },

    async hasEsignRun(sourceRef): Promise<boolean> {
      const snap = await db.collection(EsignCollection).where('sourceRef', '==', sourceRef).get();
      return snap.docs.some((d) => !['rejected', 'withdrawn', 'error'].includes(String(d.data()['documentStatus'] ?? '')));
    },

    async contractBySourceRef(sourceRef, tenantId): Promise<string | undefined> {
      const snap = await db.collection(ContractCollection).where('sourceRef', '==', sourceRef).get();
      return snap.docs.find((d) => ((d.data()['tenants'] as string[]) ?? []).includes(tenantId))?.id;
    },

    fileSignedContract,

    appBaseUrl,

    async queueContractSigning(r): Promise<void> {
      // Deterministic id: a re-fired approval.decided before the outbox dispatches (so before an
      // esign doc exists for hasEsignRun to find) must not queue a second signing.
      const id = `signContract_${r.sourceRef.replace(/[^A-Za-z0-9_-]/g, '_')}`;
      const doc: OutboxDoc = {
        tenants: [r.tenantId],
        kind: 'signContract',
        ruleKey: r.ruleKey,
        day: getTodayStr(DateFormat.StoreDate),
        state: 'pending',
        payload: {
          templateId: r.templateId, payloadJson: JSON.stringify(r.payload), filename: r.filename,
          documentName: r.documentName, sourceRef: r.sourceRef, personKey: r.personKey, kind: r.kind,
        },
      };
      try {
        await db.collection(WorkflowOutboxCollection).doc(id).create(doc);
      } catch (e) {
        if ((e as { code?: number }).code === 6) {   // gRPC ALREADY_EXISTS
          logger.info(`${CF_NAME}: signContract already queued for ${r.sourceRef} (tenant ${r.tenantId})`);
          return;
        }
        throw e;
      }
      logger.info(`${CF_NAME}: queued signContract for rule ${r.ruleKey} (tenant ${r.tenantId})`);
    },

    async responsibility(key, tenantId): Promise<ResponsibilityDoc | undefined> {
      const snap = await db.collection('responsibilities').doc(key).get();
      if (!snap.exists) return undefined;
      const data = snap.data() as ResponsibilityDoc & { tenants?: string[] };
      if (!(data.tenants ?? []).includes(tenantId)) return undefined;
      return { ...data, okey: snap.id };
    },

    async groupAdmin(roleName, tenantId): Promise<AvatarInfo | undefined> {
      const snap = await db.collection('groups').doc(roleName).get();
      if (!snap.exists) return undefined;
      const data = snap.data() as { admins?: AvatarInfo[]; tenants?: string[] };
      if (!(data.tenants ?? []).includes(tenantId)) return undefined;
      return data.admins?.[0];
    },

    async tenantAdmin(tenantId): Promise<AvatarInfo | undefined> {
      const snap = await db.collection('users').where('roles.admin', '==', true).get();
      const admin = snap.docs
        .map((d) => d.data() as Record<string, unknown>)
        .find((u) => ((u['tenants'] as string[]) ?? []).includes(tenantId));
      return admin ? avatarFromUser(admin) : undefined;
    },

    async hasOpenTask(relatedKey, assigneeKey, tenantId): Promise<boolean> {
      if (!relatedKey) return false;
      const snap = await db.collection('tasks').where('relatedKey', '==', relatedKey).get();
      return snap.docs
        .map((d) => d.data() as Record<string, unknown>)
        .some((t) =>
          !t['isArchived'] &&
          t['state'] !== 'done' &&
          (t['completionDate'] ?? '') === '' &&
          ((t['assignee'] as AvatarInfo | undefined)?.key ?? '') === assigneeKey &&
          ((t['tenants'] as string[]) ?? []).includes(tenantId));
    },

    async createTask(t: NewTask): Promise<void> {
      const task = new TaskModel(t.tenantId);
      task.name = t.name;
      task.author = SYSTEM_AUTHOR;
      task.assignee = t.assignee;
      // shiftDaysBack with a negative offset shifts forward — the only date arithmetic
      // helper in the functions app, reused rather than duplicated.
      task.dueDate = t.dueInDays > 0 ? shiftDaysBack(getTodayStr(DateFormat.StoreDate), -t.dueInDays) : '';
      task.relatedModelType = t.relatedModelType;
      task.relatedKey = t.relatedKey;
      task.linkKey = t.linkKey ?? '';
      task.linkModelType = task.linkKey.split('.')[0] ?? '';
      task.links = t.links ?? [];
      task.notes = t.notes ?? '';
      task.index = getTaskIndex(task);
      const { okey, ...doc } = task;   // okey is the document id, never a field
      void okey;
      await db.collection('tasks').add(doc);
      logger.info(`${CF_NAME}: opened task "${task.name}" for ${t.assignee.key} (${t.relatedKey})`);
    },

    async avatarFor(personKey, tenantId): Promise<AvatarInfo | undefined> {
      if (!personKey) return undefined;
      const snap = await db.collection('persons').doc(personKey).get();
      if (!snap.exists) return undefined;
      const p = snap.data() as Record<string, unknown>;
      if (!((p['tenants'] as string[]) ?? []).includes(tenantId)) return undefined;
      return {
        key: snap.id,
        name1: (p['firstName'] as string) ?? '',
        name2: (p['lastName'] as string) ?? '',
        modelType: 'person',
        type: '',
        subType: '',
        label: '',
      };
    },

    async emailFor(personKey, tenantId): Promise<string> {
      if (!personKey) return '';
      // addresses.parentKey is the PREFIXED key — 'person.<okey>', not the raw okey.
      const snap = await db.collection('addresses').where('parentKey', '==', `person.${personKey}`).get();
      const emails = snap.docs
        .map((d) => d.data() as Record<string, unknown>)
        .filter((a) => !a['isArchived'] && a['addressChannel'] === 'email' && ((a['tenants'] as string[]) ?? []).includes(tenantId))
        .filter((a) => ((a['email'] as string) ?? '').length > 0);
      const favorite = emails.find((a) => a['isFavorite'] === true) ?? emails[0];
      return (favorite?.['email'] as string) ?? '';
    },

    async matrixIdFor(personKey): Promise<string> {
      // The localpart is the person okey, lowercased (matrix-simple/shared.ts). A person
      // with no user account has no Matrix account either.
      if (!personKey) return '';
      const snap = await db.collection('users').where('personKey', '==', personKey).limit(1).get();
      if (snap.empty) return '';
      return `@${personKey.toLowerCase()}:${serverHostname()}`;
    },

    async deliveryChannelsFor(personKey, tenantId, source): Promise<DeliveryChannel[]> {
      try {
        if (personKey) {
          // No .limit(1): a person can hold an account in several tenants, and this reads the
          // document's CONTENT — the wrong tenant's preference would decide the delivery here.
          // Narrowed in memory (see the file header) so no composite index is needed.
          const snap = await db.collection('users').where('personKey', '==', personKey).get();
          const doc = snap.docs.find((d) => ((d.data()['tenants'] as string[]) ?? []).includes(tenantId));
          if (doc) return channelsFrom(doc.data(), undefined, source);
        }
        // no account: the tenant's default, never «off» (channelsFrom)
        const config = await db.collection('app-config').doc(tenantId).get();
        return channelsFrom(undefined, config.data(), source);
      } catch (error) {
        // better one notification too many than one lost (spec 1.241 §8)
        logger.warn(`${CF_NAME}: could not read the delivery settings of ${personKey}, using the default`, error);
        return channelsFrom(undefined, undefined, source);
      }
    },

    async generateLetterPdf(req): Promise<LetterPdfResult> {
      // uid is stamped into the storage path (generated-docs/<tenantId>/<uid>/...) and the
      // DocGenerationModel audit record; SYSTEM_AUTHOR.key is '' which would leave a double
      // slash in the storage path and an empty userId in the audit trail, so use a stable
      // literal instead of the empty system-avatar key.
      const result = await renderDocument(
        {
          templateId: req.templateId,
          payload: req.payload,
          options: {
            outputFormat: 'pdf',
            format: 'A4',
            orientation: 'portrait',
            filename: req.filename,
            storageMode: 'persist',
            metadata: { entityType: req.entityId.split('.')[0] ?? '', entityId: req.entityId },
          },
        },
        'system',
        req.tenantId,
      );
      return { url: result.url, storagePath: result.storagePath };
    },

    async loadInvoice(okey, tenantId): Promise<InvoiceWithPositions | undefined> {
      if (!okey) return undefined;
      const doc = await db.collection('invoices').doc(okey).get();
      const invoice = doc.data() as Record<string, unknown> | undefined;
      if (!invoice || invoice['isArchived'] === true) return undefined;
      if (!((invoice['tenants'] as string[]) ?? []).includes(tenantId)) return undefined;
      // InvoicePositionModel.invoiceKey (added for postMemberFees, 2026-09-17) links a position
      // back to its invoice; Bexio-sourced invoices have no local positions, so this can still
      // return an empty list for them.
      const posSnap = await db.collection('invoice-positions').where('invoiceKey', '==', okey).get();
      const positions = posSnap.docs
        .map((d) => d.data() as Record<string, unknown>)
        .filter((p) => p['isArchived'] !== true)
        .filter((p) => ((p['tenants'] as string[]) ?? []).includes(tenantId));
      return { invoice: { ...invoice, okey }, positions };
    },

    async sendCount(tenantId, ruleKey, today): Promise<number> {
      // The outbox IS the counter — one row per intent, stamped with the day.
      const snap = await db.collection(WorkflowOutboxCollection).where('ruleKey', '==', ruleKey).get();
      return snap.docs
        .map((d) => d.data() as { tenants?: string[]; day?: string })
        .filter((o) => (o.tenants ?? []).includes(tenantId) && o.day === today)
        .length;
    },

    async sendEmail(mail): Promise<void> {
      await enqueue(db, mail.tenantId, mail.ruleKey, 'sendEmail', {
        to: mail.to, subject: mail.subject, body: mail.body, template: mail.template,
      });
    },

    async sendChatMessage(msg): Promise<void> {
      await enqueue(db, msg.tenantId, msg.ruleKey, 'sendMessage', {
        matrixUserId: msg.matrixUserId, body: msg.body, txnId: msg.txnId,
      });
    },

    async openChatRoom(req): Promise<void> {
      await enqueue(db, req.tenantId, req.ruleKey, 'openChat', {
        groupId: req.groupId, personKey: req.personKey, body: req.body, txnId: req.txnId,
      });
    },

    async startEsign(req): Promise<void> {
      await enqueue(db, req.tenantId, req.ruleKey, 'esign', {
        storagePath: req.storagePath,
        documentName: req.documentName || req.relatedKey,
        // DeepSign picks the signees out of the PDF's predefined fields, so the resolved
        // responsible person is recorded as the initiator, not as a signee.
        signeePersonKey: req.signee.key,
        relatedKey: req.relatedKey,
      });
    },

    async hasPendingApproval(subjectKey, kind, tenantId): Promise<boolean> {
      const snap = await db.collection(ApprovalCollection).where('subjectKey', '==', subjectKey).get();
      return snap.docs
        .map((d) => d.data() as Record<string, unknown>)
        .some((a) =>
          !a['isArchived'] &&
          a['state'] === 'pending' &&
          (a['kind'] ?? '') === kind &&
          ((a['tenants'] as string[]) ?? []).includes(tenantId));
    },

    async createApproval(a): Promise<void> {
      const approval = new ApprovalModel(a.tenantId);
      approval.kind = a.kind;
      approval.subjectModelType = a.subjectModelType;
      approval.subjectKey = a.subjectKey;
      approval.subjectName = a.subjectName;
      approval.requestedBy = a.requestedBy;
      approval.approver = a.approver;
      approval.ruleKey = a.ruleKey;
      approval.writeBack = a.writeBack;
      approval.requestDate = getTodayStr(DateFormat.StoreDateTime);   // spec 1.88 §4.2
      approval.index = `k:${a.kind} s:${a.subjectKey} n:${a.subjectName}`.toLowerCase();

      const approvalRef = db.collection(ApprovalCollection).doc();
      const batch = db.batch();

      // No approver means no second pair of eyes was found: the approval is created so it
      // is visible in the admin's unassigned filter, but there is nobody to task.
      if (a.approver?.key) {
        const task = new TaskModel(a.tenantId);
        task.name = a.taskName;
        task.author = SYSTEM_AUTHOR;
        task.assignee = a.approver;
        task.dueDate = a.dueInDays > 0 ? shiftDaysBack(getTodayStr(DateFormat.StoreDate), -a.dueInDays) : '';
        task.relatedModelType = ApprovalModelName;
        task.relatedKey = `${ApprovalModelName}.${approvalRef.id}`;
        task.index = getTaskIndex(task);
        const { okey: taskOkey, ...taskDoc } = task;
        void taskOkey;
        const taskRef = db.collection('tasks').doc();
        batch.set(taskRef, taskDoc);
        approval.taskKey = taskRef.id;
      }

      const { okey, ...doc } = approval;
      void okey;
      batch.set(approvalRef, doc);
      // One batch, so an approval can never exist without its task or the other way round.
      await batch.commit();
      logger.info(`${CF_NAME}: approval ${approvalRef.id} (${a.kind}) for ${a.subjectKey} → ${a.approver?.key ?? 'unassigned'}`);
    },

    translate: translateMessage,

    async logActivity(tenantId, payload): Promise<void> {
      await logWorkflowActivity(tenantId, payload);
    },
  };
}
