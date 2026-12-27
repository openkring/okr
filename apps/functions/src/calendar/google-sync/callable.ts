// apps/functions/src/calendar/google-sync/callable.ts
//
// The `calendarSync` router callable (spec 1.244): connect a Google account, sync now, disconnect. Every op:
// App Check, an authenticated caller who is not impersonated, tenant and personKey from users/{uid} (never
// request data), and only the caller's own sync '<uid>_<tenantId>'. Errors reach the client as HttpsError
// with an i18n key as message; logs carry okeys and error names only, never tokens, codes or state.

import { randomUUID } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError, type CallableRequest, type FunctionsErrorCode } from 'firebase-functions/v2/https';
import { AppConfigCollection, CalendarSyncCollection, CalendarSyncModel } from '@okr/shared-models';
import { checkAppCheckToken } from '@okr/shared-util-functions';

import { makeOpRouter, type OpHandler } from '../../_router';
import { isImpersonated } from '../../_shared/impersonation';
import { allowedReturnOrigins, OAUTH_STATE_TTL_MS } from '../../external-doc/external-doc-callable';
import { returnOrigin } from '../../external-doc/external-doc.decide';
import * as gdrive from '../../external-doc/gdrive-client';
import { realImportDeps, type CallerUser } from '../../external-doc/import-snapshot';
import { isGrantCode, takePendingGrant, type PendingGrantDoc } from '../../external-doc/pending-grant';
import { signState } from '../../external-doc/signing';
import { openToken } from '../../external-doc/token-crypto';
import { buildCalendarAuthorizeUrl, deleteCalendar } from './gcal-client';
import { eligibility, FEATURE_BLOCK } from './eligibility';
import { otherGrantInUse, revokeUnlessShared } from './grant-use';
import { calsyncGrantId, calsyncRedirectUri, calsyncSecretValues, type CalsyncSecretValues } from './oauth';
import { syncAll } from './push';
import { CALSYNC_SECRETS } from './secrets';
import * as store from './store';

const CF_NAME = 'calendarSync';

/** HttpsError messages: i18n keys the client shows. */
export const CALSYNC_ERROR = {
  notAllowed: '@calendar/calevent.sync.error.notAllowed',
  invalid: '@calendar/calevent.sync.error.invalid',
  /** the grant code is unknown, used, expired or belongs to someone else */
  grantInvalid: '@calendar/calevent.sync.error.grantInvalid',
  /** there is no connection to run */
  reconnect: '@calendar/calevent.sync.error.reconnect',
  /** another run of this sync is under way */
  busy: '@calendar/calevent.sync.error.busy',
  failed: '@calendar/calevent.sync.error.failed',
} as const;

export interface Caller {
  uid: string;
  tenantId: string;
  personKey: string;
}

export interface DisconnectDeps {
  secrets(): CalsyncSecretValues;
  refreshAccess(refreshToken: string, clientId: string, clientSecret: string): Promise<string>;
  deleteCalendar(accessToken: string, calendarId: string): Promise<void>;
  revokeToken(token: string): Promise<void>;
  otherGrantInUse(email: string, ownPath: string): Promise<boolean>;
}

export interface CalendarSyncDeps extends DisconnectDeps {
  now(): number;
  readUser(uid: string): Promise<CallerUser | undefined>;
  readAppConfig(tenantId: string): Promise<{ appDomain: string; enabledFeatures: string[] }>;
  isEmulator(): boolean;
  redirectUri(): string;
  newNonce(): string;
  takePendingGrant(id: string): Promise<PendingGrantDoc | undefined>;
  syncAll(syncId: string): Promise<{ written: number; removed: number }>;
}

const refuse = (code: FunctionsErrorCode, message: string): never => {
  throw new HttpsError(code, message);
};

const errName = (err: unknown) => (err instanceof Error ? err.name : 'unknown');
/** Only our own sanitised messages (status + Google reason): never a token or a code. */
const errMessage = (err: unknown) => (err instanceof Error ? err.message : '');

const syncIdOf = (caller: Caller): string => `${caller.uid}_${caller.tenantId}`;
const syncPath = (syncId: string): string => `${CalendarSyncCollection}/${syncId}`;

