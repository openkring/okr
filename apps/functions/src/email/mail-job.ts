// apps/functions/src/email/mail-job.ts
//
// Server-side Serienmail send (spec ideas/2026-08-13-serienmail-ausbau-spec.md §6/§7).
//
// The composer used to run the block loop in the browser: the tab had to stay open and a failed
// block could not be resumed. Now the client writes ONE job document and this trigger performs the
// send, writing progress and the final state back onto the same document — which is also the status
// the composer displays, and (with the per-address Mailtrap events from `/webhooks/mailtrap`) the whole of §6.
//
// Deliberately no batch documents and no scheduler worker: one event-driven function has 540 s,
// which at 500 bcc per block and ~1.1 s between blocks covers far more recipients than any tenant
// list holds. ponytail: single-invocation loop; split into batch docs only if a list ever needs
// more than ~200'000 recipients or the send must survive a mid-run crash.

import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';

import type { EmailLayoutChoice } from '@okr/shared-models';

import { bareAddress, effectiveSender, getAppEmailConfig, getEmailProvider } from '../auth/email-templates';
import { sendEmailViaProvider } from '../auth/email-transport';
import { AttachmentRef, resolveAttachments } from '../auth';
import { composeBody } from './render-email';
import {
  appendedAnswerHtml, AnswerEventLine, BLOCK_PLACEHOLDER, deadlineOutcome, deadlineReached, fillUrl, newStandIn, ownAnswerLinks,
  PER_MAIL_PAUSE_MS, PersonalBlock, personalOutcome, PersonalEntry, sendErrorCode, unsubscribeBlockHtml,
} from './personal-mail.logic';
import { asLayoutChoice } from './render-email.logic';

const REGION = 'europe-west6';
const CF_NAME = 'onMailJob';

export const MailJobCollection = 'mailJobs';

/**
 * Mailtrap/Mailgun accept at most 1000 recipients per message; 500 leaves headroom and keeps a
 * failed block small. ~1.1 s between blocks stays under the per-second rate limit of every plan.
 */
const BCC_BLOCK_SIZE = 500;
const BLOCK_PAUSE_MS = 1100;

/** What the client writes. `state`/`blocks*`/`error` are owned by this function. */
export interface MailJobDoc {
  tenants: string[];
  to: string[];
  cc?: string[];
  bcc?: string[];
  from?: string;
  subject: string;
  /** The mail body; `onMailJob` wraps it in `layout`. Wins over `html`. */
  body?: string;
  layout?: EmailLayoutChoice;
  attachmentName?: string;
  /** Jobs from before the layouts: a finished HTML mail, sent as is while `body` is absent. */
  html?: string;
  attachments?: AttachmentRef[];
  /** A Versand with answer links: one mail per entry (no Bcc), each with its own link. */
  personal?: PersonalEntry[];
  answerEvents?: AnswerEventLine[];
  /**
   * The blocks appended below the body of each personal mail, in this order; every entry needs each block's url.
   * Absent = `['answer']` (a Versand with events, the only personal send before the newsletter).
   */
  blocks?: PersonalBlock[];
  state?: 'pending' | 'sending' | 'sent' | 'failed';
  blocksSent?: number;
  blocksTotal?: number;
  error?: string;
  /** A personal send: class and status of the first failed mail, never its message. */
  errorCode?: string;
  /** The Mailtrap category every mail of the job carries; a Versand sets `mailing.<mailingKey>` (getMailingDeliveries). */
  category?: string;
  /** Set when the Versand had a prospect: its address is cleared from the job once the job is final (F2, spec 1.192). */
  hasProspect?: boolean;
  /** Left of `bcc` / `personal` after the clearing: how many there were. */
  bccCount?: number;
}

/**
 * The update that removes the addresses from a job of a Versand with a prospect, once it reached a final state:
 * `bcc` and the personal entries are emptied, their number kept in `bccCount`. Null for any other job.
 */
export function prospectScrubPatch(job: MailJobDoc): { bcc: string[]; personal?: PersonalEntry[]; bccCount: number } | null {
  if (job.hasProspect !== true) return null;
  const personal = job.personal ?? [];
  return { bcc: [], ...(personal.length > 0 ? { personal: [] } : {}), bccCount: (job.bcc?.length ?? 0) + personal.length };
}

