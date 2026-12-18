// registerSession (spec 1.228 §2, §4.2): the session start and heartbeat move from a client write
// to this callable, so every session carries the country and ASN of the caller's network, which the
// client cannot forge or omit. A signed-in session is checked against the session rules (§5 R1–R10):
// a finding becomes a security event and, at or above the tenant's threshold, an operator push.
//
// Identity comes from `request.auth` only, never from the request body. Everything after the
// session write fails open: a geo, rule or event failure is logged and the session key returned.
//
// After an operator's force logout (handle-event.ts) a token signed in before the revocation is
// refused, and a heartbeat on a session marked `endedBy` starts a fresh session instead of reviving it.
import { getAuth } from 'firebase-admin/auth';
import type { UserRecord } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import { AppConfigCollection, SessionCollection, SessionModel, UserCollection } from '@okr/shared-models';
import type { BrowserName, OsName, Roles } from '@okr/shared-models';
import { getSessionIndex } from '@okr/session-util';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { checkAppCheckToken } from '@okr/shared-util-functions';
import { recordActivity, toSecurityDoc } from './activity';
import { clientIpOf, EMPTY_GEO, geoLookup } from './geo';
import type { Geo } from './geo';
import { rememberNetwork } from './known-networks';
import { accountSignals, checkSession, NO_ACCOUNT_SIGNALS, zurichStoreDateTimeToIso } from './session-signals';
import type { SessionDoc } from './session-signals';

import { onSecureCall } from '../_shared/secure-call';
export { zurichStoreDateTimeToIso };

const CF_NAME = 'registerSession';
const REGION = 'europe-west6';

const BROWSERS: readonly BrowserName[] = ['safari', 'chrome', 'firefox', 'opera', 'other'];
const OSES: readonly OsName[] = ['ios', 'android', 'macos', 'windows', 'other'];
const PLATFORMS = ['web', 'ios', 'android'] as const;
export type SessionPlatform = (typeof PLATFORMS)[number];

export interface RegisterSessionRequest {
  phase: 'start' | 'heartbeat';
  sessionKey?: string;
  tenantId: string;
  browser: BrowserName;
  os: OsName;
  platform: SessionPlatform;
  appVersion: string;
}

export interface RegisterSessionResponse {
  sessionKey: string;
}

/** The parts of a CallableRequest the handler reads (lets the tests call it without the SDK). */
export interface RegisterSessionCall {
  data: unknown;
  auth?: { uid: string; token?: { email?: string; auth_time?: number } };
  rawRequest: { headers: Record<string, string | string[] | undefined>; ip?: string };
}

/*-------------------------------- input --------------------------------*/

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

const DOC_ID = /^[A-Za-z0-9_-]{1,128}$/;

function parseRequest(raw: unknown): RegisterSessionRequest {
  const d = (raw ?? {}) as Record<string, unknown>;
  if (d['phase'] !== 'start' && d['phase'] !== 'heartbeat') throw new HttpsError('invalid-argument', 'phase must be start or heartbeat');
  const tenantId = d['tenantId'];
  if (typeof tenantId !== 'string' || !DOC_ID.test(tenantId)) throw new HttpsError('invalid-argument', 'tenantId is missing or invalid');
  const sessionKey = typeof d['sessionKey'] === 'string' && DOC_ID.test(d['sessionKey']) ? d['sessionKey'] : undefined;
  const appVersion = typeof d['appVersion'] === 'string' ? d['appVersion'].slice(0, 32) : '';
  return {
    phase: d['phase'],
    sessionKey,
    tenantId,
    browser: pick(d['browser'], BROWSERS, 'other'),
    os: pick(d['os'], OSES, 'other'),
    platform: pick(d['platform'], PLATFORMS, 'web'),
    appVersion,
  };
}

/*-------------------------------- handler --------------------------------*/

interface Caller { uid: string; email: string }

/** Validates the tenant against the caller; returns the user doc for a signed-in caller. */
async function checkTenant(caller: Caller | undefined, tenantId: string): Promise<Record<string, unknown> | undefined> {
  const db = getFirestore();
  if (caller) {
    const user = await db.collection(UserCollection).doc(caller.uid).get();
    const tenants = user.get('tenants') as string[] | undefined;
    if (!user.exists || !Array.isArray(tenants) || !tenants.includes(tenantId)) {
      throw new HttpsError('permission-denied', 'not a member of this tenant');
    }
    return user.data();
  }
  const config = await db.collection(AppConfigCollection).doc(tenantId).get();
  if (!config.exists) throw new HttpsError('invalid-argument', 'unknown tenant');
  return undefined;
}