function toHttpsError(err: unknown, syncId: string): HttpsError {
  if (err instanceof HttpsError) return err;
  if (err instanceof store.SyncBusyError) return new HttpsError('aborted', CALSYNC_ERROR.busy);
  logger.error(`${CF_NAME}: failed`, { syncId, error: errName(err), detail: errMessage(err) });
  return new HttpsError('internal', CALSYNC_ERROR.failed);
}

// ---------------------------------------------------------------------------------------------
// The Google side of a sync. Both run under the sync's lock.

/** The stored refresh token, or undefined when there is none or it cannot be read. */
async function storedToken(syncId: string, deps: DisconnectDeps): Promise<string | undefined> {
  const sealed = await store.readSealedToken(syncId);
  if (!sealed) return undefined;
  try {
    return openToken(sealed, deps.secrets().tokenKey, store.tokenKeyOf(syncId));
  } catch (err) {
    logger.warn(`${CF_NAME}: stored token unreadable`, { syncId, error: errName(err) });
    return undefined;
  }
}

/** Deletes the app-created calendar with the first token that manages it. Best effort. */
async function deleteGoogleCalendar(syncId: string, tokens: (string | undefined)[], deps: DisconnectDeps): Promise<void> {
  const calendarId = await store.readCalendarId(syncId);
  if (!calendarId) return;
  const { clientId, clientSecret } = deps.secrets();
  for (const token of tokens) {
    if (!token) continue;
    try {
      await deps.deleteCalendar(await deps.refreshAccess(token, clientId, clientSecret), calendarId);
      return;
    } catch (err) {
      logger.warn(`${CF_NAME}: google calendar not deleted`, { syncId, error: errName(err), detail: errMessage(err) });
    }
  }
}

/**
 * Ends a sync: Google calendar and grant (best effort), then token, state and sync doc. Idempotent, and it
 * works from the syncId alone when the sync doc is already gone — `accountEmail` then names the account;
 * without it the grant is left alone. Throws `SyncBusyError` while another run holds the sync.
 * `onlyIfGone` (the deletion trigger) does nothing when the sync doc exists: the member has connected again.
 * The caller binds CALSYNC_SECRETS.
 */
export async function disconnectSync(
  syncId: string, accountEmail?: string, deps: DisconnectDeps = realCalendarSyncDeps, options: { onlyIfGone?: boolean } = {},
): Promise<void> {
  await store.withSyncLock(syncId, async () => {
    const sync = await store.readSync(syncId);
    // checked under the lock: a reconnect writes its doc under it too
    if (sync && options.onlyIfGone) return;
    const email = sync?.accountEmail || accountEmail || '';
    const token = await storedToken(syncId, deps);
    await deleteGoogleCalendar(syncId, [token], deps);
    if (token) await revokeUnlessShared(token, email, syncPath(syncId), deps);
    await store.deleteSealedToken(syncId);
    await store.deleteState(syncId);
    await store.deleteSync(syncId);
  });
}

// ---------------------------------------------------------------------------------------------
// Ops

type Data = Record<string, unknown>;

/** The app config of a tenant that has the feature block; refuses every other one. */
async function enabledConfig(caller: Caller, deps: CalendarSyncDeps): Promise<{ appDomain: string }> {
  const config = await deps.readAppConfig(caller.tenantId);
  if (!config.enabledFeatures.includes(FEATURE_BLOCK)) return refuse('permission-denied', CALSYNC_ERROR.notAllowed);
  return config;
}

export async function connectStart(caller: Caller, data: Data, deps: CalendarSyncDeps): Promise<{ url: string }> {
  const config = await enabledConfig(caller, deps);
  const allowed = allowedReturnOrigins(config.appDomain, caller.tenantId, deps.isEmulator());
  const origin = returnOrigin(typeof data['returnOrigin'] === 'string' ? data['returnOrigin'] : '', allowed);
  if (!origin) return refuse('invalid-argument', CALSYNC_ERROR.notAllowed);
  const { clientId, signingKey } = deps.secrets();
  const state = signState(
    { uid: caller.uid, tenantId: caller.tenantId, returnOrigin: origin, exp: deps.now() + OAUTH_STATE_TTL_MS, nonce: deps.newNonce() },
    signingKey,
  );
  return { url: buildCalendarAuthorizeUrl(clientId, deps.redirectUri(), state) };
}

