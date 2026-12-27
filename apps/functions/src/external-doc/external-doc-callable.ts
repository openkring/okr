// The `externalDoc` router callable: connect a Google account, hand the Picker its token, link Drive files to
// folders and manage the links. Every op: App Check, an authenticated caller who is not impersonated, tenant and
// personKey from users/{uid} (never request data), and only the caller's own connections and links.
// Errors reach the client as HttpsError with an i18n key as message; logs carry okeys and error names only,
// never tokens, codes, state or file ids.
import { createHash, randomUUID } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError, type CallableRequest, type FunctionsErrorCode } from 'firebase-functions/v2/https';
import {
  AppConfigCollection, ExternalDocCollection, ExternalDocModel, ProviderConnectionCollection, ProviderConnectionModel,
  ProviderTokenCollection, type ProviderTokenDoc,
} from '@okr/shared-models';
import { publicAppOrigin, zurichStoreDateTime } from '@okr/shared-util-core';
import { checkAppCheckToken } from '@okr/shared-util-functions';
import { makeOpRouter, type OpHandler } from '../_router';
import { isImpersonated } from '../_shared/impersonation';
import { otherGrantInUse, revokeUnlessShared } from '../calendar/google-sync/grant-use';
import * as gdrive from './gdrive-client';
import { ExportTooLargeError, TokenRevokedError, UpstreamGoneError } from './gdrive-client';
import { exportPlan, FolderNotAllowedError, mayLinkInto, returnOrigin, UnsupportedFileError } from './external-doc.decide';
import { openWatch, realSyncDeps, type SyncDeps } from './external-doc-sync';
import { oauthRedirectUri } from './external-doc-oauth';
import { isGrantCode, pendingGrantId, takePendingGrant, type PendingGrantDoc } from './pending-grant';
import { accessTokenFor, EXTDOC_ERROR, importSnapshot, importWithToken, recordRefFailure, type ImportResult } from './import-snapshot';
import { EXTDOC_SECRETS } from './secrets';
import { signState } from './signing';
import { openToken } from './token-crypto';

const CF_NAME = 'externalDoc';
/** How long a connect link (its signed state) stays valid. */
export const OAUTH_STATE_TTL_MS = 10 * 60_000;
/** Google access tokens live one hour; refreshAccess does not report it, so the Picker is told a little less. */
export const PICKER_TOKEN_TTL_SEC = 3_000;
/** The dev server origin, allowed as return origin only in the emulator. */
export const DEV_ORIGIN = 'http://localhost:4200';

/** HttpsError messages: i18n keys the client shows (besides EXTDOC_ERROR). */
export const EXTDOC_CALL_ERROR = {
  notAllowed: '@content.externalDoc.error.notAllowed',
  invalid: '@content.externalDoc.error.invalid',
  duplicate: '@content.externalDoc.error.duplicate',
  gone: '@content.externalDoc.error.gone',
  /** the grant code is unknown, used, expired or belongs to someone else */
  grantInvalid: '@content.externalDoc.error.grantInvalid',
} as const;

export interface Caller {
  uid: string;
  tenantId: string;
  personKey: string;
}

export interface CallableDeps extends SyncDeps {
  readAppDomain(tenantId: string): Promise<string>;
  isEmulator(): boolean;
  redirectUri(): string;
  newNonce(): string;
  /** Stores the ref unless a live (not archived) ref exists under its okey; an archived one is replaced. */
  reserveRef(ref: ExternalDocModel): Promise<'created' | 'duplicate'>;
  /** The connection's refs that are not archived. */
  listRefsOfConnection(connectionKey: string): Promise<ExternalDocModel[]>;
  deleteSealedToken(connectionKey: string): Promise<void>;
  revokeToken(token: string): Promise<void>;
  /** Is the Google account used by another connection or calendar sync? A revoke would cut that one off too. */
  otherGrantInUse(email: string, ownPath: string): Promise<boolean>;
  /** Reads AND deletes a pending grant in one transaction (one-time use); undefined when there is none. */
  takePendingGrant(id: string): Promise<PendingGrantDoc | undefined>;
  /** Writes the sealed token first, then the connection: an active connection always has its token. */
  saveConnection(conn: ProviderConnectionModel, sealed: string): Promise<void>;
}

const refuse = (code: FunctionsErrorCode, message: string): never => {
  throw new HttpsError(code, message);
};

