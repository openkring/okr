// Mass mailing (spec 1.228 §8a, rules M1–M2).
//
// `recordMassMailing`: a mail to at least MASS_MAILING_MIN (50) unique recipients is recorded as a `massMailing`
// activity of the sender, with the number of recipients (`details.count`), the channel and the key of the
// Versand or mail job. It raises `massMailing` only when a rule fires:
// - M1 mailAfterSuspicious: the sender had a takeover event of at least `low` in the last 24 h;
// - M2 firstMassMailing: the sender sent no mass mailing within 90 days before this one.
// Below the threshold nothing is read or recorded.
//
// Callers: `sendMailing` (channel `mailing`, key = the mailings doc) and `sendGroupEmail` (`groupMail`, key = the
// job), after their success; the `securityMailJobCreated` trigger (`mailJob`) for a job a user wrote directly
// (the mailJobs rules let privileged and memberAdmin users create one). Jobs written by functions (onMailing,
// sendGroupEmail) are logged at their source and skipped by the trigger.
//
// No address, subject or body ever enters an activity, event or log line: only the count, the channel and the key.
// With a key the activity id is derived from channel and key, so a retried call or a redelivered trigger records
// and raises once. Resolves within ACTIVITY_CHECK_BUDGET_MS and never throws.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { evaluateMailingRules, MASS_MAILING_MIN } from '@okr/security-event-util';
import { SecurityActivityCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { checkActivity, countSince } from './activity-check';
import type { ActorContext, CheckedActivity, Decide } from './activity-check';
import { hash16 } from './counters';

export const MASS_MAILING = 'massMailing';
/** M2 looks back on the mass mailings of this window */
const MAILING_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
/** the size of the actor's activities in the context (activity-check ACTIVITY_LIMIT): at it, the context may be cut off */
const CONTEXT_LIMIT = 500;
/** mass mailings of all senders read when the context is cut off */
const TYPE_LIMIT = 500;
const MAX_ID = 128;

export type MailingChannel = 'mailing' | 'groupMail' | 'mailJob';

export interface MassMailingInput {
  /** the sender */
  uid: string;
  /** the caller's app tenant */
  tenantId: string;
  /** the number of unique recipients */
  recipients: number;
  channel: MailingChannel;
  ip: string;
  userAgent: string;
  functionName: string;
  /** the mailings doc or the mail job; gives the activity its id (one record per mailing) */
  key?: string;
  impersonatedBy?: string;
  /** the writer type of a trigger (details.authType) */
  authType?: string;
}

/** The address of one entry: the part in angle brackets if any, trimmed and lowercased. Pure. */
const normalizedAddress = (raw: string): string => {
  const angled = /<([^>]*)>/.exec(raw);
  return (angled ? angled[1] : raw).trim().toLowerCase();
};

/** The addresses of a field: a string (comma or semicolon separated), a list of strings or a list of `{ to }`. Pure. */
function addressesOf(value: unknown): string[] {
  if (typeof value === 'string') return value.split(/[,;]/);
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item === 'string') return item.split(/[,;]/);
    const to = (item as { to?: unknown } | null)?.to;
    return typeof to === 'string' ? [to] : [];
  });
}

/** The number of unique addresses (trimmed, case-insensitive) across all fields given, e.g. to, cc and bcc. Pure. */
export function uniqueRecipientCount(...fields: unknown[]): number {
  return new Set(fields.flatMap(addressesOf).map(normalizedAddress).filter((a) => !!a)).size;
}

/** The activity id of a mailing with a key (`mailing_<hash16(channel:key)>`), else undefined. Pure. */
export const massMailingIdOf = (channel: MailingChannel, key: string | undefined): string | undefined =>
  key ? `mailing_${hash16(`${channel}:${key}`)}` : undefined;

/**
 * Whether `uid` sent a mass mailing within 90 days before now. The actor's context answers it unless it is cut
 * off (CONTEXT_LIMIT activities), then the mass mailings since then are read (index: type, at). A failed or
 * capped read counts as none (M2 fires: `info`, never a missed M1). Never throws.
 */
async function massMailingIn90d(ctx: ActorContext, uid: string, now: Date): Promise<boolean> {
  if (countSince(ctx.activities, MASS_MAILING, MAILING_WINDOW_MS, now) > 0) return true;
  if (ctx.activities.length < CONTEXT_LIMIT) return false;
  try {
    const snap = await getFirestore().collection(SecurityActivityCollection)
      .where('type', '==', MASS_MAILING).where('at', '>=', new Date(now.getTime() - MAILING_WINDOW_MS).toISOString())
      .orderBy('at', 'desc').limit(TYPE_LIMIT).get();
    return snap.docs.some((d) => (d.data() as SecurityActivityModel).uid === uid);
  } catch (error) {
    logger.warn(`recordMassMailing: reading the mass mailings failed (${safeErrorCode(error)})`);
    return false;
  }
}

/**
 * Records a mass mailing of `i.uid` and raises `massMailing` when M1 or M2 fires (see the file header). Below
 * MASS_MAILING_MIN recipients, or without a uid, it returns at once. Never throws.
 */
export async function recordMassMailing(i: MassMailingInput): Promise<void> {
  try {
    if (!i.uid || !(i.recipients >= MASS_MAILING_MIN)) return;
    const now = new Date();
    const key = (i.key ?? '').slice(0, MAX_ID);
    const activity: CheckedActivity = {
      type: MASS_MAILING,
      tenants: i.tenantId ? [i.tenantId] : [],
      uid: i.uid.slice(0, MAX_ID),
      at: now.toISOString(),
      ip: i.ip,
      userAgent: (i.userAgent ?? '').slice(0, 512),
      functionName: i.functionName,
      ...(key ? { target: key } : {}),
      ...(i.impersonatedBy ? { impersonatedBy: i.impersonatedBy.slice(0, MAX_ID) } : {}),
      details: {
        channel: i.channel, count: String(i.recipients),
        ...(key ? { key } : {}),
        ...(i.authType ? { authType: i.authType.slice(0, 32) } : {}),
      },
    };
    const decide: Decide = async (ctx) => {
      const r = evaluateMailingRules({
        recipients: i.recipients,
        takeoverWithin24h: ctx.takeoverWithin24h,
        massMailingIn90d: await massMailingIn90d(ctx, i.uid, now),
      });
      return { type: 'massMailing', rules: r.rules, score: r.score, raise: r.rules.length > 0 };
    };
    const id = massMailingIdOf(i.channel, key);
    await checkActivity(activity, i.ip, decide, id ? { id, onIdTaken: async () => undefined } : {});
  } catch (error) {
    logger.warn(`recordMassMailing: ${i.functionName} failed (${safeErrorCode(error)})`);
  }
}