/** A grant of someone else (a forwarded consent link) is dropped, and revoked unless the account is in use. */
async function refuseForeignGrant(caller: Caller, grant: PendingGrantDoc, deps: CalendarSyncDeps): Promise<never> {
  logger.warn(`${CF_NAME}: grant of another user refused`, { uid: caller.uid });
  try {
    const token = openToken(grant.sealed, deps.secrets().tokenKey, store.tokenKeyOf(grant.connectionKey));
    await revokeUnlessShared(token, grant.email, '', deps);
  } catch (err) {
    logger.warn(`${CF_NAME}: foreign grant not revoked`, { uid: caller.uid, error: errName(err) });
  }
  return refuse('permission-denied', CALSYNC_ERROR.grantInvalid);
}

/** Drops the calendar of an earlier connection, so that a member never has two. */
async function replaceSync(syncId: string, grant: PendingGrantDoc, deps: CalendarSyncDeps): Promise<void> {
  const oldEmail = (await store.readSync(syncId))?.accountEmail ?? '';
  const oldToken = await storedToken(syncId, deps);
  const newToken = openToken(grant.sealed, deps.secrets().tokenKey, store.tokenKeyOf(syncId));
  // the new token is the fallback: for the same account it manages the old calendar too
  await deleteGoogleCalendar(syncId, [oldToken, newToken], deps);
  // the same account keeps its grant: revoking the old token would take the new one with it
  if (oldToken && oldEmail.toLowerCase() !== grant.email.toLowerCase()) {
    await revokeUnlessShared(oldToken, oldEmail, syncPath(syncId), deps);
  }
  await store.deleteState(syncId);
}

/** Activates the grant the OAuth callback parked, for the user who started the flow only, and fills the calendar. */
export async function connectFinish(caller: Caller, data: Data, deps: CalendarSyncDeps): Promise<{ ok: true }> {
  const code = data['grant'];
  if (!isGrantCode(code)) return refuse('invalid-argument', CALSYNC_ERROR.invalid);
  await enabledConfig(caller, deps);
  const syncId = syncIdOf(caller);
  const connecting = Object.assign(new CalendarSyncModel(caller.tenantId), { okey: syncId, personKey: caller.personKey });
  // before the grant is taken: a user who may not sync gets no calendar filled
  if (!(await eligibility()(connecting))) return refuse('permission-denied', CALSYNC_ERROR.notAllowed);
  try {
    // the grant is taken inside the lock: a busy sync leaves the code usable
    await store.withSyncLock(syncId, async () => {
      const grant = await deps.takePendingGrant(calsyncGrantId(code));
      if (!grant || grant.expiresAt < deps.now()) return refuse('permission-denied', CALSYNC_ERROR.grantInvalid);
      if (grant.uid !== caller.uid || grant.tenantId !== caller.tenantId) return refuseForeignGrant(caller, grant, deps);
      await replaceSync(syncId, grant, deps);
      await store.writeSealedToken(syncId, grant.sealed);
      const sync = new CalendarSyncModel(caller.tenantId);
      Object.assign(sync, { okey: syncId, personKey: caller.personKey, accountEmail: grant.email });
      await store.writeSync(sync);
    });
  } catch (err) {
    throw toHttpsError(err, syncId);
  }
  try {
    await deps.syncAll(syncId);
  } catch (err) {
    // the connection stands: the sync doc carries the error, and the next run repairs it
    logger.warn(`${CF_NAME}: first sync failed`, { syncId, error: errName(err) });
  }
  return { ok: true };
}

export async function syncNow(caller: Caller, _data: Data, deps: CalendarSyncDeps): Promise<{ written: number; removed: number }> {
  await enabledConfig(caller, deps);
  const syncId = syncIdOf(caller);
  // the user may have been archived, or be linked to another person than the one the calendar shows
  if (!(await eligibility()(await liveSync(syncId)))) return refuse('permission-denied', CALSYNC_ERROR.notAllowed);
  let counts: { written: number; removed: number };
  try {
    counts = await deps.syncAll(syncId);
  } catch (err) {
    throw toHttpsError(err, syncId);
  }
  // the run itself may have found the access taken back: it then ends without an error
  await liveSync(syncId);
  return counts;
}