const errName = (err: unknown) => (err instanceof Error ? err.name : 'unknown');

/** Only ever our own sanitised messages (status + Google reason, key names): never a token, code, grant or file id. */
const errMessage = (err: unknown) => (err instanceof Error ? err.message : '');

/** A Drive / import failure as the client sees it. */
export function toHttpsError(err: unknown, context: Record<string, string>): HttpsError {
  if (err instanceof HttpsError) return err;
  if (err instanceof TokenRevokedError) return new HttpsError('failed-precondition', EXTDOC_ERROR.reconnect);
  if (err instanceof UpstreamGoneError) return new HttpsError('not-found', EXTDOC_CALL_ERROR.gone);
  if (err instanceof ExportTooLargeError) return new HttpsError('failed-precondition', EXTDOC_ERROR.tooLarge);
  if (err instanceof UnsupportedFileError) return new HttpsError('failed-precondition', EXTDOC_ERROR.unsupported);
  if (err instanceof FolderNotAllowedError) return new HttpsError('permission-denied', EXTDOC_CALL_ERROR.notAllowed);
  logger.error(`${CF_NAME}: failed`, { ...context, error: errName(err), detail: errMessage(err) });
  return new HttpsError('internal', EXTDOC_ERROR.failed);
}

/** A Firestore document key from request data: a short string without a slash. */
function docKey(v: unknown): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 128 || v.includes('/') || v === '.' || v === '..') {
    return refuse('invalid-argument', EXTDOC_CALL_ERROR.invalid);
  }
  return v;
}

/** A Drive file id (letters, digits, `-`, `_`). */
function driveFileId(v: unknown): string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(v)) return refuse('invalid-argument', EXTDOC_CALL_ERROR.invalid);
  return v;
}

/** The app origins of a tenant the OAuth callback may return to; the dev server only in the emulator. */
export function allowedReturnOrigins(appDomain: string, tenantId: string, emulator: boolean): string[] {
  const origins = [publicAppOrigin(appDomain, tenantId), publicAppOrigin('', tenantId)];
  if (emulator) origins.push(DEV_ORIGIN);
  return [...new Set(origins)];
}

/** A link's okey from its connection and Drive file: one live link per pair. Hashed, so no file id is in a key or log. */
export function externalDocKeyOf(connectionKey: string, fileId: string): string {
  return `gdrive-${createHash('sha256').update(`${connectionKey}\0${fileId}`).digest('hex').slice(0, 32)}`;
}

/** The caller from the ID token and users/{uid}. */
export async function resolveCaller(request: CallableRequest, deps: Pick<CallableDeps, 'readUser'>): Promise<Caller> {
  const uid = request.auth?.uid;
  if (!uid) return refuse('unauthenticated', EXTDOC_CALL_ERROR.notAllowed);
  if (isImpersonated({ impersonatedBy: request.auth?.token?.['impersonatedBy'] })) return refuse('permission-denied', EXTDOC_CALL_ERROR.notAllowed);
  const user = await deps.readUser(uid);
  const tenantId = user?.tenants[0] ?? '';
  const personKey = user?.personKey ?? '';
  if (!tenantId || !personKey) return refuse('permission-denied', EXTDOC_CALL_ERROR.notAllowed);
  return { uid, tenantId, personKey };
}

async function ownConnection(caller: Caller, key: unknown, deps: CallableDeps): Promise<ProviderConnectionModel> {
  const conn = await deps.readConnection(docKey(key));
  if (!conn || conn.isArchived || conn.ownerUid !== caller.uid || !conn.tenants.includes(caller.tenantId)) {
    return refuse('permission-denied', EXTDOC_CALL_ERROR.notAllowed);
  }
  return conn;
}

async function activeConnection(caller: Caller, key: unknown, deps: CallableDeps): Promise<ProviderConnectionModel> {
  const conn = await ownConnection(caller, key, deps);
  if (conn.status !== 'active') refuse('failed-precondition', EXTDOC_ERROR.reconnect);
  return conn;
}

async function ownRef(caller: Caller, key: unknown, deps: CallableDeps): Promise<ExternalDocModel> {
  const ref = await deps.readRef(docKey(key));
  if (!ref || ref.isArchived || ref.ownerPersonKey !== caller.personKey || !ref.tenants.includes(caller.tenantId)) {
    return refuse('permission-denied', EXTDOC_CALL_ERROR.notAllowed);
  }
  return ref;
}

