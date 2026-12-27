import { describe, expect, it, vi } from 'vitest';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { randomBytes } from 'node:crypto';
import { FolderModel, type ExternalDocModel, type ProviderConnectionModel } from '@okr/shared-models';
import {
  allowedReturnOrigins, connectFinish, connectStart, DEV_ORIGIN, disconnect, externalDocKeyOf, EXTDOC_CALL_ERROR, importNow, link, makeExternalDocOps,
  pickerToken, resolveCaller, setAutoImport, unlink, type CallableDeps, type Caller,
} from './external-doc-callable';
import { mayLinkInto } from './external-doc.decide';
import { pendingGrantId, type PendingGrantDoc } from './pending-grant';
import { openToken, sealToken } from './token-crypto';
import { EXTDOC_ERROR } from './import-snapshot';
import { TokenRevokedError, UpstreamGoneError } from './gdrive-client';
import { verifyState } from './signing';
import { fakeDeps, makeConnection, makeRef, meta, NOW, SIGNING_KEY } from './external-doc.fakes';

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const caller: Caller = { uid: 'uid1', tenantId: 'scs', personKey: 'person1' };
const FILE = 'driveFile_123-abc';

function folder(patch: Partial<FolderModel> = {}): FolderModel {
  const f = new FolderModel('scs');
  Object.assign(f, { okey: 'folder1', membersMayUpload: true, ownerKey: 'someoneElse', ...patch });
  return f;
}

function setup(opts: Parameters<typeof fakeDeps>[0] & { folders?: FolderModel[]; appDomain?: string; emulator?: boolean; sharedGrant?: boolean } = {}) {
  const base = fakeDeps({
    connections: [makeConnection('conn1', { ownerUid: 'uid1' })],
    refs: [],
    ...opts,
  });
  const folders = new Map((opts.folders ?? [folder()]).map((f) => [f.okey, f]));
  const deletedTokens: string[] = [];
  const revoked: string[] = [];
  const grantChecks: string[] = [];
  const pending = new Map<string, PendingGrantDoc>();
  const savedConnections: { conn: ProviderConnectionModel; sealed: string }[] = [];
  const deps: CallableDeps = {
    ...base.deps,
    readUser: async (uid) => (uid === 'uid1' ? { tenants: ['scs'], personKey: 'person1' } : undefined),
    readFolder: async (k) => folders.get(k),
    readAppDomain: async () => opts.appDomain ?? 'seeclub.org',
    isEmulator: () => opts.emulator ?? false,
    redirectUri: () => 'https://europe-west6-demo.cloudfunctions.net/externalDocOauth',
    newNonce: () => 'nonce-1',
    reserveRef: async (ref: ExternalDocModel) => {
      const existing = base.refs.get(ref.okey);
      if (existing && !existing.isArchived) return 'duplicate';
      base.refs.set(ref.okey, ref);
      return 'created';
    },
    listRefsOfConnection: async (k) => [...base.refs.values()].filter((r) => r.connectionKey === k && !r.isArchived),
    otherGrantInUse: async (email, ownPath) => { grantChecks.push(`${email} ${ownPath}`); return opts.sharedGrant ?? false; },
    deleteSealedToken: async (k) => { deletedTokens.push(k); },
    revokeToken: async (t) => { revoked.push(t); },
    takePendingGrant: async (id) => {
      const g = pending.get(id);
      pending.delete(id);
      return g;
    },
    saveConnection: async (conn, sealed) => {
      savedConnections.push({ conn, sealed });
      base.connections.set(conn.okey, conn);
    },
  };
  return { ...base, deps, deletedTokens, revoked, grantChecks, pending, savedConnections };
}

async function rejection(p: Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await p;
  } catch (e) {
    return e as { code: string; message: string };
  }
  throw new Error('expected a rejection');
}