/** The shape of a Versand category: `mailing.<firestore id>`. */
const MAILING_CATEGORY = /^mailing\.([A-Za-z0-9]{1,64})$/;

/**
 * The job's Mailtrap category, or undefined unless it names a Versand of the job's own tenant. Only
 * onMailing writes it (the rules refuse it on a client create); this is the second gate, so a job written
 * some other way can never tie its events to another tenant's Versand. `readMailingTenants` is injectable for the test.
 */
export async function trustedCategory(
  job: Pick<MailJobDoc, 'category'>, tenantId: string,
  readMailingTenants: (mailingKey: string) => Promise<string[] | undefined>,
): Promise<string | undefined> {
  if (typeof job.category !== 'string') return undefined;
  const key = MAILING_CATEGORY.exec(job.category)?.[1];
  if (!key) return undefined;
  const tenants = await readMailingTenants(key);
  return tenants?.length === 1 && tenants[0] === tenantId ? job.category : undefined;
}

/**
 * The one tenant a job belongs to, or undefined unless it names exactly one. The sender check and the
 * layout both read this tenant, and with a second one in `tenants` a client would pick which.
 */
export function mailJobTenant(job: Pick<MailJobDoc, 'tenants'>): string | undefined {
  const tenants = job.tenants;
  if (!Array.isArray(tenants) || tenants.length !== 1) return undefined;
  return typeof tenants[0] === 'string' && tenants[0] ? tenants[0] : undefined;
}

/**
 * The html and text halves of a job. A body is wrapped once for the whole job (every block carries the
 * same content); an old job's html goes out unchanged. A render failure is thrown, so the job ends as
 * `failed` and nothing is sent. `compose` is injectable for the test.
 */
export async function resolveJobContent(
  job: MailJobDoc,
  tenantId: string,
  compose: typeof composeBody = composeBody
): Promise<{ html: string; text: string | undefined }> {
  if (job.body !== undefined) {
    // A body that is not text or holds no text would go out as an empty framed mail: fail the job instead.
    if (typeof job.body !== 'string' || !job.body.trim()) throw new Error('The mail job has an empty body.');
    const { html, text } = await compose(tenantId, { body: job.body, layout: asLayoutChoice(job.layout), attachmentName: job.attachmentName });
    return { html, text };
  }
  if (typeof job.html !== 'string') throw new Error('The mail job has neither a body nor html.');
  return { html: job.html, text: undefined };
}

/**
 * Split the job into the envelopes that actually go out.
 *
 * A message without a `To:` header reads as spam, so every block needs one — but only the FIRST
 * block goes to the real `to`/`cc`; the rest are addressed to the sender, so the org's own mailbox
 * no longer receives one copy per block (the 4.65 §6 defect). No bcc at all is still one message.
 */
export function mailJobBlocks(job: MailJobDoc, from: string): { to: string[]; cc: string[]; bcc: string[] }[] {
  const bcc = job.bcc ?? [];
  const envelopes: { to: string[]; cc: string[]; bcc: string[] }[] = [];
  for (let i = 0; i < bcc.length; i += BCC_BLOCK_SIZE) {
    const first = i === 0;
    envelopes.push({
      to: first ? job.to : [bareAddress(from)],
      cc: first ? job.cc ?? [] : [],
      bcc: bcc.slice(i, i + BCC_BLOCK_SIZE),
    });
  }
  return envelopes.length > 0 ? envelopes : [{ to: job.to, cc: job.cc ?? [], bcc: [] }];
}

/** Updates the progress counter this often during a personal send. */
const PERSONAL_PROGRESS_EVERY = 10;

/** The blocks of a personal job: absent = the answer block only; anything else than a known block refuses the job. */
export function personalBlocks(job: Pick<MailJobDoc, 'blocks'>): PersonalBlock[] {
  if (job.blocks === undefined) return ['answer'];
  const known = Object.keys(BLOCK_PLACEHOLDER);
  if (!Array.isArray(job.blocks) || job.blocks.length === 0 || job.blocks.some((b) => !known.includes(b))) {
    throw new Error('The mail job names no valid personal block.');
  }
  return [...new Set(job.blocks)];
}

/** One entry's url for a block: the answer link or the unsubscribe link. */
function entryUrl(entry: PersonalEntry, block: PersonalBlock): string | undefined {
  return block === 'answer' ? entry.answerUrl : entry.unsubscribeUrl;
}

