// Credential changes (spec 1.228 §4.5, rules S1–S2) and persistence (§8a, I1 and I3).
//
// `recordCredentialChange`: a passkey added or removed is recorded as a `credentialChange` activity of the
// account owner and always raises a `credentialChanged` event (`info` unless S1 credAfterSuspicious or S2
// credForeign fires). A change made by somebody else (an admin removing a passkey) carries `details.by`.
// The admin callables of auth (setPassword, updateLogin, …) record their target's change in admin-action.ts.
//
// securityAudit passes the password and email changes a client made itself (`source: 'audit'`).
//
// `recordPersistence`: a second way in that survives a password change. A CardDAV app password or a
// calendar feed token created raises `persistence` (credentialMinted). Matrix credentials are fetched on
// every chat start, so they record and raise only from an ASN the user's known networks do not hold (and
// that list is not empty, matrixNewNet), once per ASN and UTC hour; a known, unknown (0) or unreadable
// network records nothing.
//
// Both resolve within ACTIVITY_CHECK_BUDGET_MS and never throw, so they never change the answer of the
// handler that logs. Never logged: keys, app passwords, tokens, credential ids.
import { logger } from 'firebase-functions/v2';
import { evaluateCredentialRules, evaluatePersistenceRules } from '@okr/security-event-util';
import type { CredentialSignals } from '@okr/security-event-util';
import { safeErrorCode } from '../_shared/error-code';
import { boundedGeo, checkActivity, withinBudget } from './activity-check';
import type { CheckedActivity, CheckOptions, Decide } from './activity-check';
import { hash16 } from './counters';
import { utcHourOf } from './events';
import { EMPTY_GEO } from './geo';
import { loadKnownNetworks } from './known-networks';
import { impersonatorOf, originOf } from './server-export';
import type { ExportRequest } from './server-export';
import { MAX_ID } from './limits';

export interface CredentialChangeInput {
  /** the account whose credential changed */
  uid: string;
  /** the owner's app tenant */
  tenantId: string;
  kind: CredentialSignals['kind'];
  /** who made the change: the uid itself, or an admin; any other value (`unresolved`) is somebody else */
  byUid: string;
  ip: string;
  userAgent: string;
  impersonatedBy?: string;
  functionName: string;
  /** `audit`: seen in the audit log by securityAudit, not reported by the handler that made the change */
  source?: 'audit';
  /** record under this activity id, once (a redelivered audit entry records and raises nothing) */
  id?: string;
  /** the time of the change (default now) */
  at?: Date;
  /** further details of the activity and the event; a `kind` here replaces the single one that is judged */
  details?: Record<string, string>;
  /** waits this long instead of ACTIVITY_CHECK_BUDGET_MS */
  budgetMs?: number;
  /** how the check stores and raises (securityAudit, which must not lose the event) */
  check?: Pick<CheckOptions, 'raise' | 'raiseUnrecorded' | 'recordedKey'>;
}

export type PersistenceKind = 'carddav' | 'calendarFeed' | 'matrix';

export interface PersistenceInput {
  uid: string;
  tenantId: string;
  kind: PersistenceKind;
  ip: string;
  userAgent: string;
  impersonatedBy?: string;
  functionName: string;
}


/** The parts of a CallableRequest the credential log reads. */
export interface CredentialRequest { auth?: { token?: object }; rawRequest?: ExportRequest }

/** Client IP, user agent and impersonating admin of a callable request (originOf, impersonatorOf). Never throws. */
export function callerOriginOf(request: CredentialRequest): { ip: string; userAgent: string; impersonatedBy?: string } {
  const impersonatedBy = impersonatorOf(request.auth?.token);
  return { ...originOf(request.rawRequest), ...(impersonatedBy ? { impersonatedBy } : {}) };
}

/** Runs `work` for at most `ms` (default ACTIVITY_CHECK_BUDGET_MS); a failure is logged with its code only. Never throws. */
async function bounded(what: string, work: () => Promise<void>, ms?: number): Promise<void> {
  await withinBudget(work().catch((error: unknown) => { logger.warn(`${what} failed (${safeErrorCode(error)})`); }), ms);
}

