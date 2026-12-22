// The `denials` step of the security sweep (spec 1.228 §5, rules D2–D6): turns the hourly denial counter docs
// of denials.ts into `callDenied` events. D1 is raised by recordDenial itself and is not part of this step.
//
// - «In 1 h» = the counter docs updated in the last 60 minutes, summed per subject (so up to about 2 h of denials).
// - A finding is claimed per base rule (`denied_<by>_<hash16(subject)>_<rule>_<yyyyMMddHH>`) and raised again only
//   when its count grew. The hour is that of the subject's newest doc, as in the event's dedupe key.
// - Observe-only (spec change 5): for 14 days after the first run of this step (`deniedObserveSince` on the health
//   doc, set once) the events get severity `info`, `details.observeOnly: 'true'` and no push.
// - The uid and the ip docs are read one by one, each with its own limit: a flood of rotating addresses must not
//   push out a member (as Plan B's counter groups). The field is `denyBy`, not `by`, so Plan B's `by == 'ip'` read
//   never sees a denial doc.
// - The operator's own logins (`owner_…` uids) are skipped (isOwnAccountSubject); D1 still covers them.
// - Logs carry error codes only, never a uid or IP.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { DENIAL_CODES, evaluateDenials } from '@okr/security-event-util';
import type { DenialCode, DenialRuleId, DenialSample } from '@okr/security-event-util';
import { SecurityCountersCollection, UserCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { takeoverWithin24hOf, withinBudget } from './activity-check';
import { claimedCounts, claimFinding, hash16, releaseFinding } from './counters';
import { utcHourOf } from './events';
import { HEALTH_DOC_ID } from './operator-push';
import { raiseAndNotify } from './raise-and-notify';
import { forEachInTime, reportTruncated, SWEEP_NAME, takeTurns, throwCollected } from './sweep-step';
import type { SweepContext } from './sweep-step';

/** Denial counter docs read per run and group (spec §4.8: every read is bounded). */
export const DENIAL_COUNTER_LIMIT = 2000;
/** D2–D4 raise observe-only for this long after the first run of the step. */
export const OBSERVE_MS = 14 * 24 * 60 * 60 * 1000;
const WINDOW_MS = 60 * 60_000;
/** labels named in `details.functions` */
const MAX_FUNCTIONS = 10;
type DenyBy = 'uid' | 'ip';
/** each group's name in the health doc */
const READ_NAMES: Readonly<Record<DenyBy, string>> = { uid: 'deniedUid', ip: 'deniedIp' };

type BaseRule = Extract<DenialRuleId, 'deniedBurst' | 'notFoundProbe' | 'unauthBurst'>;

/** The code each base rule counts: its claim count. */
const BASE_RULES: Readonly<Record<BaseRule, DenialCode>> = {
  deniedBurst: 'permission-denied', notFoundProbe: 'not-found', unauthBurst: 'unauthenticated',
};
const isBaseRule = (rule: DenialRuleId): rule is BaseRule => rule in BASE_RULES;

/**
 * The operator's own logins, one per tenant (`owner_bka`, `owner_bkg`, …). Their denials come from developing the
 * system, so D2–D4 skip them (owner, 2026-12-22); D1 (admin callables) and every other rule still watch them. Only the
 * Admin SDK chooses a uid, so no sign-up can take this prefix.
 */
export const OWN_ACCOUNT_UID_PREFIX = 'owner_';

/** Whether D2–D4 skip this subject: a uid of the operator's own logins. Pure. */
export const isOwnAccountSubject = (s: Pick<DenialSubject, 'by' | 'subject'>): boolean =>
  s.by === 'uid' && s.subject.startsWith(OWN_ACCOUNT_UID_PREFIX);

/** One subject's denials of the window. */
export interface DenialSubject extends DenialSample {
  /** the uid, or the network of the IP */
  subject: string;
  /** updatedAt of its newest doc */
  at: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The counter docs merged per subject: their counts summed, impersonated when any doc says so. Pure. */
export function denialSubjects(docs: readonly Record<string, unknown>[]): DenialSubject[] {
  const out = new Map<string, DenialSubject>();
  for (const doc of docs) {
    const by = doc['denyBy'];
    if (doc['kind'] !== 'callDenied' || (by !== 'uid' && by !== 'ip')) continue;
    const subject = doc[by];
    const updatedAt = typeof doc['updatedAt'] === 'string' ? doc['updatedAt'] : '';
    if (typeof subject !== 'string' || subject === '' || !isRecord(doc['n'])) continue;
    const key = `${by}|${subject}`;
    const s = out.get(key) ?? {
      by, subject, at: '', impersonated: false,
      counts: Object.fromEntries(DENIAL_CODES.map((c) => [c, {}])) as DenialSample['counts'],
    };
    out.set(key, s);
    if (updatedAt > s.at) s.at = updatedAt;
    if (doc['imp'] === true) s.impersonated = true;
    for (const code of DENIAL_CODES) {
      const byLabel = doc['n'][code];
      if (!isRecord(byLabel)) continue;
      for (const [label, n] of Object.entries(byLabel)) {
        if (typeof n === 'number' && Number.isFinite(n) && n > 0) s.counts[code][label] = (s.counts[code][label] ?? 0) + n;
      }
    }
  }
  return [...out.values()];
}

const totalOf = (byLabel: Record<string, number>): number => Object.values(byLabel).reduce((a, n) => a + n, 0);

/** The labels with the most denials over all codes, at most MAX_FUNCTIONS, ties by name. Pure. */
export function topFunctions(s: DenialSample): string[] {
  const sums = new Map<string, number>();
  for (const code of DENIAL_CODES) for (const [label, n] of Object.entries(s.counts[code])) sums.set(label, (sums.get(label) ?? 0) + n);
  return [...sums].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0)).slice(0, MAX_FUNCTIONS).map(([label]) => label);
}

