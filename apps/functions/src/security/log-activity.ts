// logActivity (spec 1.228 §4.4): the app reports exports, prints, deletes and failed vault unlocks here.
// The server stamps uid, IP, country and ASN, records the activity and raises an event when a rule fires
// (E1–E3/T6 for exports and prints, X1 for deletes, V1 for vault failures).
//
// Abuse-safe: strings and numbers are clamped and each caller may log LOG_ACTIVITY_CAP_PER_HOUR activities per
// UTC hour; past that the call is answered and dropped (one `activityCapped` activity marks the crossing).
// It never fails the user's action: past validation the answer is always `{ ok: true }`.
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { evaluateDeleteRules, evaluateExportRules, evaluateVaultRules } from '@okr/security-event-util';
import { SecurityCountersCollection, UserCollection } from '@okr/shared-models';
import type { SecurityActivityModel, SecurityEventType } from '@okr/shared-models';
import { checkAppCheckToken } from '@okr/shared-util-functions';
import { isImpersonated } from '../_shared/impersonation';
import { errorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import { checkActivity, countSince } from './activity-check';
import type { ActorContext, CheckedActivity, Decision } from './activity-check';
import { hash16 } from './counters';
import { clientIpOf } from './geo';

const CF_NAME = 'logActivity';
const REGION = 'europe-west6';

export const LOG_ACTIVITY_CAP_PER_HOUR = 120;

const TYPES = ['export', 'print', 'delete', 'vaultUnlockFailed'] as const;
export type LogActivityType = (typeof TYPES)[number];

export interface LogActivityRequest {
  type: LogActivityType;
  tenantId: string;
  kind?: string;
  feature?: string;
  pii?: boolean;
  rows?: number;
  route?: string;
  collection?: string;
  count?: number;
  appVersion?: string;
}

/** The parts of a CallableRequest the handler reads (lets the tests call it without the SDK). */
export interface LogActivityCall {
  auth?: { uid: string; token: Record<string, unknown> };
  data: unknown;
  rawRequest: { ip?: string; headers: Record<string, unknown> };
}

const MAX_CHARS = 100;
const MAX_NUMBER = 1_000_000;
const HOUR_MS = 60 * 60 * 1000;
const QUARTER_HOUR_MS = 15 * 60 * 1000;
const NINETY_DAYS_MS = 90 * 24 * HOUR_MS;
const COUNTER_TTL_MS = 7 * 24 * HOUR_MS;
const TENANT_ID = /^[\w-]{1,40}$/;

/*-------------------------------- input --------------------------------*/

const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, MAX_CHARS) : '');
const amount = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_NUMBER ? v : 0);

type ParsedRequest = Required<LogActivityRequest>;

function parseRequest(raw: unknown): ParsedRequest {
  const d = (raw ?? {}) as Record<string, unknown>;
  const type = d['type'];
  if (!TYPES.includes(type as LogActivityType)) throw new HttpsError('invalid-argument', 'unknown activity type');
  const tenantId = d['tenantId'];
  if (typeof tenantId !== 'string' || !TENANT_ID.test(tenantId)) throw new HttpsError('invalid-argument', 'tenantId is missing or invalid');
  return {
    type: type as LogActivityType,
    tenantId,
    kind: text(d['kind']),
    feature: text(d['feature']),
    pii: d['pii'] === true,
    rows: amount(d['rows']),
    route: text(d['route']),
    collection: text(d['collection']),
    count: amount(d['count']),
    appVersion: text(d['appVersion']),
  };
}

async function checkTenant(uid: string, tenantId: string): Promise<void> {
  const user = await getFirestore().collection(UserCollection).doc(uid).get();
  const tenants = user.get('tenants') as string[] | undefined;
  if (!user.exists || !Array.isArray(tenants) || !tenants.includes(tenantId)) {
    throw new HttpsError('invalid-argument', 'not a member of this tenant');
  }
}

/*-------------------------------- rate cap --------------------------------*/

/** yyyyMMddHH of a date, UTC. */
const hourOf = (d: Date): string => d.toISOString().slice(0, 13).replace(/[-T]/g, '');

/**
 * The caller's calls in this UTC hour, this one included. Once past the cap the doc is only read, never written
 * again, so a flood costs one read per call (the count stays at CAP + 1). Fails open (0) when the counter fails.
 */
async function countCall(uid: string, now: Date): Promise<number> {
  try {
    const ref = getFirestore().collection(SecurityCountersCollection).doc(`activity_${hash16(uid)}_${hourOf(now)}`);
    return await getFirestore().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const prev = snap.data()?.['count'];
      const count = (typeof prev === 'number' ? prev : 0) + 1;
      if (count > LOG_ACTIVITY_CAP_PER_HOUR + 1) return count; // already capped: no more writes
      tx.set(ref, {
        kind: 'activity', hour: hourOf(now), count, updatedAt: now.toISOString(),
        expireAt: Timestamp.fromMillis(now.getTime() + COUNTER_TTL_MS),
      }, { merge: true });
      return count;
    });
  } catch (error) {
    logger.warn(`${CF_NAME}: counting the call failed (${errorCode(error)})`);
    return 0;
  }
}

/*-------------------------------- decisions --------------------------------*/

const isPiiExport = (a: SecurityActivityModel): boolean => a.details?.['pii'] === 'true';
const rowsOf = (a: SecurityActivityModel): number => amount(Number(a.details?.['rows']));
const countOf = (a: SecurityActivityModel): number => amount(Number(a.details?.['count']));
const since = (acts: readonly SecurityActivityModel[], type: string, ms: number, now: Date): SecurityActivityModel[] =>
  acts.filter((a) => a.type === type && Date.parse(a.at) >= now.getTime() - ms);