describe('allowedReturnOrigins', () => {
  it('is the public app origin and the hosting default; localhost only in the emulator', () => {
    expect(allowedReturnOrigins('seeclub.org', 'scs', false)).toEqual(['https://app.seeclub.org', 'https://scs-app-54aef.web.app']);
    expect(allowedReturnOrigins('app.seeclub.org', 'scs', true)).toContain(DEV_ORIGIN);
    expect(allowedReturnOrigins('', 'scs', false)).toEqual(['https://scs-app-54aef.web.app']);
  });
});

describe('mayLinkInto (mirror of the rules mayUploadInto)', () => {
  it('admits a members-upload folder and the caller’s own folder of the tenant', () => {
    expect(mayLinkInto(folder(), caller)).toBe(true);
    expect(mayLinkInto(folder({ membersMayUpload: false, ownerKey: 'person1' }), caller)).toBe(true);
    expect(mayLinkInto(folder({ tenants: ['system'] }), caller)).toBe(true);
  });
  it('refuses a missing, foreign-tenant, closed, learning-room or archived folder', () => {
    expect(mayLinkInto(undefined, caller)).toBe(false);
    expect(mayLinkInto(folder({ tenants: ['other'] }), caller)).toBe(false);
    expect(mayLinkInto(folder({ membersMayUpload: false }), caller)).toBe(false);
    expect(mayLinkInto(folder({ learningRoom: true }), caller)).toBe(false);
    expect(mayLinkInto(folder({ isArchived: true }), caller)).toBe(false);
  });
});

describe('resolveCaller', () => {
  const req = (auth: unknown) => ({ data: {}, auth, app: {} }) as unknown as CallableRequest;
  const deps = setup().deps;

  it('takes tenant and personKey from users/{uid}', async () => {
    expect(await resolveCaller(req({ uid: 'uid1', token: {} }), deps)).toEqual(caller);
  });
  it('refuses an anonymous call, an impersonation session and a user without a doc', async () => {
    expect((await rejection(resolveCaller(req(undefined), deps))).code).toBe('unauthenticated');
    expect((await rejection(resolveCaller(req({ uid: 'uid1', token: { impersonatedBy: 'admin' } }), deps))).code).toBe('permission-denied');
    expect((await rejection(resolveCaller(req({ uid: 'nobody', token: {} }), deps))).code).toBe('permission-denied');
  });
  it('the router refuses a call without App Check before anything else', async () => {
    const ops = makeExternalDocOps(deps);
    const r = { data: { returnOrigin: 'https://app.seeclub.org' }, auth: { uid: 'uid1', token: {} } } as unknown as CallableRequest;
    expect((await rejection(ops['connectStart'](r))).code).toBe('failed-precondition');
    expect(await ops['connectStart']({ ...r, app: {} } as CallableRequest)).toHaveProperty('url');
  });
});

describe('connectStart', () => {
  it('returns Google’s consent URL with a signed state bound to caller and origin, valid 10 minutes', async () => {
    const { deps } = setup();
    const { url } = await connectStart(caller, { returnOrigin: 'https://app.seeclub.org' }, deps);
    const u = new URL(url);
    expect(u.origin).toBe('https://accounts.google.com');
    expect(u.searchParams.get('redirect_uri')).toBe('https://europe-west6-demo.cloudfunctions.net/externalDocOauth');
    const state = verifyState(u.searchParams.get('state') ?? '', SIGNING_KEY, NOW);
    expect(state).toEqual({ uid: 'uid1', tenantId: 'scs', returnOrigin: 'https://app.seeclub.org', exp: NOW + 10 * 60_000, nonce: 'nonce-1' });
    expect(verifyState(u.searchParams.get('state') ?? '', SIGNING_KEY, NOW + 10 * 60_000 + 1)).toBeUndefined();
  });
  it.each(['https://evil.example', 'https://app.seeclub.org/', 'https://app.seeclub.org.evil.example', DEV_ORIGIN, 42])('refuses return origin %j', async (origin) => {
    const { deps } = setup();
    expect(await rejection(connectStart(caller, { returnOrigin: origin }, deps))).toMatchObject({ code: 'invalid-argument', message: EXTDOC_CALL_ERROR.notAllowed });
  });
  it('allows the dev server in the emulator', async () => {
    const { deps } = setup({ emulator: true });
    expect((await connectStart(caller, { returnOrigin: DEV_ORIGIN }, deps)).url).toContain('accounts.google.com');
  });
});