async function tokenOf(conn: ProviderConnectionModel, deps: CallableDeps): Promise<string> {
  try {
    return await accessTokenFor(conn, deps);
  } catch (err) {
    throw toHttpsError(err, { connectionKey: conn.okey });
  }
}

/** Stops a ref's watch channel; best effort (an unstopped channel expires within a day and is then ignored). */
async function stopRefChannel(ref: ExternalDocModel, token: string | undefined, deps: CallableDeps): Promise<void> {
  if (!token || !ref.watchChannelId || !ref.watchResourceId) return;
  try {
    await deps.drive.stopChannel(token, ref.watchChannelId, ref.watchResourceId);
  } catch (err) {
    logger.warn(`${CF_NAME}: channel not stopped`, { refKey: ref.okey, error: errName(err) });
  }
}

const NO_CHANNEL: Partial<ExternalDocModel> = { watchChannelId: '', watchResourceId: '', watchExpiresAt: 0 };

type Data = Record<string, unknown>;

// ---------------------------------------------------------------------------------------------
// Ops

export async function connectStart(caller: Caller, data: Data, deps: CallableDeps): Promise<{ url: string }> {
  const allowed = allowedReturnOrigins(await deps.readAppDomain(caller.tenantId), caller.tenantId, deps.isEmulator());
  const origin = returnOrigin(typeof data['returnOrigin'] === 'string' ? data['returnOrigin'] : '', allowed);
  if (!origin) return refuse('invalid-argument', EXTDOC_CALL_ERROR.notAllowed);
  const { clientId, signingKey } = deps.secrets();
  const state = signState(
    { uid: caller.uid, tenantId: caller.tenantId, returnOrigin: origin, exp: deps.now() + OAUTH_STATE_TTL_MS, nonce: deps.newNonce() },
    signingKey,
  );
  return { url: gdrive.buildAuthorizeUrl(clientId, deps.redirectUri(), state) };
}

/**
 * Activates the grant the OAuth callback parked, for the signed-in user who started the flow only. A grant of
 * someone else (a forwarded consent link) is dropped, and revoked at Google unless the account is in
 * use; every grant code works once.
 */
export async function connectFinish(caller: Caller, data: Data, deps: CallableDeps): Promise<{ connectionKey: string }> {
  const code = data['grant'];
  if (!isGrantCode(code)) return refuse('invalid-argument', EXTDOC_CALL_ERROR.invalid);
  const grant = await deps.takePendingGrant(pendingGrantId(code));
  if (!grant) return refuse('permission-denied', EXTDOC_CALL_ERROR.grantInvalid);
  if (grant.expiresAt < deps.now()) return refuse('permission-denied', EXTDOC_CALL_ERROR.grantInvalid);
  if (grant.uid !== caller.uid || grant.tenantId !== caller.tenantId) {
    logger.warn(`${CF_NAME}: grant of another user refused`, { uid: caller.uid, connectionKey: grant.connectionKey });
    try {
      await revokeUnlessShared(openToken(grant.sealed, deps.secrets().tokenKey, grant.connectionKey), grant.email, '', deps);
    } catch (err) {
      logger.warn(`${CF_NAME}: foreign grant not revoked`, { connectionKey: grant.connectionKey, error: errName(err) });
    }
    return refuse('permission-denied', EXTDOC_CALL_ERROR.grantInvalid);
  }
  const conn = new ProviderConnectionModel(caller.tenantId);
  Object.assign(conn, {
    okey: grant.connectionKey,
    ownerPersonKey: caller.personKey,
    ownerUid: caller.uid,
    accountEmail: grant.email,
    scopes: grant.scopes,
    status: 'active',
    connectedAt: zurichStoreDateTime(new Date(deps.now())),
    lastError: '',
  });
  await deps.saveConnection(conn, grant.sealed);
  return { connectionKey: conn.okey };
}

export async function pickerToken(caller: Caller, data: Data, deps: CallableDeps): Promise<{ accessToken: string; expiresInSec: number }> {
  const conn = await activeConnection(caller, data['connectionKey'], deps);
  return { accessToken: await tokenOf(conn, deps), expiresInSec: PICKER_TOKEN_TTL_SEC };
}

