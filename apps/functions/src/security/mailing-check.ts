// Mass mailing (spec 1.228 §8a, rules M1–M2).
//
// `recordMassMailing`: a mail to at least MASS_MAILING_MIN (50) unique recipients is recorded as a `massMailing`
// activity of the sender, with the number of recipients (`details.count`), the channel and the key of the
// Versand or mail job. It raises `massMailing` only when a rule fires:
// - M1 mailAfterSuspicious: the sender had a takeover event of at least `low` in the last 24 h;
// - M2 firstMassMailing: the sender sent no mass mailing within 90 days before this one.
// Every mailing of a user also adds its recipients to the sender's hourly counter
// (`security-counters/mailRecipients_<hash16(uid)>_<yyyyMMddHH>`, UTC hour, 7-day TTL on `expireAt`; window: the
// previous plus the current bucket, as export-rows.ts). A mailing is recorded and judged when it alone reaches
// MASS_MAILING_MIN (50), or when it makes the window total cross it (before < 50 <= after), so a send split into
// batches of 49 is still seen once. Any other mailing only counts.
//
// Callers: `sendMailing` (channel `mailing`, key = the mailings doc) and `sendGroupEmail` (`groupMail`, key = the
// job), after their success; the `securityMailJobCreated` trigger (`mailJob`) for a job a user wrote directly
// (the mailJobs rules let privileged and memberAdmin users create one). Jobs written by functions (onMailing,
// sendGroupEmail) are logged at their source and skipped by the trigger.
//
// No address, subject or body ever enters an activity, event or log line: only the count, the channel and the key.
// With a key the activity id is derived from channel and key, so a retried call or a redelivered trigger records
// and raises once (its recipients are counted again: an over-count errs toward detecting). Resolves within ACTIVITY_CHECK_BUDGET_MS and never throws.
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { evaluateMailingRules, MASS_MAILING_MIN } from '@okr/security-event-util';
import { SecurityActivityCollection, SecurityCountersCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { ACTIVITY_LIMIT, checkActivity, countSince } from './activity-check';
import type { ActorContext, CheckedActivity, Decide } from './activity-check';
import { hash16 } from './counters';
import { utcHourOf } from './events';
import type { Geo } from './geo';

export const MASS_MAILING = 'massMailing';
/** M2 looks back on the mass mailings of this window */
const MAILING_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_ID = 128;
const HOUR_MS = 60 * 60 * 1000;
/** the counter docs expire like the export rows counter */
const COUNTER_TTL_MS = 7 * 24 * HOUR_MS;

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
  /** the geo lookup of `ip`, when known already (a trigger: EMPTY_GEO) */
  geo?: Geo;
}

/** The address of one entry: the part in angle brackets if any, trimmed and lowercased. Pure. */
const normalizedAddress = (raw: string): string => {
  const angled = /<([^>]*)>/.exec(raw);
  return (angled ? angled[1] : raw).trim().toLowerCase();
};