const claimKeyOf = (s: DenialSubject, rule: BaseRule): string =>
  `denied_${s.by}_${hash16(s.subject)}_${rule}_${utcHourOf(new Date(s.at))}`;

const ruleCount = (s: DenialSubject, rule: BaseRule): number => totalOf(s.counts[BASE_RULES[rule]]);

/** The denial docs of one group updated at or after `since`, newest first. Index: kind, denyBy, updatedAt DESC. */
async function readDenialCounters(by: DenyBy, since: Date): Promise<{ docs: Record<string, unknown>[]; truncated: boolean }> {
  const snap = await getFirestore().collection(SecurityCountersCollection)
    .where('kind', '==', 'callDenied').where('denyBy', '==', by).where('updatedAt', '>=', since.toISOString())
    .orderBy('updatedAt', 'desc').limit(DENIAL_COUNTER_LIMIT + 1).get();
  return { docs: snap.docs.slice(0, DENIAL_COUNTER_LIMIT).map((d) => d.data() ?? {}), truncated: snap.docs.length > DENIAL_COUNTER_LIMIT };
}

/** The start of the observe-only time: `deniedObserveSince` of the health doc, written by the first run and never moved. */
async function observeSince(now: Date): Promise<number> {
  const ref = getFirestore().collection(SecurityCountersCollection).doc(HEALTH_DOC_ID);
  return getFirestore().runTransaction(async (tx) => {
    const stored = (await tx.get(ref)).get('deniedObserveSince');
    const at = typeof stored === 'string' ? Date.parse(stored) : NaN;
    if (!Number.isNaN(at)) return at;
    tx.set(ref, { deniedObserveSince: now.toISOString() }, { merge: true });
    return now.getTime();
  });
}

/** D5: a takeover event of the uid in the last 24 h. Bounded; a failure or a timeout counts as false. */
async function suspiciousOf(uid: string, now: Date): Promise<boolean> {
  const read = takeoverWithin24hOf(uid, now).catch((error: unknown) => {
    logger.warn(`${SWEEP_NAME}: reading the events for a denial failed (${safeErrorCode(error)})`);
    return false;
  });
  return (await withinBudget(read)) ?? false;
}