describe('connectFinish', () => {
  const CODE = randomBytes(32).toString('base64url');
  function withGrant(patch: Partial<PendingGrantDoc> = {}) {
    const s = setup();
    const tokenKey = s.deps.secrets().tokenKey;
    s.pending.set(pendingGrantId(CODE), {
      sealed: sealToken('refresh-new', tokenKey, 'connNew'), connectionKey: 'connNew', uid: 'uid1', tenantId: 'scs',
      email: 'anna@example.com', scopes: ['https://www.googleapis.com/auth/drive.file'], expiresAt: NOW + 60_000, ...patch,
    });
    return s;
  }

  it('activates the grant for the user who started the flow, once', async () => {
    const s = withGrant();
    expect(await connectFinish(caller, { grant: CODE }, s.deps)).toEqual({ connectionKey: 'connNew' });
    const [{ conn, sealed }] = s.savedConnections;
    expect(conn).toMatchObject({ okey: 'connNew', ownerUid: 'uid1', ownerPersonKey: 'person1', tenants: ['scs'], status: 'active', accountEmail: 'anna@example.com' });
    expect(openToken(sealed, s.deps.secrets().tokenKey, 'connNew')).toBe('refresh-new');
    expect(s.pending.size).toBe(0);
    expect(await rejection(connectFinish(caller, { grant: CODE }, s.deps))).toMatchObject({ code: 'permission-denied', message: EXTDOC_CALL_ERROR.grantInvalid });
    expect(s.savedConnections).toHaveLength(1);
  });

  it('refuses another user’s grant, revokes it at Google and drops it', async () => {
    const s = withGrant({ uid: 'attacker' });
    expect(await rejection(connectFinish(caller, { grant: CODE }, s.deps))).toMatchObject({ code: 'permission-denied', message: EXTDOC_CALL_ERROR.grantInvalid });
    expect(s.revoked).toEqual(['refresh-new']);
    expect(s.pending.size).toBe(0);
    expect(s.savedConnections).toEqual([]);
  });

  it('does not revoke a foreign grant of an account that is in use', async () => {
    const s = withGrant({ uid: 'attacker' });
    s.deps.otherGrantInUse = async () => true;
    expect((await rejection(connectFinish(caller, { grant: CODE }, s.deps))).code).toBe('permission-denied');
    expect(s.revoked).toEqual([]);
    expect(s.pending.size).toBe(0);
  });

  it('refuses a grant of another tenant', async () => {
    const s = withGrant({ tenantId: 'other' });
    expect((await rejection(connectFinish(caller, { grant: CODE }, s.deps))).code).toBe('permission-denied');
    expect(s.savedConnections).toEqual([]);
  });

  it('refuses an expired grant and drops it', async () => {
    const s = withGrant({ expiresAt: NOW - 1 });
    expect(await rejection(connectFinish(caller, { grant: CODE }, s.deps))).toMatchObject({ code: 'permission-denied', message: EXTDOC_CALL_ERROR.grantInvalid });
    expect(s.pending.size).toBe(0);
    expect(s.savedConnections).toEqual([]);
  });

  it('refuses a malformed or unknown code', async () => {
    const s = withGrant();
    expect((await rejection(connectFinish(caller, { grant: 'short' }, s.deps))).code).toBe('invalid-argument');
    expect((await rejection(connectFinish(caller, { grant: randomBytes(32).toString('base64url') }, s.deps))).code).toBe('permission-denied');
    expect(s.pending.size).toBe(1);
  });
});