const baseActivity = (
  type: string, i: { uid: string; tenantId: string; userAgent: string; impersonatedBy?: string; functionName: string; ip: string },
  details: Record<string, string>,
): CheckedActivity => ({
  type,
  tenants: i.tenantId ? [i.tenantId] : [],
  uid: i.uid.slice(0, MAX_ID),
  at: new Date().toISOString(),
  ip: i.ip,
  userAgent: i.userAgent.slice(0, 512),
  functionName: i.functionName,
  ...(i.impersonatedBy ? { impersonatedBy: i.impersonatedBy.slice(0, MAX_ID) } : {}),
  details,
});

/**
 * Records a passkey added or removed, or a password or email changed by the client (securityAudit), on `i.uid`
 * and raises its `credentialChanged` event (S1, S2). Awaited by the handler after its success; resolves within
 * ACTIVITY_CHECK_BUDGET_MS (or `i.budgetMs`) and never throws. Without a uid nothing is recorded.
 */
export async function recordCredentialChange(i: CredentialChangeInput): Promise<void> {
  if (!i.uid) return;
  const byOther = !!i.byUid && i.byUid !== i.uid;
  const details: Record<string, string> = { kind: i.kind, ...i.details };
  if (byOther) details['by'] = i.byUid.slice(0, MAX_ID);
  if (i.source) details['source'] = i.source;
  // a change by somebody else (an admin) keeps that person's network out of the owner's history: no ip, user
  // agent, country or ASN on the owner's row, and no geo lookup, so S2 credForeign cannot fire on it
  const activity: CheckedActivity = {
    ...baseActivity('credentialChange', byOther ? { ...i, ip: '', userAgent: '' } : i, details),
    ...(i.at ? { at: i.at.toISOString() } : {}),
  };
  const opts: CheckOptions = {
    ...(i.id ? { id: i.id, onIdTaken: async () => undefined } : {}), ...(i.budgetMs ? { budgetMs: i.budgetMs } : {}), ...i.check,
  };
  const decide: Decide = (ctx) => {
    const r = evaluateCredentialRules({
      kind: i.kind, takeoverWithin24h: ctx.takeoverWithin24h, countryAllowed: byOther ? null : ctx.countryAllowed,
      impersonated: !!i.impersonatedBy,
    });
    return { type: 'credentialChanged', rules: r.rules, score: r.score, raise: true };
  };
  await bounded(`recordCredentialChange: ${i.functionName}`, () =>
    byOther ? checkActivity(activity, '', decide, { ...opts, geo: EMPTY_GEO }) : checkActivity(activity, i.ip, decide, opts), i.budgetMs);
}

async function runPersistence(i: PersistenceInput): Promise<void> {
  const activity = baseActivity('persistence', i, { kind: i.kind });
  const decision = (newNetwork: boolean): Decide => () => {
    const r = evaluatePersistenceRules({ kind: i.kind, newNetwork });
    return { type: 'persistence', rules: r.rules, score: r.score, raise: r.rules.length > 0 };
  };
  if (i.kind !== 'matrix') {
    await checkActivity(activity, i.ip, decision(false));
    return;
  }
  // Matrix (hot path): one geo lookup and one read decide; only a new network on a non-empty list goes on
  const [geo, known] = await Promise.all([
    boundedGeo(i.ip),
    loadKnownNetworks(i.uid).catch((error: unknown) => {
      logger.warn(`recordPersistence: reading the known networks failed (${safeErrorCode(error)})`);
      return undefined;
    }),
  ]);
  if (!known || known.asns.length === 0 || geo.asn <= 0 || known.asns.includes(geo.asn)) return;
  // a new network is learned only by a session (rememberNetwork), so every chat start from it lands here:
  // one claimed activity per user, ASN and UTC hour; a repeat in the bucket writes and decides nothing
  const id = `matrix_${hash16(i.uid)}_${geo.asn}_${utcHourOf(new Date())}`;
  await checkActivity(activity, i.ip, decision(true), { id, geo, onIdTaken: async () => undefined });
}

/**
 * Records a persistence credential issued to `i.uid` and raises its `persistence` event (I1 credentialMinted,
 * I3 matrixNewNet; see the file header for Matrix). Awaited by the handler after its success; resolves within
 * ACTIVITY_CHECK_BUDGET_MS and never throws. Without a uid nothing is recorded.
 */
export async function recordPersistence(i: PersistenceInput): Promise<void> {
  if (!i.uid) return;
  await bounded(`recordPersistence: ${i.functionName}`, () => runPersistence(i));
}