/**
 * The personal path: one mail per entry, the body plus that person's blocks (answer link, unsubscribe link) in
 * the layout. A failed mail is counted and the others still go out; the job fails only when nothing was sent.
 * An entry without the url of a block is not sent (counted as failed). Past the deadline no further mail is
 * started and the job ends `failed` with the count. `progress.sent` is shared with the caller, so a failure
 * mid-loop still reports how many mails went out. `now` is injectable for the test.
 */
export async function sendPersonal(
  snap: { ref: { update(data: object): Promise<unknown> } },
  job: MailJobDoc, tenantId: string, from: string, provider: string, attachments: Awaited<ReturnType<typeof resolveAttachments>>,
  progress: { sent: number },
  deps: { now?: () => number; send?: typeof sendEmailViaProvider; compose?: typeof composeBody; pauseMs?: number } = {},
): Promise<void> {
  const now = deps.now ?? Date.now;
  const send = deps.send ?? sendEmailViaProvider;
  const pauseMs = deps.pauseMs ?? PER_MAIL_PAUSE_MS;
  const startMs = now();
  const personal = job.personal ?? [];
  const events = job.answerEvents ?? [];
  if (typeof job.body !== 'string' || !job.body.trim()) throw new Error('The mail job has an empty body.');
  const blocks = personalBlocks(job);
  await snap.ref.update({ state: 'sending', blocksTotal: personal.length, blocksSent: 0 });
  const standIn: Record<PersonalBlock, string> = { answer: newStandIn('answer'), unsubscribe: newStandIn('unsubscribe') };
  // a body with Anmeldung blocks holds the answer link itself; else it goes in a block below the body
  const blockHtml = (block: PersonalBlock): string => block === 'answer'
    ? appendedAnswerHtml(job.body as string, standIn.answer, events)
    : unsubscribeBlockHtml(standIn.unsubscribe);
  // composed once for everybody (sanitise, layout, template reads); each mail only swaps in its own links
  const composed = await (deps.compose ?? composeBody)(tenantId, {
    body: (blocks.includes('answer') ? ownAnswerLinks(job.body, standIn.answer) : job.body) + blocks.map(blockHtml).join(''),
    layout: asLayoutChoice(job.layout), attachmentName: job.attachmentName,
  });
  // fail closed, before the first mail: a link that is missing would send everybody a dummy, one in a wrong place
  // could hand the signed links to another host
  for (const block of blocks) {
    if ([composed.html, composed.text].some((half) => half?.includes(BLOCK_PLACEHOLDER[block]))) {
      throw new Error('The layout or the body holds an address that is reserved for the personal links.');
    }
    if (!fillUrl(composed, block, standIn[block], '#')) {
      throw new Error(`The ${block} link is missing from the composed mail, stands in a wrong place, or the layout could pass it on.`);
    }
  }
  let failed = 0;
  let errorCode: string | undefined;
  for (const [i, entry] of personal.entries()) {
    if (deadlineReached(startMs, now())) {
      await snap.ref.update({ blocksSent: progress.sent, ...deadlineOutcome(progress.sent, personal.length), ...(errorCode ? { errorCode } : {}) });
      logger.error(`${CF_NAME}: deadline reached after ${progress.sent}/${personal.length} personal mail(s) (tenant ${tenantId})`);
      return;
    }
    if (i > 0 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    try {
      let mail: { html: string; text?: string } = composed;
      for (const block of blocks) {
        const url = entryUrl(entry, block);
        if (!url) throw new Error(`no ${block} url`);
        const filled = fillUrl(mail, block, standIn[block], url);
        if (!filled) throw new Error(`no place for the ${block} url`);
        mail = filled;
      }
      const { html, text } = mail;
      await send(provider, {
        from, to: [entry.to], ...(job.to[0] ? { replyTo: job.to[0] } : {}), subject: job.subject, html, ...(text !== undefined ? { text } : {}), attachments,
        ...(job.category ? { category: job.category } : {}),
        ...(entry.headers ? { headers: entry.headers } : {}),
      });
      progress.sent++;
    } catch (error) {
      failed++;
      if (!errorCode) {
        errorCode = sendErrorCode(error);          // class and status only: the message may carry an address
        logger.error(`${CF_NAME}: first personal mail failed (${errorCode}) (tenant ${tenantId})`);
      }
    }
    if ((i + 1) % PERSONAL_PROGRESS_EVERY === 0) await snap.ref.update({ blocksSent: progress.sent });
  }
  const outcome = personalOutcome(progress.sent, failed);
  await snap.ref.update({ blocksSent: progress.sent, ...outcome, ...(errorCode ? { errorCode } : {}) });
  logger.info(`${CF_NAME}: sent ${progress.sent} personal mail(s), ${failed} failed (tenant ${tenantId})`);
}

export const onMailJob = onDocumentCreated(
  {
    document: `${MailJobCollection}/{id}`,
    region: REGION,
    timeoutSeconds: 540,
    memory: '512MiB',
    secrets: ['MAILGUN_SMTP_PASSWORD', 'MAILTRAP_APIKEY', 'NETZONE_SMTP_PASSWORD', 'MAILTRAP_TEST_USER', 'MAILTRAP_TEST_PASS', 'SENTRY_FUNCTIONS_DSN'],
  },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    const job = snap.data() as MailJobDoc;
    const tenantId = mailJobTenant(job);
    if (!tenantId) {
      logger.error(`${CF_NAME}: refused job ${snap.id}: it must name exactly one tenant`);
      await snap.ref.update({ state: 'failed', error: 'The mail job must name exactly one tenant.' });
      return;
    }

    let blocksTotal = 1;
    let sent = 0;
    try {
      await processJob();
    } finally {
      // final state reached (sent or failed): no prospect address stays in the job
      const scrub = prospectScrubPatch(job);
      if (scrub) {
        await snap.ref.update(scrub).catch((error: unknown) => logger.error(`${CF_NAME}: job ${snap.id}: addresses not cleared`, { error: String((error as Error)?.message ?? error) }));
      }
    }

    async function processJob(): Promise<void> {
    try {
      // The sender must be on the tenant's domain; a job from a tampered client falls back to the tenant sender.
      const from = effectiveSender(job.from, await getAppEmailConfig(tenantId));
      const category = await trustedCategory(job, tenantId, async (key) =>
        (await getFirestore().collection('mailings').doc(key).get()).data()?.['tenants'] as string[] | undefined);
      if (job.category && !category) logger.warn(`${CF_NAME}: job ${snap.id} carries a category that names no Versand of its tenant; sent without it`);
      job.category = category;
      const personalJob = Array.isArray(job.personal) && job.personal.length > 0;
      const { html, text } = personalJob ? { html: '', text: undefined } : await resolveJobContent(job, tenantId);
      const provider = await getEmailProvider(tenantId);
      // a Versand (onMailing) references its files in the private bucket, below its own tenant only
      const attachments = await resolveAttachments(job.attachments, CF_NAME, `mailings/${tenantId}/`, tenantId);
      if (personalJob) {
        blocksTotal = job.personal?.length ?? 0;
        const progress = { sent: 0 };
        try {
          await sendPersonal(snap, job, tenantId, from, provider, attachments, progress);
        } finally {
          sent = progress.sent;                    // the outer catch reports the true count
        }
        return;
      }
      const blocks = mailJobBlocks(job, from);
      blocksTotal = blocks.length;
      await snap.ref.update({ state: 'sending', blocksTotal, blocksSent: 0 });

      for (const [i, block] of blocks.entries()) {
        if (i > 0) await new Promise((resolve) => setTimeout(resolve, BLOCK_PAUSE_MS));
        await sendEmailViaProvider(provider, {
          from,
          ...block,
          subject: job.subject,
          html,
          ...(text !== undefined ? { text } : {}),
          attachments,
          ...(job.category ? { category: job.category } : {}),
        });
        sent = i + 1;
        await snap.ref.update({ blocksSent: sent });
      }

      await snap.ref.update({ state: 'sent' });
      // Recipient COUNT, not addresses — PII (privacy inventory §7.2).
      logger.info(`${CF_NAME}: sent ${blocksTotal} block(s) to ${(job.bcc?.length ?? 0) + job.to.length} recipient(s) (tenant ${tenantId})`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Not rethrown: a retry would re-send every block that already went out.
      logger.error(`${CF_NAME}: failed after ${sent}/${blocksTotal} block(s) (tenant ${tenantId}): ${message}`);
      await snap.ref.update({ state: 'failed', blocksSent: sent, blocksTotal, error: message });
    }
    }
  },
);