describe('pickerToken', () => {
  it('gives the owner a fresh access token', async () => {
    const { deps } = setup();
    expect(await pickerToken(caller, { connectionKey: 'conn1' }, deps)).toEqual({ accessToken: 'access-refresh-conn1', expiresInSec: 3000 });
  });
  it('refuses another user’s connection and a revoked one', async () => {
    const other = setup({ connections: [makeConnection('conn1', { ownerUid: 'uid2' })] });
    expect((await rejection(pickerToken(caller, { connectionKey: 'conn1' }, other.deps))).code).toBe('permission-denied');
    const expired = setup({ connections: [makeConnection('conn1', { ownerUid: 'uid1', status: 'expired' })] });
    expect(await rejection(pickerToken(caller, { connectionKey: 'conn1' }, expired.deps))).toMatchObject({ code: 'failed-precondition', message: EXTDOC_ERROR.reconnect });
    expect((await rejection(pickerToken(caller, { connectionKey: 'a/b' }, expired.deps))).code).toBe('invalid-argument');
  });
  it('maps invalid_grant to «reconnect» and marks the connection expired', async () => {
    const s = setup();
    s.drive.refreshAccess.mockRejectedValueOnce(new TokenRevokedError());
    expect(await rejection(pickerToken(caller, { connectionKey: 'conn1' }, s.deps))).toMatchObject({ code: 'failed-precondition', message: EXTDOC_ERROR.reconnect });
    expect(s.connections.get('conn1')?.status).toBe('expired');
  });
});

describe('link', () => {
  const input = { connectionKey: 'conn1', fileId: FILE, folderKey: 'folder1' };

  it('stores the ref, starts the watch and imports the first snapshot', async () => {
    const s = setup();
    const { externalDocKey } = await link(caller, input, s.deps);
    expect(externalDocKey).toBe(externalDocKeyOf('conn1', FILE));
    expect(externalDocKey).not.toContain(FILE);
    const ref = s.refs.get(externalDocKey);
    expect(ref).toMatchObject({
      connectionKey: 'conn1', ownerPersonKey: 'person1', fileId: FILE, folderKey: 'folder1', tenants: ['scs'],
      watchChannelId: 'channel-1', watchResourceId: 'res-channel-1', watchExpiresAt: NOW + 86_000_000,
      importedVersion: '7', lastError: '',
    });
    expect(s.calls).toEqual(['refresh:refresh-conn1', `meta:${FILE}`, `watch:${FILE}:channel-1`, `meta:${FILE}`, `fetch:${FILE}`]);
    expect(s.uploads).toHaveLength(1);
  });

  it('refuses a folder the caller may not upload into, before touching Drive', async () => {
    const s = setup({ folders: [folder({ membersMayUpload: false })] });
    expect(await rejection(link(caller, input, s.deps))).toMatchObject({ code: 'permission-denied', message: EXTDOC_CALL_ERROR.notAllowed });
    const lr = setup({ folders: [folder({ learningRoom: true })] });
    expect((await rejection(link(caller, input, lr.deps))).code).toBe('permission-denied');
    expect(s.calls).toEqual([]);
    expect(s.refs.size).toBe(0);
  });

  it('refuses another person’s connection', async () => {
    const s = setup({ connections: [makeConnection('conn1', { ownerUid: 'uid2' })] });
    expect((await rejection(link(caller, input, s.deps))).code).toBe('permission-denied');
  });

  it('refuses a duplicate (connection, file) but allows relinking after unlink', async () => {
    const s = setup();
    const { externalDocKey } = await link(caller, input, s.deps);
    expect(await rejection(link(caller, input, s.deps))).toMatchObject({ code: 'already-exists', message: EXTDOC_CALL_ERROR.duplicate });
    await unlink(caller, { externalDocKey }, s.deps);
    expect((await link(caller, input, s.deps)).externalDocKey).toBe(externalDocKey);
    expect(s.refs.get(externalDocKey)?.isArchived).toBe(false);
  });

  it('refuses an unsupported or trashed file without storing a ref', async () => {
    const form = setup({ meta: meta({ mimeType: 'application/vnd.google-apps.form' }) });
    expect(await rejection(link(caller, input, form.deps))).toMatchObject({ code: 'failed-precondition', message: EXTDOC_ERROR.unsupported });
    const trashed = setup({ meta: meta({ trashed: true }) });
    expect(await rejection(link(caller, input, trashed.deps))).toMatchObject({ code: 'not-found', message: EXTDOC_CALL_ERROR.gone });
    expect(form.refs.size + trashed.refs.size).toBe(0);
  });

  it('refuses a malformed file id', async () => {
    const s = setup();
    expect((await rejection(link(caller, { ...input, fileId: '../x' }, s.deps))).code).toBe('invalid-argument');
  });

  it('keeps the link when the first import fails, the error is on the ref', async () => {
    const s = setup();
    s.drive.fetchBytes.mockRejectedValueOnce(new Error('drive fetch failed: 500'));
    const { externalDocKey } = await link(caller, input, s.deps);
    expect(s.refs.get(externalDocKey)?.lastError).toBe(EXTDOC_ERROR.failed);
  });

  it('keeps the link without a channel when the watch fails (the job opens one)', async () => {
    const s = setup();
    s.drive.watchFile.mockRejectedValueOnce(new Error('drive watch failed: 500'));
    const { externalDocKey } = await link(caller, input, s.deps);
    expect(s.refs.get(externalDocKey)).toMatchObject({ watchChannelId: '', watchExpiresAt: 0, importedVersion: '7' });
  });
});

