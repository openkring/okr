// Denied calls (spec 1.228 §4.8, rules D1–D6): every `permission-denied`, `not-found` and `unauthenticated`
// answer of a callable is counted in an hourly doc of `security-counters`, one write per denial:
//
//   callDenied_<by>_<hash16(subject)>_<yyyyMMddHH>  (by = uid for a signed-in caller, else ip, IPv6 per /64)
//   { kind: 'callDenied', denyBy, uid? | ip?, hour, n: { <code>: { <label>: count } }, imp?: true, updatedAt, expireAt }
//
// `denyBy` (uid | ip), not `by`: Plan B's attempt counters read `by == 'ip'` from the same collection, and a flood
// of denial docs must not crowd them out. The sweep reads these docs for D2–D6 (index kind, denyBy, updatedAt DESC). D1 is immediate: a signed-in caller refused
// (`permission-denied`) on an admin callable (ADMIN_CALLABLES) raises a `callDenied` event and pushes.
// `recordDenial` resolves within ACTIVITY_CHECK_BUDGET_MS and never throws: it only delays a denial.
import { FieldPath, FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { evaluateAdminDenial } from '@okr/security-event-util';
import type { DenialCode } from '@okr/security-event-util';
import { SecurityCountersCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { ADMIN_CALLABLES } from './admin-callables';
import { userOf } from './admin-action';
import { takeoverWithin24hOf, withinBudget } from './activity-check';
import { hash16 } from './counters';
import { utcHourOf } from './events';
import { COUNTER_TTL_MS, MAX_ID } from './limits';
import { networkOf } from './network-of';
import { raiseAndNotify } from './raise-and-notify';

export interface Denial {
  /** `<export>` or `<router>:<op>` (the op only when it is one of the router's own ops) */
  label: string;
  code: DenialCode;
  /** '' for an anonymous caller */
  uid: string;
  ip: string;
  /** an admin's impersonation session (`impersonatedBy` on the token) */
  impersonated: boolean;
  /** the caller's app tenant, '' when unknown */
  tenantId: string;
}

/** The counter doc of a denial (spec change 1): no raw uid or IP in the id. */
export function denialCounterId(by: 'uid' | 'ip', subject: string, hour: string): string {
  return `callDenied_${by}_${hash16(subject)}_${hour}`;
}

/** One increment of `n.<code>.<label>` on the uid doc (signed in) or the IP doc (anonymous; none without an IP). */
async function count(d: Denial, now: Date): Promise<void> {
  const by = d.uid ? 'uid' : 'ip';
  const subject = d.uid ? d.uid.slice(0, MAX_ID) : networkOf(d.ip);
  if (!subject || subject === 'unknown') return;
  const hour = utcHourOf(now);
  const data = {
    kind: 'callDenied',
    denyBy: by,
    [by]: subject,
    hour,
    n: { [d.code]: { [d.label]: FieldValue.increment(1) } },
    ...(d.impersonated ? { imp: true } : {}),
    updatedAt: now.toISOString(),
    expireAt: Timestamp.fromMillis(now.getTime() + COUNTER_TTL_MS),
  };
  // mergeFields: the label is one field name (a FieldPath segment), never parsed as a dotted path
  const fields: (string | FieldPath)[] = ['kind', 'denyBy', by, 'hour', 'updatedAt', 'expireAt', new FieldPath('n', d.code, d.label)];
  if (d.impersonated) fields.push('imp');
  await getFirestore().collection(SecurityCountersCollection).doc(denialCounterId(by, subject, hour)).set(data, { mergeFields: fields });
}

/**
 * D1: a signed-in caller refused on an admin callable. D5 from the takeover lookup (false on failure), D6 from the
 * token. The one read of users/{uid} gives the tenant (when the denial has none), the person and the login name.
 */
async function raiseAdminDenial(d: Denial, now: Date): Promise<void> {
  const uid = d.uid.slice(0, MAX_ID);
  const [suspicious, user] = await Promise.all([
    takeoverWithin24hOf(uid, now).catch((error: unknown) => {
      logger.warn(`recordDenial: reading the events failed (${safeErrorCode(error)})`);
      return false;
    }),
    userOf(uid),
  ]);
  const tenantId = d.tenantId || user.tenantId;
  const r = evaluateAdminDenial({ suspicious, impersonated: d.impersonated });
  await raiseAndNotify({
    type: 'callDenied',
    tenants: tenantId ? [tenantId] : [],
    subject: uid,
    rules: r.rules,
    score: r.score,
    activityKey: '',
    fields: {
      uid, ip: d.ip, personKey: user.personKey, loginName: user.loginName,
      details: { functions: d.label, codes: d.code, ...(d.impersonated ? { impersonated: 'true' } : {}) },
    },
  });
}

const isAdminDenial = (d: Denial): boolean => d.code === 'permission-denied' && !!d.uid && ADMIN_CALLABLES.has(d.label);

/** Counts a denied call and raises D1 when it is one. Resolves within ACTIVITY_CHECK_BUDGET_MS; never throws. */
export async function recordDenial(d: Denial, now: Date = new Date()): Promise<void> {
  const step = (what: string, run: () => Promise<void>): Promise<void> => {
    try {
      return run().catch((error: unknown) => { logger.warn(`recordDenial: ${what} failed (${safeErrorCode(error)})`); });
    } catch (error) {
      logger.warn(`recordDenial: ${what} failed (${safeErrorCode(error)})`);
      return Promise.resolve();
    }
  };
  const work = Promise.all([
    step('counting', () => count(d, now)),
    isAdminDenial(d) ? step('raising', () => raiseAdminDenial(d, now)) : Promise.resolve(),
  ]);
  if (await withinBudget(work) === undefined) logger.warn(`recordDenial: ${d.code} not done within the budget`);
}