/** Rules that turn an export or print into `exportAfterSuspicious`: E2, E3, T6. */
const SUSPICIOUS_EXPORT_RULES: readonly string[] = ['exportAfterSuspicious', 'exportForeign', 'impersonatedSensitive'];

function decideExport(req: ParsedRequest, impersonated: boolean, ctx: ActorContext, now: Date): Decision {
  const pastPii = since(ctx.activities, 'export', HOUR_MS, now).filter(isPiiExport);
  const r = evaluateExportRules({
    kind: req.type === 'print' ? 'print' : req.kind,
    pii: req.pii,
    rows: req.rows,
    piiExportsLastHour: pastPii.length + (req.pii ? 1 : 0),
    piiRowsLastHour: pastPii.reduce((sum, a) => sum + rowsOf(a), 0) + (req.pii ? req.rows : 0),
    piiExportIn90d: countSince(ctx.activities, 'export', NINETY_DAYS_MS, now, (a) => isPiiExport(a) && a.details?.['kind'] !== 'print') > 0,
    takeoverWithin24h: ctx.takeoverWithin24h,
    countryAllowed: ctx.countryAllowed,
    impersonated,
    carddavNewNetwork: false,
  });
  const fired = r.rules as readonly string[];
  const type: SecurityEventType = fired.some((id) => SUSPICIOUS_EXPORT_RULES.includes(id))
    ? 'exportAfterSuspicious'
    : fired.includes('exportBurst') ? 'exportBurst' : req.type === 'print' ? 'print' : 'export';
  return { type, rules: r.rules, score: r.score, raise: true };
}

function decide(req: ParsedRequest, impersonated: boolean, ctx: ActorContext, now: Date): Decision {
  switch (req.type) {
    case 'export':
    case 'print':
      return decideExport(req, impersonated, ctx, now);
    case 'delete': {
      const deletesLastHour = since(ctx.activities, 'delete', HOUR_MS, now).reduce((sum, a) => sum + countOf(a), 0) + req.count;
      const r = evaluateDeleteRules({ deletesLastHour });
      return { type: 'massDelete', rules: r.rules, score: r.score, raise: r.rules.includes('massDelete') };
    }
    case 'vaultUnlockFailed': {
      const r = evaluateVaultRules({ failuresLast15Min: countSince(ctx.activities, 'vaultUnlockFailed', QUARTER_HOUR_MS, now) + 1 });
      return { type: 'vaultProbe', rules: r.rules, score: r.score, raise: r.rules.includes('vaultProbe') };
    }
  }
}

function detailsOf(req: ParsedRequest): Record<string, string> {
  switch (req.type) {
    case 'export':
    case 'print':
      return { kind: req.kind, feature: req.feature, route: req.route, pii: String(req.pii), rows: String(req.rows) };
    case 'delete':
      return { collection: req.collection, count: String(req.count) };
    case 'vaultUnlockFailed':
      return {};
  }
}

/*-------------------------------- handler --------------------------------*/

const header = (headers: Record<string, unknown>, name: string): string => {
  const v = headers[name];
  const first = Array.isArray(v) ? v[0] : v;
  return typeof first === 'string' ? first : '';
};

export async function handleLogActivity(request: LogActivityCall): Promise<{ ok: true }> {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'sign in to log an activity');
  const req = parseRequest(request.data);
  const now = new Date();
  // the cap comes before the tenant check: a capped call costs the counter read only
  const calls = await countCall(uid, now);
  if (calls > LOG_ACTIVITY_CAP_PER_HOUR && calls !== LOG_ACTIVITY_CAP_PER_HOUR + 1) return { ok: true };
  await checkTenant(uid, req.tenantId);

  const ip = clientIpOf(request.rawRequest as { headers: Record<string, string | string[] | undefined>; ip?: string });
  const userAgent = header(request.rawRequest.headers, 'user-agent').slice(0, 512);
  const token = request.auth?.token;
  const impersonated = isImpersonated(token);
  const impersonatedBy = impersonated ? text(token?.['impersonatedBy']) : '';
  const base = {
    tenants: [req.tenantId], at: now.toISOString(), uid, ip, userAgent, appVersion: req.appVersion, functionName: CF_NAME,
    ...(impersonatedBy ? { impersonatedBy } : {}),
  };

  if (calls > LOG_ACTIVITY_CAP_PER_HOUR) { // the crossing call: one marker, nothing else
    try {
      await recordActivity({ ...base, type: 'activityCapped', details: { cap: String(LOG_ACTIVITY_CAP_PER_HOUR), type: req.type } });
    } catch (error) {
      logger.warn(`${CF_NAME}: recording the cap failed (${errorCode(error)})`);
    }
    return { ok: true };
  }

  const activity: CheckedActivity = {
    ...base,
    type: req.type,
    details: detailsOf(req),
    ...(req.type === 'export' ? { count: req.rows } : req.type === 'delete' ? { count: req.count } : {}),
  };
  await checkActivity(activity, ip, (ctx) => decide(req, impersonated, ctx, now));
  return { ok: true };
}

/** logActivity callable (spec 1.228 §4.4). Signed-in callers only. */
export const logActivity = onCall({ region: REGION, enforceAppCheck: true, cors: true }, async (request) => {
  checkAppCheckToken(request, CF_NAME);
  return handleLogActivity({
    auth: request.auth ? { uid: request.auth.uid, token: request.auth.token as unknown as Record<string, unknown> } : undefined,
    data: request.data,
    rawRequest: { headers: request.rawRequest.headers, ip: request.rawRequest.ip },
  });
});