describe('importNow / setAutoImport', () => {
  it('imports the owner’s link', async () => {
    const s = setup({ refs: [makeRef('ref1')] });
    expect(await importNow(caller, { externalDocKey: 'ref1' }, s.deps)).toEqual({ result: 'imported' });
  });
  it('refuses another person’s link and a gone file', async () => {
    const s = setup({ refs: [makeRef('ref1', { ownerPersonKey: 'person2' }), makeRef('ref2', { upstreamGone: true })] });
    expect((await rejection(importNow(caller, { externalDocKey: 'ref1' }, s.deps))).code).toBe('permission-denied');
    expect(await rejection(importNow(caller, { externalDocKey: 'ref2' }, s.deps))).toMatchObject({ code: 'not-found', message: EXTDOC_CALL_ERROR.gone });
  });
  it('maps an import failure to a typed error, never the raw one', async () => {
    const s = setup({ refs: [makeRef('ref1')] });
    s.drive.getFileMeta.mockRejectedValueOnce(new UpstreamGoneError());
    expect(await rejection(importNow(caller, { externalDocKey: 'ref1' }, s.deps))).toMatchObject({ code: 'not-found', message: EXTDOC_CALL_ERROR.gone });
    const t = setup({ refs: [makeRef('ref1')] });
    t.drive.fetchBytes.mockRejectedValueOnce(new Error('drive fetch failed: 500 secret-ish'));
    expect(await rejection(importNow(caller, { externalDocKey: 'ref1' }, t.deps))).toMatchObject({ code: 'internal', message: EXTDOC_ERROR.failed });
  });
  it('refuses (permission-denied) and flags the link when the owner lost the folder rights', async () => {
    const s = setup({ refs: [makeRef('ref1')], folders: [folder({ membersMayUpload: false })] });
    expect(await rejection(importNow(caller, { externalDocKey: 'ref1' }, s.deps))).toMatchObject({ code: 'permission-denied', message: EXTDOC_CALL_ERROR.notAllowed });
    expect(s.uploads).toEqual([]);
    expect(s.refs.get('ref1')).toMatchObject({ lastError: EXTDOC_ERROR.notAllowed, autoImport: false, pendingChangeAt: '' });
  });
  it('setAutoImport needs a boolean', async () => {
    const s = setup({ refs: [makeRef('ref1')] });
    expect(await setAutoImport(caller, { externalDocKey: 'ref1', autoImport: false }, s.deps)).toEqual({ autoImport: false });
    expect(s.refs.get('ref1')?.autoImport).toBe(false);
    expect((await rejection(setAutoImport(caller, { externalDocKey: 'ref1', autoImport: 'no' }, s.deps))).code).toBe('invalid-argument');
  });
});