export async function link(caller: Caller, data: Data, deps: CallableDeps): Promise<{ externalDocKey: string }> {
  const fileId = driveFileId(data['fileId']);
  const folderKey = docKey(data['folderKey']);
  const conn = await activeConnection(caller, data['connectionKey'], deps);
  if (!mayLinkInto(await deps.readFolder(folderKey), caller)) return refuse('permission-denied', EXTDOC_CALL_ERROR.notAllowed);

  const token = await tokenOf(conn, deps);
  const key = externalDocKeyOf(conn.okey, fileId);
  let meta: gdrive.FileMeta;
  try {
    meta = await deps.drive.getFileMeta(token, fileId);
    if (meta.trashed) throw new UpstreamGoneError('drive file trashed');
    exportPlan(meta.mimeType); // refuses forms, folders, shortcuts before anything is stored
  } catch (err) {
    throw toHttpsError(err, { refKey: key });
  }

  const ref = new ExternalDocModel(caller.tenantId);
  Object.assign(ref, {
    okey: key,
    connectionKey: conn.okey,
    ownerPersonKey: caller.personKey,
    fileId,
    title: meta.name,
    mimeType: meta.mimeType,
    webViewLink: meta.webViewLink,
    folderKey,
    upstreamVersion: meta.version,
  });
  if ((await deps.reserveRef(ref)) === 'duplicate') return refuse('already-exists', EXTDOC_CALL_ERROR.duplicate);

  const nowMs = deps.now();
  try {
    const channel = await openWatch(fileId, token, nowMs, deps);
    await deps.updateRef(key, channel);
    Object.assign(ref, channel);
  } catch (err) {
    // the link stands: without a channel (watchExpiresAt 0) the half-hourly job opens one
    logger.warn(`${CF_NAME}: watch not started`, { refKey: key, error: errName(err) });
    if (err instanceof UpstreamGoneError) await recordRefFailure(key, err, deps);
  }
  try {
    await importWithToken(ref, token, deps);
  } catch (err) {
    // recorded on the ref (lastError / upstreamGone); the list shows it, the link itself succeeded
    logger.warn(`${CF_NAME}: first import failed`, { refKey: key, error: errName(err) });
  }
  return { externalDocKey: key };
}

export async function importNow(caller: Caller, data: Data, deps: CallableDeps): Promise<{ result: ImportResult }> {
  const ref = await ownRef(caller, data['externalDocKey'], deps);
  if (ref.upstreamGone) return refuse('not-found', EXTDOC_CALL_ERROR.gone);
  await activeConnection(caller, ref.connectionKey, deps);
  try {
    return { result: await importSnapshot(ref.okey, deps) };
  } catch (err) {
    throw toHttpsError(err, { refKey: ref.okey });
  }
}

export async function setAutoImport(caller: Caller, data: Data, deps: CallableDeps): Promise<{ autoImport: boolean }> {
  const ref = await ownRef(caller, data['externalDocKey'], deps);
  const autoImport = data['autoImport'];
  if (typeof autoImport !== 'boolean') return refuse('invalid-argument', EXTDOC_CALL_ERROR.invalid);
  await deps.updateRef(ref.okey, { autoImport });
  return { autoImport };
}

/** Stops the channel and archives the link; its snapshots stay in the folder. */
export async function unlink(caller: Caller, data: Data, deps: CallableDeps): Promise<{ ok: true }> {
  const ref = await ownRef(caller, data['externalDocKey'], deps);
  const conn = await deps.readConnection(ref.connectionKey);
  let token: string | undefined;
  if (conn?.status === 'active' && ref.watchChannelId) {
    token = await accessTokenFor(conn, deps).catch((err: unknown) => {
      logger.warn(`${CF_NAME}: no token to stop the channel`, { refKey: ref.okey, error: errName(err) });
      return undefined;
    });
  }
  await stopRefChannel(ref, token, deps);
  await deps.updateRef(ref.okey, { ...NO_CHANNEL, isArchived: true, pendingChangeAt: '' });
  return { ok: true };
}

/**
 * Stops every channel of the connection, revokes the grant at Google (unless the account is used elsewhere),
 * deletes the token, status `revoked`.
 */