/** A doc the caller may continue: its own, or (anonymous, or being signed in) an anonymous one of the same tenant. */
function ownsSession(doc: SessionDoc, caller: Caller | undefined, tenantId: string): boolean {
  const owner = doc.userKey ?? '';
  if (caller && owner === caller.uid) return true;
  return owner === '' && (doc.tenants ?? []).includes(tenantId);
}

/**
 * A token signed in before the account's tokens were revoked (forceLogout, spec 1.228 §6.2) stays
 * valid for up to an hour; refuse it so the revoked session cannot carry on. The same goes for a
 * disabled account (disableAccount). Fails open: when
 * the Auth lookup fails, the call continues and the failure is logged.
 * Returns the Auth record, undefined when the lookup failed.
 */
async function refuseRevokedToken(uid: string, authTime: number | undefined): Promise<UserRecord | undefined> {
  let record: UserRecord;
  try {
    record = await getAuth().getUser(uid);
  } catch (err) {
    logger.warn(`${CF_NAME}: revocation check skipped`, { uid, errorCode: String((err as { code?: unknown })?.code ?? 'unknown') });
    return undefined;
  }
  if (record.disabled === true) throw new HttpsError('unauthenticated', 'the account is disabled');
  const validAfter = Date.parse(record.tokensValidAfterTime ?? '');
  if (typeof authTime === 'number' && Number.isFinite(authTime) && !Number.isNaN(validAfter) && authTime * 1000 < validAfter) {
    throw new HttpsError('unauthenticated', 'the sign-in was revoked');
  }
  return record;
}

async function lookup(ip: string): Promise<Geo> {
  try {
    return await geoLookup(ip);
  } catch (err) {
    logger.warn(`${CF_NAME}: geo lookup failed`, { error: err instanceof Error ? err.message : String(err) });
    return EMPTY_GEO;
  }
}

const header = (headers: RegisterSessionCall['rawRequest']['headers'], name: string): string => {
  const v = headers[name];
  return (Array.isArray(v) ? v[0] : v) ?? '';
};

export async function handleRegisterSession(request: RegisterSessionCall): Promise<RegisterSessionResponse> {
  const req = parseRequest(request.data);
  const caller: Caller | undefined = request.auth?.uid ? { uid: request.auth.uid, email: request.auth.token?.email ?? '' } : undefined;
  const authRecord = caller && await refuseRevokedToken(caller.uid, request.auth?.token?.auth_time);
  const user = await checkTenant(caller, req.tenantId);

  const now = new Date();
  const nowSdt = zurichStoreDateTime(now);
  const ip = clientIpOf(request.rawRequest);
  const geo = await lookup(ip);
  const known = geo.country !== '' || geo.asn > 0;

  // ── the session write: the only step that may fail the call (the client then writes directly)
  const db = getFirestore();
  const sessions = db.collection(SessionCollection);
  let sessionKey = '';
  let previous: SessionDoc | undefined; // the continued session as it was before this heartbeat
  let claimed = false;
  if (req.phase === 'heartbeat' && req.sessionKey) {
    const snap = await sessions.doc(req.sessionKey).get();
    const doc = snap.data() as SessionDoc | undefined;
    // a force-ended session is never revived: the heartbeat starts a fresh one instead
    if (snap.exists && doc && !doc.endedBy && ownsSession(doc, caller, req.tenantId)) {
      sessionKey = snap.id;
      previous = doc;
      const patch: Record<string, unknown> = { lastSeenAt: nowSdt, isActive: true, endedAt: '' };
      if (known && (geo.asn !== (doc.asn ?? 0) || geo.country !== (doc.country ?? ''))) {
        patch['country'] = geo.country;
        patch['asn'] = geo.asn;
      }
      if (caller && (doc.userKey ?? '') === '') {
        claimed = true; // the anonymous session of this tab is now the signed-in one
        const index = getSessionIndex(Object.assign(new SessionModel(req.tenantId), snap.data(), { userEmail: caller.email }));
        Object.assign(patch, { userKey: caller.uid, userEmail: caller.email, index });
      }
      await sessions.doc(sessionKey).update(patch);
    }
  }
  const created = sessionKey === '';
  if (created) {
    const session = Object.assign(new SessionModel(req.tenantId), {
      isActive: true,
      startedAt: nowSdt,
      lastSeenAt: nowSdt,
      userKey: caller?.uid ?? '',
      userEmail: caller?.email ?? '',
      browser: req.browser,
      os: req.os,
      appVersion: req.appVersion,
      country: geo.country,
      asn: geo.asn,
    });
    session.index = getSessionIndex(session);
    const ref = sessions.doc();
    await ref.set(toSecurityDoc(session));
    sessionKey = ref.id;
  }

  // ── detection: fail-open from here on
  const networkChanged = !!previous && known && (geo.asn !== (previous.asn ?? 0) || geo.country !== (previous.country ?? ''));
  if (!created && !claimed && !networkChanged) return { sessionKey }; // unchanged heartbeat: nothing to record
  try {
    await detect({ req, caller, authRecord, user, sessionKey, previous, isNewSession: created || claimed, geo, ip, now,
      userAgent: header(request.rawRequest.headers, 'user-agent').slice(0, 512) });
  } catch (err) {
    logger.error(`${CF_NAME}: detection failed, session kept`, { sessionKey, error: err instanceof Error ? err.message : String(err) });
  }
  return { sessionKey };
}