describe('unlink', () => {
  it('stops the channel and archives the ref; snapshots stay', async () => {
    const s = setup({ refs: [makeRef('ref1')] });
    expect(await unlink(caller, { externalDocKey: 'ref1' }, s.deps)).toEqual({ ok: true });
    expect(s.calls).toContain('stop:old-channel');
    expect(s.refs.get('ref1')).toMatchObject({ isArchived: true, watchChannelId: '', watchResourceId: '', watchExpiresAt: 0, latestDocumentKey: 'olddoc' });
  });
  it('still archives when the channel cannot be stopped', async () => {
    const s = setup({ refs: [makeRef('ref1')] });
    s.drive.stopChannel.mockRejectedValueOnce(new Error('drive channel stop failed: 500'));
    await unlink(caller, { externalDocKey: 'ref1' }, s.deps);
    expect(s.refs.get('ref1')?.isArchived).toBe(true);
  });
});

describe('disconnect', () => {
  it('stops all channels, revokes the grant, deletes the token and marks the connection revoked', async () => {
    const s = setup({ refs: [makeRef('ref1'), makeRef('ref2', { watchChannelId: 'ch2', watchResourceId: 'r2' }), makeRef('ref3', { connectionKey: 'connX', watchChannelId: 'ch3' })] });
    expect(await disconnect(caller, { connectionKey: 'conn1' }, s.deps)).toEqual({ ok: true });
    expect(s.calls.filter((c) => c.startsWith('stop:'))).toEqual(['stop:old-channel', 'stop:ch2']);
    expect(s.revoked).toEqual(['refresh-conn1']);
    expect(s.deletedTokens).toEqual(['conn1']);
    expect(s.connections.get('conn1')?.status).toBe('revoked');
    expect(s.refs.get('ref1')?.watchChannelId).toBe('');
    expect(s.refs.get('ref3')?.watchChannelId).toBe('ch3');
  });
  it('still revokes and deletes when the token no longer refreshes', async () => {
    const s = setup({ refs: [makeRef('ref1')] });
    s.drive.refreshAccess.mockRejectedValueOnce(new TokenRevokedError());
    await disconnect(caller, { connectionKey: 'conn1' }, s.deps);
    expect(s.deletedTokens).toEqual(['conn1']);
    expect(s.connections.get('conn1')?.status).toBe('revoked');
  });
  it('does not revoke a grant another connection or calendar sync uses', async () => {
    const s = setup({ sharedGrant: true, connections: [makeConnection('conn1', { ownerUid: 'uid1', accountEmail: 'anna@example.com' })] });
    await disconnect(caller, { connectionKey: 'conn1' }, s.deps);
    expect(s.grantChecks).toEqual(['anna@example.com provider-connections/conn1']);
    expect(s.revoked).toEqual([]);
    expect(s.deletedTokens).toEqual(['conn1']);
    expect(s.connections.get('conn1')?.status).toBe('revoked');
  });
  it('refuses another user’s connection', async () => {
    const s = setup({ connections: [makeConnection('conn1', { ownerUid: 'uid2' })] });
    expect((await rejection(disconnect(caller, { connectionKey: 'conn1' }, s.deps))).code).toBe('permission-denied');
    expect(s.deletedTokens).toEqual([]);
  });
});
