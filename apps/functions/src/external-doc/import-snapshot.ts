// Pulls one Google document as a snapshot: a content-hashed DocumentModel in the ref's folder (decision D5).
// Pure of Firestore, Storage and fetch: the caller injects them (ImportDeps), the real adapter is realImportDeps.
// Logs carry ref and connection okeys only, never tokens or file ids.
import { createHash } from 'node:crypto';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import {
  DocumentCollection, DocumentModel, ExternalDocCollection, ExternalDocModel, FolderCollection, ProviderConnectionCollection,
  ProviderConnectionModel, ProviderTokenCollection, UserCollection, type FolderModel, type ProviderTokenDoc,
} from '@okr/shared-models';
import { zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';
import { contentDocumentPath, planUpload } from '@okr/content-document-util';
import * as gdrive from './gdrive-client';
import { ExportTooLargeError, TokenRevokedError, UpstreamGoneError, type FileMeta } from './gdrive-client';
import { exportPlan, FolderNotAllowedError, mayLinkInto, snapshotTitle, UnsupportedFileError } from './external-doc.decide';
import { openToken } from './token-crypto';
import { extdocSigningKey, extdocTokenKey, gdriveClientId, gdriveClientSecret } from './secrets';

/** `lastError` values on a ref or connection: i18n keys the list shows. */
export const EXTDOC_ERROR = {
  tooLarge: '@content.externalDoc.error.tooLarge',
  unsupported: '@content.externalDoc.error.unsupported',
  reconnect: '@content.externalDoc.error.reconnect',
  failed: '@content.externalDoc.error.failed',
  notAllowed: '@content.externalDoc.error.notAllowed',
} as const;

export interface CallerUser {
  tenants: string[];
  personKey: string;
}

export type ImportResult = 'imported' | 'unchanged' | 'deduplicated';

export interface ExtDocSecrets {
  clientId: string;
  clientSecret: string;
  /** AES key for the sealed refresh tokens only. */
  tokenKey: string;
  /** HMAC key for the watch-channel tokens only. */
  signingKey: string;
}

export interface DriveApi {
  refreshAccess(refreshToken: string, clientId: string, clientSecret: string): Promise<string>;
  getFileMeta(token: string, fileId: string): Promise<FileMeta>;
  fetchBytes(token: string, fileId: string, plan: gdrive.ExportPlan): Promise<Uint8Array>;
  watchFile(token: string, fileId: string, channelId: string, address: string, channelTok: string, expirationMs: number): Promise<{ resourceId: string; expiration: number }>;
  stopChannel(token: string, channelId: string, resourceId: string): Promise<void>;
}

export interface ImportDeps {
  now(): number;
  secrets(): ExtDocSecrets;
  drive: DriveApi;
  readRef(refKey: string): Promise<ExternalDocModel | undefined>;
  updateRef(refKey: string, patch: Partial<ExternalDocModel>): Promise<void>;
  readConnection(connectionKey: string): Promise<ProviderConnectionModel | undefined>;
  updateConnection(connectionKey: string, patch: Partial<ProviderConnectionModel>): Promise<void>;
  readSealedToken(connectionKey: string): Promise<string | undefined>;
  /** users/{uid}: tenants and personKey. */
  readUser(uid: string): Promise<CallerUser | undefined>;
  readFolder(folderKey: string): Promise<FolderModel | undefined>;
  readDocument(key: string): Promise<DocumentModel | undefined>;
  /** Adds the folder to an existing document and un-archives it. */
  addFolder(key: string, folderKey: string): Promise<void>;
  upload(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** Creates the document under its okey; false when one already exists (another writer won the race). */
  createDocument(doc: DocumentModel): Promise<boolean>;
}

/**
 * A fresh access token for an active connection. On `invalid_grant` the connection turns `expired`
 * (the list then offers «Neu verbinden») and the TokenRevokedError is rethrown.
 */
export async function accessTokenFor(conn: ProviderConnectionModel, deps: ImportDeps): Promise<string> {
  const sealed = await deps.readSealedToken(conn.okey);
  if (!sealed) throw new Error(`external-doc: no token stored for connection ${conn.okey}`);
  const { clientId, clientSecret, tokenKey } = deps.secrets();
  try {
    return await deps.drive.refreshAccess(openToken(sealed, tokenKey, conn.okey), clientId, clientSecret);
  } catch (err) {
    if (err instanceof TokenRevokedError) {
      await deps.updateConnection(conn.okey, { status: 'expired', lastError: EXTDOC_ERROR.reconnect });
    }
    throw err;
  }
}

/** Writes what a failure means onto the ref. TokenRevokedError is recorded on the connection by accessTokenFor. */
export async function recordRefFailure(refKey: string, err: unknown, deps: ImportDeps): Promise<void> {
  if (err instanceof TokenRevokedError) return;
  if (err instanceof UpstreamGoneError) return deps.updateRef(refKey, { upstreamGone: true, pendingChangeAt: '' });
  // a permanent problem: clear the pending change so it is not retried every 30 minutes
  if (err instanceof ExportTooLargeError) return deps.updateRef(refKey, { lastError: EXTDOC_ERROR.tooLarge, pendingChangeAt: '' });
  if (err instanceof UnsupportedFileError) return deps.updateRef(refKey, { lastError: EXTDOC_ERROR.unsupported, pendingChangeAt: '' });
  // the owner lost the right to put files into the folder: stop importing (and renewing its channel) until they act
  if (err instanceof FolderNotAllowedError) {
    return deps.updateRef(refKey, {
      lastError: EXTDOC_ERROR.notAllowed, autoImport: false, pendingChangeAt: '', watchChannelId: '', watchResourceId: '', watchExpiresAt: 0,
    });
  }
  return deps.updateRef(refKey, { lastError: EXTDOC_ERROR.failed });
}

/** The import itself, for a ref whose connection is active and whose access token is at hand. Records failures and rethrows. */
export async function importWithToken(ref: ExternalDocModel, token: string, deps: ImportDeps): Promise<ImportResult> {
  try {
    return await importSteps(ref, token, deps);
  } catch (err) {
    if (err instanceof FolderNotAllowedError && ref.watchChannelId && ref.watchResourceId) {
      // best effort: an unstopped channel expires within a day, and its id is cleared on the ref below
      await deps.drive.stopChannel(token, ref.watchChannelId, ref.watchResourceId).catch(() => undefined);
    }
    await recordRefFailure(ref.okey, err, deps);
    throw err;
  }
}

/**
 * Re-checks, before every import, that the link owner (connection ownerUid → users/{uid}) may still put files into
 * the ref's folder: same mirror of the rules as at link time. Throws FolderNotAllowedError otherwise.
 */
async function assertFolderAllowed(ref: ExternalDocModel, deps: ImportDeps): Promise<void> {
  const conn = await deps.readConnection(ref.connectionKey);
  const user = conn?.ownerUid ? await deps.readUser(conn.ownerUid) : undefined;
  const tenantId = user?.tenants[0] ?? '';
  const allowed = !!user && ref.tenants.includes(tenantId) && user.personKey === ref.ownerPersonKey
    && mayLinkInto(await deps.readFolder(ref.folderKey), { tenantId, personKey: user.personKey });
  if (!allowed) throw new FolderNotAllowedError();
}

/** A download is held in memory (512 MiB function), so this stays below the 100 MB upload cap of storage.rules. */
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

async function importSteps(ref: ExternalDocModel, token: string, deps: ImportDeps): Promise<ImportResult> {
  await assertFolderAllowed(ref, deps);
  const nowMs = deps.now();
  const meta = await deps.drive.getFileMeta(token, ref.fileId);
  if (meta.trashed) throw new UpstreamGoneError('drive file trashed');
  if (meta.version === ref.importedVersion) {
    await deps.updateRef(ref.okey, { upstreamVersion: meta.version, pendingChangeAt: '' });
    return 'unchanged';
  }
  const plan = exportPlan(meta.mimeType);
  // a download is held in memory: refuse above the cap before fetching anything
  if (plan.kind === 'download' && (meta.size ?? 0) > MAX_DOWNLOAD_BYTES) throw new ExportTooLargeError('drive file larger than the document cap');
  const bytes = await deps.drive.fetchBytes(token, ref.fileId, plan);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const tenantId = ref.tenants[0];

  let result: ImportResult;
  const existing = await deps.readDocument(sha);
  if (existing) {
    await addToFolder(existing, ref.folderKey, tenantId, deps);
    result = 'deduplicated';
  } else {
    const fullPath = contentDocumentPath(tenantId, sha, snapshotTitle({ ...ref, title: meta.name }, plan));
    await deps.upload(fullPath, bytes, plan.mimeType);
    const doc = snapshotDocument(ref, meta, plan.mimeType, sha, fullPath, bytes.length, zurichStoreDate(new Date(nowMs)));
    if (await deps.createDocument(doc)) {
      result = 'imported';
    } else {
      await addToFolder(await deps.readDocument(sha), ref.folderKey, tenantId, deps);
      result = 'deduplicated';
    }
  }

  await deps.updateRef(ref.okey, {
    title: meta.name,
    importedVersion: meta.version,
    upstreamVersion: meta.version,
    latestDocumentKey: sha,
    lastImportAt: zurichStoreDateTime(new Date(nowMs)),
    pendingChangeAt: '',
    lastError: '',
  });
  return result;
}

/** Same content already stored: add the ref's folder (un-archiving it); never touch another tenant's document. */
async function addToFolder(existing: DocumentModel | undefined, folderKey: string, tenantId: string, deps: ImportDeps): Promise<void> {
  if (!existing) throw new Error('external-doc: document vanished after a create conflict');
  const plan = planUpload(existing.okey, existing, folderKey, tenantId);
  if (plan.op === 'refused') throw new Error('external-doc: same content is stored for another tenant');
  if (plan.op !== 'none') await deps.addFolder(existing.okey, folderKey);
}

function snapshotDocument(ref: ExternalDocModel, meta: FileMeta, mimeType: string, sha: string, fullPath: string, size: number, today: string): DocumentModel {
  const doc = new DocumentModel(ref.tenants[0]);
  doc.okey = sha;
  doc.hash = sha;
  doc.tenants = [...ref.tenants];
  doc.folderKeys = [ref.folderKey];
  doc.source = 'external';
  doc.url = meta.webViewLink;
  doc.version = meta.version;
  doc.priorVersionKey = ref.latestDocumentKey ?? '';
  doc.title = meta.name;
  doc.description = meta.name;
  doc.altText = meta.name;
  doc.mimeType = mimeType;
  doc.size = size;
  doc.authorKey = ref.ownerPersonKey;
  doc.fullPath = fullPath;
  doc.dateOfDocCreation = today;
  doc.dateOfDocLastUpdate = today;
  return doc;
}

/** Imports the newest version of one linked file. Throws (after recording the error) when it cannot. */
export async function importSnapshot(refKey: string, deps: ImportDeps): Promise<ImportResult> {
  const ref = await deps.readRef(refKey);
  if (!ref) throw new Error(`external-doc: ref ${refKey} not found`);
  if (ref.upstreamGone) throw new UpstreamGoneError();
  const conn = await deps.readConnection(ref.connectionKey);
  if (conn?.status !== 'active') throw new Error(`external-doc: connection of ref ${refKey} is not active`);
  const token = await accessTokenFor(conn, deps);
  return importWithToken(ref, token, deps);
}

// ---------------------------------------------------------------------------------------------
// Real adapter: Firestore, the default Storage bucket, the Drive client, the function secrets.

const ALREADY_EXISTS = 6;

async function readModel<T>(collection: string, key: string): Promise<T | undefined> {
  const snap = await getFirestore().collection(collection).doc(key).get();
  return snap.exists ? ({ ...snap.data(), okey: snap.id } as T) : undefined;
}

/** Firestore admin rejects class instances and undefined values: a plain object without okey. */
function toStored(doc: DocumentModel): Record<string, unknown> {
  const { okey, ...rest } = doc;
  void okey;
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
}

export const realImportDeps: ImportDeps = {
  now: () => Date.now(),
  secrets: () => ({
    clientId: gdriveClientId.value(),
    clientSecret: gdriveClientSecret.value(),
    tokenKey: extdocTokenKey.value(),
    signingKey: extdocSigningKey.value(),
  }),
  drive: {
    refreshAccess: (refreshToken, clientId, clientSecret) => gdrive.refreshAccess(refreshToken, clientId, clientSecret),
    getFileMeta: (token, fileId) => gdrive.getFileMeta(token, fileId),
    fetchBytes: (token, fileId, plan) => gdrive.fetchBytes(token, fileId, plan),
    watchFile: (token, fileId, channelId, address, channelTok, expirationMs) => gdrive.watchFile(token, fileId, channelId, address, channelTok, expirationMs),
    stopChannel: (token, channelId, resourceId) => gdrive.stopChannel(token, channelId, resourceId),
  },
  readRef: (key) => readModel<ExternalDocModel>(ExternalDocCollection, key),
  updateRef: async (key, patch) => { await getFirestore().collection(ExternalDocCollection).doc(key).update(patch); },
  readConnection: (key) => readModel<ProviderConnectionModel>(ProviderConnectionCollection, key),
  updateConnection: async (key, patch) => { await getFirestore().collection(ProviderConnectionCollection).doc(key).update(patch); },
  readSealedToken: async (key) => {
    const snap = await getFirestore().collection(ProviderTokenCollection).doc(key).get();
    return (snap.data() as ProviderTokenDoc | undefined)?.sealed;
  },
  readUser: async (uid) => {
    const d = (await getFirestore().collection(UserCollection).doc(uid).get()).data();
    if (!d) return undefined;
    const tenants = Array.isArray(d['tenants']) ? (d['tenants'] as unknown[]).filter((t): t is string => typeof t === 'string') : [];
    return { tenants, personKey: typeof d['personKey'] === 'string' ? d['personKey'] : '' };
  },
  readFolder: (key) => readModel<FolderModel>(FolderCollection, key),
  readDocument: (key) => readModel<DocumentModel>(DocumentCollection, key),
  addFolder: async (key, folderKey) => {
    await getFirestore().collection(DocumentCollection).doc(key).update({ folderKeys: FieldValue.arrayUnion(folderKey), isArchived: false });
  },
  upload: async (path, bytes, contentType) => {
    await getStorage().bucket().file(path).save(Buffer.from(bytes), { contentType, resumable: false });
  },
  createDocument: async (doc) => {
    try {
      await getFirestore().collection(DocumentCollection).doc(doc.okey).create(toStored(doc));
      return true;
    } catch (err) {
      if ((err as { code?: number }).code === ALREADY_EXISTS) return false;
      throw err;
    }
  },
};