async function raiseDenial(s: DenialSubject, now: Date, observeOnly: boolean, claims: ReadonlyMap<string, number>): Promise<void> {
  const suspicious = s.by === 'uid' ? await suspiciousOf(s.subject, now) : false;
  const r = evaluateDenials(s, { suspicious });
  const base = r.rules.filter(isBaseRule);
  const claimed: string[] = [];
  for (const rule of base) {
    const key = claimKeyOf(s, rule);
    const count = ruleCount(s, rule);
    if ((claims.get(key) ?? -1) < count && await claimFinding(key, count)) claimed.push(key);
  }
  if (claimed.length === 0) return;
  try {
    const user = s.by === 'uid' ? (await getFirestore().collection(UserCollection).doc(s.subject).get()).data() : undefined;
    const codes = DENIAL_CODES.filter((c) => base.some((rule) => BASE_RULES[rule] === c));
    await raiseAndNotify({
      type: 'callDenied',
      tenants: (user?.['tenants'] as string[] | undefined) ?? [], // none: the operator tenant (securityTenants)
      subject: s.subject,
      rules: r.rules,
      score: r.score,
      activityKey: '',
      count: codes.reduce((n, c) => n + totalOf(s.counts[c]), 0),
      at: new Date(s.at),
      ...(observeOnly ? { severity: 'info' as const } : {}),
      fields: {
        uid: s.by === 'uid' ? s.subject : '',
        ip: s.by === 'ip' ? s.subject : '',
        personKey: String(user?.['personKey'] ?? ''),
        loginName: String(user?.['loginEmail'] ?? ''),
        details: {
          functions: topFunctions(s).join(','),
          codes: codes.join(','),
          ...(s.impersonated ? { impersonated: 'true' } : {}),
          ...(observeOnly ? { observeOnly: 'true' } : {}),
        },
      },
    }, { push: !observeOnly });
  } catch (error) {
    for (const key of claimed) {
      try {
        await releaseFinding(key);
      } catch (releaseError) {
        logger.error(`${SWEEP_NAME}: claim not released (${safeErrorCode(releaseError)})`);
      }
    }
    throw error;
  }
}

/** The sweep step `denials`: D2–D6 from the denial counters of the last hour. */
export async function checkDenials({ now, deadline, report }: SweepContext): Promise<void> {
  const errors: unknown[] = [];
  let since = now.getTime(); // unknown: observe-only, no push
  try {
    since = await observeSince(now);
  } catch (error) {
    logger.error(`${SWEEP_NAME}: reading deniedObserveSince failed (${safeErrorCode(error)})`);
    errors.push(error);
  }
  const observeOnly = now.getTime() < since + OBSERVE_MS;

  // one group failing leaves the other evaluated (as Plan B's counter groups)
  const windowStart = new Date(now.getTime() - WINDOW_MS);
  const docs: Record<string, unknown>[] = [];
  for (const by of ['uid', 'ip'] as const) {
    try {
      const read = await readDenialCounters(by, windowStart);
      if (read.truncated) reportTruncated(report, READ_NAMES[by], DENIAL_COUNTER_LIMIT);
      docs.push(...read.docs);
    } catch (error) {
      logger.error(`${SWEEP_NAME}: reading ${READ_NAMES[by]} failed (${safeErrorCode(error)})`);
      errors.push(error);
    }
  }

  // D5 only adds to a finding: a subject without a base rule is never looked up
  const findings = denialSubjects(docs).filter((s) => s.at && !isOwnAccountSubject(s) && evaluateDenials(s, { suspicious: false }).rules.some(isBaseRule));
  const keysOf = (s: DenialSubject): string[] =>
    evaluateDenials(s, { suspicious: false }).rules.filter(isBaseRule).map((rule) => claimKeyOf(s, rule));
  let claims = new Map<string, number>();
  try {
    claims = await claimedCounts(findings.flatMap(keysOf));
  } catch (error) { // raise them all: claimFinding still refuses what was raised before
    logger.error(`${SWEEP_NAME}: reading the denial claims failed (${safeErrorCode(error)})`);
    errors.push(error);
  }
  // new findings first, then those whose count grew; uid and ip findings take turns
  const pending = findings.map((s) => {
    const rules = evaluateDenials(s, { suspicious: false }).rules.filter(isBaseRule);
    const fresh = rules.some((rule) => !claims.has(claimKeyOf(s, rule)));
    const grew = rules.some((rule) => (claims.get(claimKeyOf(s, rule)) ?? 0) < ruleCount(s, rule));
    return { s, fresh, grew };
  }).filter((p) => p.fresh || p.grew);
  const byOf = (p: (typeof pending)[number]): string => p.s.by; // rotating IPs is cheap: they must not crowd out the uids
  const ordered = [...takeTurns(pending.filter((p) => p.fresh), byOf), ...takeTurns(pending.filter((p) => !p.fresh), byOf)];
  errors.push(...await forEachInTime(ordered, deadline, 'raising a denial finding', ({ s }) => raiseDenial(s, now, observeOnly, claims)));
  throwCollected(errors);
}