export async function disconnect(caller: Caller, data: Data, deps: CallableDeps): Promise<{ ok: true }> {
  const conn = await ownConnection(caller, data['connectionKey'], deps);
  const { clientId, clientSecret, tokenKey } = deps.secrets();
  let refreshToken: string | undefined;
  try {
    const sealed = await deps.readSealedToken(conn.okey);
    refreshToken = sealed ? openToken(sealed, tokenKey, conn.okey) : undefined;
  } catch (err) {
    logger.warn(`${CF_NAME}: stored token unreadable`, { connectionKey: conn.okey, error: errName(err) });
  }
  let accessToken: string | undefined;
  if (refreshToken && conn.status === 'active') {
    accessToken = await deps.drive.refreshAccess(refreshToken, clientId, clientSecret).catch(() => undefined);
  }
  for (const ref of await deps.listRefsOfConnection(conn.okey)) {
    await stopRefChannel(ref, accessToken, deps);
    if (ref.watchChannelId) await deps.updateRef(ref.okey, NO_CHANNEL);
  }
  if (refreshToken) await revokeUnlessShared(refreshToken, conn.accountEmail, `${ProviderConnectionCollection}/${conn.okey}`, deps);
  await deps.deleteSealedToken(conn.okey);
  await deps.updateConnection(conn.okey, { status: 'revoked', lastError: '' });
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Router

type Op = (caller: Caller, data: Data, deps: CallableDeps) => Promise<unknown>;

export function makeExternalDocOps(deps: CallableDeps): Record<string, OpHandler> {
  const wrap = (name: string, op: Op): OpHandler => async (request) => {
    checkAppCheckToken(request, `${CF_NAME}.${name}`);
    const caller = await resolveCaller(request, deps);
    const data = request.data && typeof request.data === 'object' ? (request.data as Data) : {};
    return op(caller, data, deps);
  };
  return {
    connectStart: wrap('connectStart', connectStart),
    connectFinish: wrap('connectFinish', connectFinish),
    pickerToken: wrap('pickerToken', pickerToken),
    link: wrap('link', link),
    importNow: wrap('importNow', importNow),
    setAutoImport: wrap('setAutoImport', setAutoImport),
    unlink: wrap('unlink', unlink),
    disconnect: wrap('disconnect', disconnect),
  };
}

const plain = (ref: ExternalDocModel): Record<string, unknown> => {
  const { okey, ...rest } = ref;
  void okey;
  return { ...rest };
};

export const realCallableDeps: CallableDeps = {
  ...realSyncDeps,
  readAppDomain: async (tenantId) => {
    const d = (await getFirestore().collection(AppConfigCollection).doc(tenantId).get()).data();
    return typeof d?.['appDomain'] === 'string' ? d['appDomain'] : '';
  },
  isEmulator: () => process.env['FUNCTIONS_EMULATOR'] === 'true',
  redirectUri: () => oauthRedirectUri(),
  newNonce: () => randomUUID(),
  reserveRef: (ref) => {
    const db = getFirestore();
    const doc = db.collection(ExternalDocCollection).doc(ref.okey);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(doc);
      if (snap.exists && snap.data()?.['isArchived'] !== true) return 'duplicate' as const;
      tx.set(doc, plain(ref));
      return 'created' as const;
    });
  },
  listRefsOfConnection: async (connectionKey) => {
    const snap = await getFirestore().collection(ExternalDocCollection).where('connectionKey', '==', connectionKey).get();
    return snap.docs.map((d) => ({ ...d.data(), okey: d.id }) as ExternalDocModel).filter((r) => !r.isArchived);
  },
  deleteSealedToken: async (key) => { await getFirestore().collection(ProviderTokenCollection).doc(key).delete(); },
  revokeToken: (token) => gdrive.revokeToken(token),
  takePendingGrant,
  otherGrantInUse,
  saveConnection: async (conn, sealed) => {
    const db = getFirestore();
    const tokenDoc: ProviderTokenDoc = { sealed };
    await db.collection(ProviderTokenCollection).doc(conn.okey).set(tokenDoc);
    const { okey, ...data } = conn;
    await db.collection(ProviderConnectionCollection).doc(okey).set({ ...data });
  },
};

export const EXTERNAL_DOC_OPTIONS = {
  cors: true,
  region: 'europe-west6',
  enforceAppCheck: true,
  secrets: EXTDOC_SECRETS,
  timeoutSeconds: 300,
  memory: '512MiB' as const,
};

export const externalDoc = makeOpRouter(CF_NAME, EXTERNAL_DOC_OPTIONS, makeExternalDocOps(realCallableDeps));