/** A header-like list split at `,` and `;`, but never inside double quotes or `<…>` (`"Muster, Hans" <h@x.ch>`). Pure. */
function splitAddressList(list: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  let angled = false;
  for (const ch of list) {
    if (ch === '"' && !angled) quoted = !quoted;
    else if (ch === '<' && !quoted) angled = true;
    else if (ch === '>' && !quoted) angled = false;
    if ((ch === ',' || ch === ';') && !quoted && !angled) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

/** The addresses of a field: a string (comma or semicolon separated), a list of strings or a list of `{ to }`. Pure. */
function addressesOf(value: unknown): string[] {
  if (typeof value === 'string') return splitAddressList(value);
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item === 'string') return splitAddressList(item);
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
 * Whether `uid` sent a mass mailing within 90 days before now, other than the activity `currentId` being judged
 * (recorded before the decision). The actor's context answers it unless it is cut off (ACTIVITY_LIMIT
 * activities); then the sender's own mass mailings are read (index: uid, type, at). A failed read counts as none
 * (M2 fires: `info`, never a missed M1). Never throws.
 */
async function massMailingIn90d(ctx: ActorContext, uid: string, currentId: string, now: Date): Promise<boolean> {
  const other = (a: { okey?: string }): boolean => a.okey !== currentId;
  if (countSince(ctx.activities, MASS_MAILING, MAILING_WINDOW_MS, now, other) > 0) return true;
  if (ctx.activities.length < ACTIVITY_LIMIT) return false;
  try {
    const snap = await getFirestore().collection(SecurityActivityCollection)
      .where('uid', '==', uid).where('type', '==', MASS_MAILING)
      .where('at', '>=', new Date(now.getTime() - MAILING_WINDOW_MS).toISOString())
      .orderBy('at', 'desc').limit(2).get();
    return snap.docs.some((d) => d.id !== currentId);
  } catch (error) {
    logger.warn(`recordMassMailing: reading the mass mailings failed (${safeErrorCode(error)})`);
    return false;
  }
}

const counterRef = (uid: string, hour: string) =>
  getFirestore().collection(SecurityCountersCollection).doc(`mailRecipients_${hash16(uid)}_${hour}`);

const recipientsIn = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Adds `recipients` to the sender's current hourly bucket. Returns the window totals (previous bucket + current)
 * before and after this mailing; undefined when the counter transaction fails (logged with its code only).
 * Never throws.
 */
export async function countMailRecipients(uid: string, recipients: number, now: Date): Promise<{ before: number; after: number } | undefined> {
  const hour = utcHourOf(now);
  const ref = counterRef(uid, hour);
  const [prev, current] = await Promise.all([
    counterRef(uid, utcHourOf(new Date(now.getTime() - HOUR_MS))).get()
      .then((snap) => recipientsIn(snap.get('recipients')), () => 0),
    getFirestore().runTransaction(async (tx) => {
      const before = recipientsIn((await tx.get(ref)).get('recipients'));
      const after = before + recipients;
      tx.set(ref, { kind: 'mailRecipients', hour, recipients: after, expireAt: Timestamp.fromMillis(now.getTime() + COUNTER_TTL_MS) });
      return { before, after };
    }).catch((error: unknown) => {
      logger.warn(`mail recipients: counting failed (${safeErrorCode(error)})`);
      return undefined;
    }),
  ]);
  return current ? { before: prev + current.before, after: prev + current.after } : undefined;
}

/**
 * Counts the mailing of `i.uid` and records it as a mass mailing, raising `massMailing` when M1 or M2 fires, when
 * it alone reaches MASS_MAILING_MIN or makes the sender's window total cross it (see the file header). Without a
 * uid or recipients it returns at once. Never throws.
 */
export async function recordMassMailing(i: MassMailingInput): Promise<void> {
  try {
    if (!i.uid || !(i.recipients > 0)) return;
    const now = new Date();
    const counted = await countMailRecipients(i.uid, i.recipients, now);
    const single = i.recipients >= MASS_MAILING_MIN;
    const crossed = !!counted && counted.before < MASS_MAILING_MIN && MASS_MAILING_MIN <= counted.after;
    if (!single && !crossed) return;
    // a batch that crosses is judged by the window total
    const count = single ? i.recipients : (counted?.after ?? i.recipients);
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
        channel: i.channel, count: String(count),
        ...(counted ? { windowCount: String(counted.after) } : {}),
        ...(key ? { key } : {}),
        ...(i.authType ? { authType: i.authType.slice(0, 32) } : {}),
      },
    };
    // our own id, so the M2 read can leave the mailing being recorded out
    const id = massMailingIdOf(i.channel, key) ?? getFirestore().collection(SecurityActivityCollection).doc().id;
    const decide: Decide = async (ctx) => {
      const r = evaluateMailingRules({
        recipients: count,
        takeoverWithin24h: ctx.takeoverWithin24h,
        massMailingIn90d: await massMailingIn90d(ctx, i.uid, id, now),
      });
      return { type: 'massMailing', rules: r.rules, score: r.score, raise: r.rules.length > 0 };
    };
    await checkActivity(activity, i.ip, decide, { id, onIdTaken: async () => undefined, ...(i.geo ? { geo: i.geo } : {}) });
  } catch (error) {
    logger.warn(`recordMassMailing: ${i.functionName} failed (${safeErrorCode(error)})`);
  }
}