interface DetectInput {
  req: RegisterSessionRequest;
  caller: Caller | undefined;
  /** undefined for an anonymous caller or when the Auth lookup failed */
  authRecord: UserRecord | undefined;
  user: Record<string, unknown> | undefined;
  sessionKey: string;
  previous: SessionDoc | undefined;
  isNewSession: boolean;
  geo: Geo;
  ip: string;
  now: Date;
  userAgent: string;
}

async function detect(x: DetectInput): Promise<void> {
  const { req, caller, user, sessionKey, previous, geo, ip, now, userAgent } = x;
  const nowIso = now.toISOString();
  const device = `${req.browser}|${req.os}|${req.platform}`;
  const personKey = String(user?.['personKey'] ?? '');
  const loginName = String(user?.['loginEmail'] ?? '') || (caller?.email ?? '');

  const activityKey = await recordActivity({
    type: x.isNewSession ? 'sessionStart' : 'sessionHeartbeat',
    tenants: [req.tenantId],
    at: nowIso,
    uid: caller?.uid ?? '',
    personKey,
    loginName,
    sessionKey,
    ip,
    country: geo.country,
    asn: geo.asn,
    asnOrg: geo.asnOrg,
    userAgent,
    appVersion: req.appVersion,
    functionName: CF_NAME,
    details: { phase: req.phase, browser: req.browser, os: req.os, platform: req.platform, ...(previous && !x.isNewSession ? { fromCountry: previous.country ?? '', fromAsn: String(previous.asn ?? 0) } : {}) },
  });
  if (!caller) return; // anonymous: the activity is the record; the session rules are per user

  // the same session seen from another country a moment ago is travel too (a stolen session token)
  const prevAt = zurichStoreDateTimeToIso(previous?.lastSeenAt ?? '');
  await checkSession({
    uid: caller.uid, personKey, loginName, tenants: [req.tenantId], roles: user?.['roles'] as Roles | undefined,
    now, geo, ip, userAgent, device, sessionKey, activityKey,
    withTrip: x.isNewSession, // R6: a new session only
    account: x.isNewSession && x.authRecord ? await accountSignals(caller.uid, sessionKey, now, x.authRecord) : NO_ACCOUNT_SIGNALS,
    recentCountries: previous?.country && prevAt ? [{ country: previous.country, at: prevAt }] : [],
    details: { sessionKey, device, phase: req.phase },
  });

  // after the evaluation, so the current network counted as new above
  await rememberNetwork(caller.uid, geo.asn, device, nowIso, geo.country);
}

/** registerSession callable (spec 1.228 §4.2). Anonymous callers are allowed (a visitor's session). */
export const registerSession = onSecureCall('registerSession', { region: REGION, enforceAppCheck: true, cors: true }, async (request) => {
  checkAppCheckToken(request, CF_NAME);
  return handleRegisterSession({
    data: request.data,
    auth: request.auth ? { uid: request.auth.uid, token: { email: request.auth.token?.email, auth_time: request.auth.token?.auth_time } } : undefined,
    rawRequest: { headers: request.rawRequest.headers, ip: request.rawRequest.ip },
  });
});
