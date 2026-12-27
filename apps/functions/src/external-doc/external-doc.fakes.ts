// Test fakes shared by import-snapshot.spec.ts and external-doc-sync.spec.ts: in-memory Firestore/Storage, scripted Drive.
import { createHash, randomBytes } from 'node:crypto';
import { vi } from 'vitest';
import { DocumentModel, ExternalDocModel, FolderModel, ProviderConnectionModel } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import type { FileMeta } from './gdrive-client';
import { sealToken } from './token-crypto';
import type { SyncDeps } from './external-doc-sync';

export const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);
const TOKEN_KEY = randomBytes(32).toString('base64');
export const SIGNING_KEY = randomBytes(32).toString('base64');

export function makeRef(okey: string, patch: Partial<ExternalDocModel> = {}): ExternalDocModel {
  const ref = new ExternalDocModel('scs');
  Object.assign(ref, {
    okey,
    connectionKey: 'conn1',
    ownerPersonKey: 'person1',
    fileId: `file-${okey}`,
    title: 'Protokoll',
    mimeType: 'application/vnd.google-apps.document',
    folderKey: 'folder1',
    upstreamVersion: '7',
    importedVersion: '5',
    latestDocumentKey: 'olddoc',
    pendingChangeAt: zurichStoreDateTime(new Date(NOW - 20 * 60_000)),
    watchChannelId: 'old-channel',
    watchResourceId: 'old-resource',
    watchExpiresAt: NOW + 20 * 3_600_000,
    ...patch,
  });
  return ref;
}

export function makeConnection(okey = 'conn1', patch: Partial<ProviderConnectionModel> = {}): ProviderConnectionModel {
  const conn = new ProviderConnectionModel('scs');
  Object.assign(conn, { okey, ownerPersonKey: 'person1', ownerUid: 'uid1', status: 'active', accountEmail: 'anna@example.com', ...patch });
  return conn;
}

export function meta(patch: Partial<FileMeta> = {}): FileMeta {
  return {
    name: 'Protokoll GV',
    mimeType: 'application/vnd.google-apps.document',
    version: '7',
    webViewLink: 'https://docs.google.com/document/d/x/edit',
    trashed: false,
    ...patch,
  };
}

export function makeFolder(patch: Partial<FolderModel> = {}): FolderModel {
  const f = new FolderModel('scs');
  Object.assign(f, { okey: 'folder1', membersMayUpload: true, ownerKey: 'someoneElse', ...patch });
  return f;
}

export const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** In-memory Firestore/Storage + scripted Drive. `calls` records every Drive call in order. */
export function fakeDeps(opts: { refs?: ExternalDocModel[]; connections?: ProviderConnectionModel[]; docs?: DocumentModel[]; bytes?: Uint8Array; meta?: FileMeta; folders?: FolderModel[]; users?: Record<string, { tenants: string[]; personKey: string }> } = {}) {
  const refs = new Map((opts.refs ?? [makeRef('ref1')]).map((r) => [r.okey, r]));
  const connections = new Map((opts.connections ?? [makeConnection()]).map((c) => [c.okey, c]));
  const docs = new Map((opts.docs ?? []).map((d) => [d.okey, d]));
  const tokens = new Map([...connections.keys()].map((k) => [k, sealToken(`refresh-${k}`, TOKEN_KEY, k)]));
  const folders = new Map((opts.folders ?? [makeFolder()]).map((f) => [f.okey, f]));
  const users = new Map(Object.entries(opts.users ?? { uid1: { tenants: ['scs'], personKey: 'person1' } }));
  const uploads: { path: string; size: number; contentType: string }[] = [];
  const calls: string[] = [];
  const bytes = opts.bytes ?? new Uint8Array([1, 2, 3]);
  const drive = {
    refreshAccess: vi.fn(async (refresh: string) => { calls.push(`refresh:${refresh}`); return `access-${refresh}`; }),
    getFileMeta: vi.fn(async (_t: string, fileId: string) => { calls.push(`meta:${fileId}`); return opts.meta ?? meta(); }),
    fetchBytes: vi.fn(async (_t: string, fileId: string) => { calls.push(`fetch:${fileId}`); return bytes; }),
    watchFile: vi.fn(async (_t: string, fileId: string, channelId: string, _a: string, _tok: string, expirationMs: number) => {
      calls.push(`watch:${fileId}:${channelId}`);
      return { resourceId: `res-${channelId}`, expiration: expirationMs };
    }),
    stopChannel: vi.fn(async (_t: string, channelId: string) => { calls.push(`stop:${channelId}`); }),
  };
  const deps: SyncDeps = {
    now: () => NOW,
    secrets: () => ({ clientId: 'cid', clientSecret: 'csecret', tokenKey: TOKEN_KEY, signingKey: SIGNING_KEY }),
    drive,
    readRef: async (k) => refs.get(k),
    updateRef: async (k, patch) => { const r = refs.get(k); if (r) refs.set(k, Object.assign(r, patch)); },
    readConnection: async (k) => connections.get(k),
    updateConnection: async (k, patch) => { const c = connections.get(k); if (c) connections.set(k, Object.assign(c, patch)); },
    readSealedToken: async (k) => tokens.get(k),
    readUser: async (uid) => users.get(uid),
    readFolder: async (k) => folders.get(k),
    readDocument: async (k) => docs.get(k),
    addFolder: async (k, folderKey) => {
      const d = docs.get(k);
      if (d) Object.assign(d, { folderKeys: [...new Set([...d.folderKeys, folderKey])], isArchived: false });
    },
    upload: async (path, data, contentType) => { uploads.push({ path, size: data.length, contentType }); },
    createDocument: async (doc) => {
      if (docs.has(doc.okey)) return false;
      docs.set(doc.okey, doc);
      return true;
    },
    listActiveRefs: async () => [...refs.values()].filter((r) => !r.isArchived && !r.upstreamGone),
    newChannelId: (() => { let n = 0; return () => `channel-${++n}`; })(),
    webhookAddress: () => 'https://europe-west6-demo.cloudfunctions.net/webhooks/gdrive',
    deleteExpiredGrants: vi.fn(async () => 0),
  };
  return { deps, refs, connections, docs, uploads, calls, drive, bytes, folders, users };
}