/** Refuses with «reconnect» when there is no connection to run. */
async function liveSync(syncId: string): Promise<CalendarSyncModel> {
  const sync = await store.readSync(syncId);
  if (!sync || sync.state === 'revoked') return refuse('failed-precondition', CALSYNC_ERROR.reconnect);
  return sync;
}

export async function disconnect(caller: Caller, _data: Data, deps: CalendarSyncDeps): Promise<{ ok: true }> {
  const syncId = syncIdOf(caller);
  try {
    await disconnectSync(syncId, undefined, deps);
  } catch (err) {
    throw toHttpsError(err, syncId);
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Router

/** The caller from the ID token and users/{uid}. */
async function resolveCaller(request: CallableRequest, deps: CalendarSyncDeps): Promise<Caller> {
  const uid = request.auth?.uid;
  if (!uid) return refuse('unauthenticated', CALSYNC_ERROR.notAllowed);
  if (isImpersonated({ impersonatedBy: request.auth?.token?.['impersonatedBy'] })) return refuse('permission-denied', CALSYNC_ERROR.notAllowed);
  const user = await deps.readUser(uid);
  const tenantId = user?.tenants[0] ?? '';
  const personKey = user?.personKey ?? '';
  if (!tenantId || !personKey) return refuse('permission-denied', CALSYNC_ERROR.notAllowed);
  return { uid, tenantId, personKey };
}

type Op = (caller: Caller, data: Data, deps: CalendarSyncDeps) => Promise<unknown>;

export function makeCalendarSyncOps(deps: CalendarSyncDeps): Record<string, OpHandler> {
  const wrap = (name: string, op: Op): OpHandler => async request => {
    checkAppCheckToken(request, `${CF_NAME}.${name}`);
    const caller = await resolveCaller(request, deps);
    const data = request.data && typeof request.data === 'object' ? (request.data as Data) : {};
    return op(caller, data, deps);
  };
  return {
    connectStart: wrap('connectStart', connectStart),
    connectFinish: wrap('connectFinish', connectFinish),
    syncNow: wrap('syncNow', syncNow),
    disconnect: wrap('disconnect', disconnect),
  };
}

export const realCalendarSyncDeps: CalendarSyncDeps = {
  now: () => Date.now(),
  secrets: calsyncSecretValues,
  readUser: uid => realImportDeps.readUser(uid),
  readAppConfig: async tenantId => {
    const d = (await getFirestore().collection(AppConfigCollection).doc(tenantId).get()).data();
    return {
      appDomain: typeof d?.['appDomain'] === 'string' ? d['appDomain'] : '',
      enabledFeatures: Array.isArray(d?.['enabledFeatures']) ? (d['enabledFeatures'] as string[]) : [],
    };
  },
  isEmulator: () => process.env['FUNCTIONS_EMULATOR'] === 'true',
  redirectUri: () => calsyncRedirectUri(),
  newNonce: () => randomUUID(),
  takePendingGrant,
  refreshAccess: (token, clientId, clientSecret) => gdrive.refreshAccess(token, clientId, clientSecret),
  deleteCalendar: (token, calendarId) => deleteCalendar(token, calendarId),
  revokeToken: token => gdrive.revokeToken(token),
  otherGrantInUse,
  syncAll: syncId => syncAll(syncId),
};

export const CALENDAR_SYNC_OPTIONS = {
  cors: true,
  region: 'europe-west6',
  enforceAppCheck: true,
  secrets: CALSYNC_SECRETS,
  // connectFinish and syncNow run syncAll: up to 45 s lock wait plus a refill of the whole calendar
  timeoutSeconds: 540,
  memory: '512MiB' as const,
};

export const calendarSync = makeOpRouter(CF_NAME, CALENDAR_SYNC_OPTIONS, makeCalendarSyncOps(realCalendarSyncDeps));
