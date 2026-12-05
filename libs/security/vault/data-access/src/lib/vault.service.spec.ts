import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});
const { getDocsFromServer } = vi.hoisted(() => ({ getDocsFromServer: vi.fn() }));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, path: string) => path,
  deleteField: () => '<deleteField>',
  arrayUnion: (...v: unknown[]) => ({ arrayUnion: v }),
  collection: (_db: unknown, path: string) => path,
  limit: (n: number) => ({ limit: n }),
  query: (path: string, ...c: unknown[]) => ({ path, c }),
  where: (f: string, op: string, v: unknown) => ({ where: [f, op, v] }),
  getDocsFromServer: (q: unknown) => getDocsFromServer(q),
}));
const { callable } = vi.hoisted(() => ({ callable: vi.fn() }));
vi.mock('firebase/functions', () => ({ getFunctions: vi.fn(), httpsCallable: () => callable }));
vi.mock('@okr/shared-config', () => ({ activeFirebaseApp: vi.fn() }));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));

import { inject } from '@angular/core';
import { VaultBackupKeyModel, VaultModel, VaultShareModel } from '@okr/shared-models';
import {
  nextUpdatedAt, VAULT_REENCRYPT_MAX_BYTES, VAULT_REENCRYPT_MAX_ITEMS, VaultEpochConflictError, VaultMembersTimeoutError, VaultService, VAULT_MEMBERS_WAIT_MS,
} from './vault.service';

type Write = { op: 'set' | 'update' | 'delete'; path: string; data?: Record<string, unknown> };

function makeService(opts: { vaultDocs?: (Record<string, unknown> | null)[]; txVault?: Record<string, unknown>; txDocs?: Record<string, Record<string, unknown>> } = {}) {
  const commits: Write[][] = [];
  const txWrites: Write[] = [];
  const reads = [...(opts.vaultDocs ?? [])];
  const fs = {
    firestore: {},
    commitBatch: vi.fn(async (_ctx: string, build: (b: unknown) => void) => {
      const writes: Write[] = [];
      build({
        set: (path: string, data: Record<string, unknown>) => writes.push({ op: 'set', path, data }),
        update: (path: string, data: Record<string, unknown>) => writes.push({ op: 'update', path, data }),
        delete: (path: string) => writes.push({ op: 'delete', path }),
      });
      commits.push(writes);
    }),
    runTransactionWithRetry: vi.fn(async (_ctx: string, fn: (tx: unknown) => Promise<void>) => {
      await fn({
        get: async (path: string) => ({ data: () => (opts.txDocs && path in opts.txDocs ? opts.txDocs[path] : opts.txVault) }),
        set: (path: string, data: Record<string, unknown>) => txWrites.push({ op: 'set', path, data }),
        update: (path: string, data: Record<string, unknown>) => txWrites.push({ op: 'update', path, data }),
      });
    }),
    readObjectStrict: vi.fn(async () => (reads.length > 1 ? reads.shift() : reads[0]) ?? null),
  };
  (inject as ReturnType<typeof vi.fn>).mockReturnValue(fs);
  return { service: new VaultService(), fs, commits, txWrites };
}

const share = (epoch = 1): VaultShareModel => Object.assign(new VaultShareModel('scs'), { keyEpoch: epoch, grantedBy: 'p1', signature: 'sig' });

describe('VaultService.createVault', () => {
  it('a failed share write rejects, and the vault doc never claims a recovery share it does not have', async () => {
    const { service, commits, fs } = makeService();
    fs.commitBatch.mockImplementationOnce(async (_ctx: string, build: (b: unknown) => void) => {
      const writes: Write[] = [];
      build({ set: (path: string, data: Record<string, unknown>) => writes.push({ op: 'set', path, data }) });
      commits.push(writes);
    }).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    const v = Object.assign(new VaultModel('scs'), { okey: 'v9', ownerKind: 'person', ownerKey: 'p1', createdBy: 'p1' });
    await expect(service.createVault(v, { p1: share(), _recovery: share() })).rejects.toThrow('denied');
    expect(commits).toHaveLength(1);
    expect(commits[0][0].data?.['hasRecoveryShare']).toBe(false);
  });

  it('completeVault: re-writes the shares of an existing personal vault and then sets hasRecoveryShare', async () => {
    const { service, commits } = makeService();
    const v = Object.assign(new VaultModel('scs'), { okey: 'v8', ownerKind: 'person', ownerKey: 'p1', createdBy: 'p1' });
    await service.completeVault(v, { p1: share(), _recovery: share() }, false);
    expect(commits.map((c) => c[0].path)).toEqual(['vaults/v8/shares/_recovery', 'vaults/v8/shares/p1', 'vaults/v8']);
    // already true: no extra update
    await service.completeVault(v, { p1: share(), _recovery: share() }, true);
    expect(commits).toHaveLength(5);
  });

  it('I2: office vault created by an admin who is no holder — recovery share, holder shares, and the flag last', async () => {
    const { service, commits } = makeService({ vaultDocs: [{ memberPersonKeys: ['p1'] }] });
    const v = Object.assign(new VaultModel('scs'), { okey: 'v7', ownerKind: 'responsibility', ownerKey: 'r1', createdBy: 'admin' });
    await service.createVault(v, { _recovery: share(), p1: share() });
    expect(commits.map((c) => c[0].path)).toEqual(['vaults/v7', 'vaults/v7/shares/_recovery', 'vaults/v7/shares/p1', 'vaults/v7']);
    expect(commits[0][0].data?.['hasRecoveryShare']).toBe(false);
    expect(commits[3][0]).toMatchObject({ op: 'update', data: { hasRecoveryShare: true } });
  });

  it('I2: the recovery share is written before waiting for members (a timeout leaves the vault recoverable, flag unset)', async () => {
    const { service, commits } = makeService({ vaultDocs: [{ memberPersonKeys: [] }] });
    vi.useFakeTimers();
    try {
      const v = Object.assign(new VaultModel('scs'), { okey: 'v6', ownerKind: 'responsibility', ownerKey: 'r1', createdBy: 'admin' });
      const done = service.completeVault(v, { _recovery: share(), p1: share() }, false).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await done).toBeInstanceOf(Error);
    } finally {
      vi.useRealTimers();
    }
    expect(commits.map((c) => c[0].path)).toEqual(['vaults/v6/shares/_recovery']);
  });

  it('a vault without a recovery share never claims one', async () => {
    const { service, commits } = makeService();
    const v = Object.assign(new VaultModel('scs'), { okey: 'v5', ownerKind: 'person', ownerKey: 'p1', createdBy: 'p1' });
    await service.completeVault(v, { p1: share() }, false);
    expect(commits.map((c) => c[0].path)).toEqual(['vaults/v5/shares/p1']);
  });

  it('personal vault: writes the vault doc first (members = [creator]), then each share in its own commit, recovery share first', async () => {
    const { service, commits } = makeService();
    const v = Object.assign(new VaultModel('scs'), { okey: 'v1', ownerKind: 'person', ownerKey: 'p1', createdBy: 'p1', memberPersonKeys: ['x'] });
    expect(await service.createVault(v, { p1: share(), _recovery: share() })).toBe('v1');
    expect(commits.map((c) => c.map((w) => w.path))).toEqual([['vaults/v1'], ['vaults/v1/shares/_recovery'], ['vaults/v1/shares/p1'], ['vaults/v1']]);
    const vaultDoc = commits[0][0].data ?? {};
    expect(vaultDoc['memberPersonKeys']).toEqual(['p1']);
    // hasRecoveryShare is only claimed once the recovery share is written
    expect(vaultDoc['hasRecoveryShare']).toBe(false);
    expect(commits[3][0]).toMatchObject({ op: 'update', data: { hasRecoveryShare: true } });
    expect(vaultDoc['keyEpoch']).toBe(1);
    expect('handoverFrom' in vaultDoc || 'handoverUntil' in vaultDoc).toBe(false);
  });

  it('office vault: created with no members, the holder share waits until the function lists the holder', async () => {
    const { service, commits, fs } = makeService({ vaultDocs: [{ memberPersonKeys: [] }, { memberPersonKeys: ['p1'] }] });
    vi.useFakeTimers();
    try {
      const v = Object.assign(new VaultModel('scs'), { okey: 'v2', ownerKind: 'responsibility', ownerKey: 'r1', createdBy: 'p1' });
      const done = service.createVault(v, { p1: share() });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await done).toBe('v2');
    } finally {
      vi.useRealTimers();
    }
    expect(commits[0][0].data?.['memberPersonKeys']).toEqual([]);
    expect(commits.map((c) => c[0].path)).toEqual(['vaults/v2', 'vaults/v2/shares/p1']);
    expect(fs.readObjectStrict).toHaveBeenCalledTimes(2);
  });

  it('office vault: gives up with VaultMembersTimeoutError and writes no share', async () => {
    const { service, commits } = makeService({ vaultDocs: [{ memberPersonKeys: [] }] });
    vi.useFakeTimers();
    try {
      const v = Object.assign(new VaultModel('scs'), { okey: 'v3', ownerKind: 'responsibility', ownerKey: 'r1', createdBy: 'p1' });
      const done = service.createVault(v, { p1: share() });
      const check = expect(done).rejects.toBeInstanceOf(VaultMembersTimeoutError);
      await vi.advanceTimersByTimeAsync(VAULT_MEMBERS_WAIT_MS + 2_000);
      await check;
    } finally {
      vi.useRealTimers();
    }
    expect(commits.length).toBe(1);
  });
});

describe('VaultService epoch guards', () => {
  const U0 = '20261204100000';
  let svc: ReturnType<typeof makeService>;
  beforeEach(() => {
    svc = makeService({ txVault: { keyEpoch: 3, tenants: ['scs'], updatedAt: U0 }, txDocs: { 'vaults/v1/items/i1': { ciphertext: 'old', keyEpoch: 3 } } });
  });
  afterEach(() => vi.clearAllMocks());

  it('saveItem refuses ciphertext at an epoch the vault has left', async () => {
    await expect(svc.service.saveItem('v1', 'i1', { ciphertext: 'c', iv: 'i', keyEpoch: 2 }, 'p1', false)).rejects.toBeInstanceOf(VaultEpochConflictError);
    expect(svc.txWrites).toEqual([]);
    await svc.service.saveItem('v1', 'i9', { ciphertext: 'c', iv: 'i', keyEpoch: 3 }, 'p1', true);
    expect(svc.txWrites[1]).toMatchObject({ op: 'set', path: 'vaults/v1/items/i9', data: { keyEpoch: 3, updatedBy: 'p1', tenants: ['scs'] } });
  });

  it('saveItem (new or existing) bumps the vault updatedAt in the same transaction, strictly past the value it read', async () => {
    await svc.service.saveItem('v1', 'i9', { ciphertext: 'c', iv: 'i', keyEpoch: 3 }, 'p1', true);
    await svc.service.saveItem('v1', 'i1', { ciphertext: 'c', iv: 'i', keyEpoch: 3 }, 'p1', false);
    expect(svc.txWrites.map((w) => [w.op, w.path])).toEqual([
      ['update', 'vaults/v1'], ['set', 'vaults/v1/items/i9'], ['update', 'vaults/v1'], ['update', 'vaults/v1/items/i1'],
    ]);
    for (const w of [svc.txWrites[0], svc.txWrites[2]]) {
      expect(Object.keys(w.data ?? {})).toEqual(['updatedAt']);
      expect((w.data?.['updatedAt'] as string) > U0).toBe(true);
    }
    // a vault updatedAt in the future (another clock), or saved in the same second: still strictly after it
    expect(nextUpdatedAt('20991231235959', '20261204100000')).toBe('21000101000000');
    expect(nextUpdatedAt(U0, U0)).toBe('20261204100001');
    expect(nextUpdatedAt(U0, '20261204100005')).toBe('20261204100005');
    expect(nextUpdatedAt(undefined, U0)).toBe(U0);
  });

});

describe('VaultService.readBackupKey', () => {
  it('returns the tenant backup key with okey = tenantId, undefined when there is none', async () => {
    const { service, fs } = makeService({ vaultDocs: [{ backupKeyId: 'b1', threshold: 2 }] });
    expect(await service.readBackupKey('scs')).toMatchObject({ okey: 'scs', backupKeyId: 'b1' });
    expect(fs.readObjectStrict).toHaveBeenCalledWith('vaultBackupKeys/scs');
    const none = makeService({ vaultDocs: [null] });
    expect(await none.service.readBackupKey('scs')).toBeUndefined();
  });

  it('rejects on a read error instead of answering «no backup key»', async () => {
    const { service, fs } = makeService();
    fs.readObjectStrict.mockRejectedValueOnce(new Error('offline'));
    await expect(service.readBackupKey('scs')).rejects.toThrow('offline');
  });
});

describe('VaultService reads for rotation and handover', () => {
  afterEach(() => vi.clearAllMocks());

  it('itemsStrict reads every item from the server and rejects on a read error', async () => {
    const { service } = makeService();
    getDocsFromServer.mockResolvedValueOnce({ docs: [{ id: 'i1', data: () => ({ ciphertext: 'c', keyEpoch: 2 }) }] }).mockRejectedValueOnce(new Error('unavailable'));
    expect(await service.itemsStrict('v1')).toEqual([{ okey: 'i1', ciphertext: 'c', keyEpoch: 2 }]);
    expect(getDocsFromServer).toHaveBeenLastCalledWith('vaults/v1/items');
    await expect(service.itemsStrict('v1')).rejects.toThrow('unavailable');
  });

  it('myVaultsOnce queries the vaults by membership from the server', async () => {
    const { service } = makeService();
    getDocsFromServer.mockResolvedValueOnce({ docs: [{ id: 'v1', data: () => ({ ownerKind: 'responsibility', ownerKey: 'r1' }) }] });
    expect(await service.myVaultsOnce('p1')).toEqual([{ okey: 'v1', ownerKind: 'responsibility', ownerKey: 'r1' }]);
    expect(getDocsFromServer).toHaveBeenLastCalledWith({ path: 'vaults', c: [{ where: ['memberPersonKeys', 'array-contains', 'p1'] }] });
    expect(await service.myVaultsOnce('')).toEqual([]);
  });

  it('readResponsibleHolder: the person holder, else \'\' (group holder, missing office, read error)', async () => {
    const { service, fs } = makeService();
    fs.readObjectStrict.mockResolvedValueOnce({ responsibleAvatar: { key: 'p2', modelType: 'person' } });
    expect(await service.readResponsibleHolder('r1')).toBe('p2');
    expect(fs.readObjectStrict).toHaveBeenLastCalledWith('responsibilities/r1');
    fs.readObjectStrict.mockResolvedValueOnce({ responsibleAvatar: { key: 'g1', modelType: 'group' } });
    expect(await service.readResponsibleHolder('r1')).toBe('');
    fs.readObjectStrict.mockRejectedValueOnce(new Error('offline'));
    expect(await service.readResponsibleHolder('r1')).toBe('');
  });
});

describe('VaultService strict reads for completing a vault', () => {
  it('hasItemsStrict asks the server for at most one item and rejects on a read error', async () => {
    const { service } = makeService();
    getDocsFromServer.mockResolvedValueOnce({ empty: true }).mockResolvedValueOnce({ empty: false }).mockRejectedValueOnce(new Error('unavailable'));
    expect(await service.hasItemsStrict('v1')).toBe(false);
    expect(getDocsFromServer).toHaveBeenLastCalledWith({ path: 'vaults/v1/items', c: [{ limit: 1 }] });
    expect(await service.hasItemsStrict('v1')).toBe(true);
    await expect(service.hasItemsStrict('v1')).rejects.toThrow('unavailable');
  });

  it('myShareStrict: null when the share does not exist, a read error rejects (no cache fallback)', async () => {
    const { service, fs } = makeService();
    expect(await service.myShareStrict('v1', 'p1')).toBeNull();
    expect(fs.readObjectStrict).toHaveBeenLastCalledWith('vaults/v1/shares/p1');
    fs.readObjectStrict.mockRejectedValueOnce(new Error('offline'));
    await expect(service.myShareStrict('v1', 'p1')).rejects.toThrow('offline');
  });
});

describe('VaultService §15 data access', () => {
  const enc = (epoch: number) => ({ ciphertext: 'ct2', iv: 'iv2', keyEpoch: epoch });

  it('createBackupKey writes dealerSignature (F9)', async () => {
    const { service, commits } = makeService();
    const b = Object.assign(new VaultBackupKeyModel('scs'), { okey: 'scs', backupKeyId: 'k', threshold: 2, trusteePersonKeys: ['a', 'b'], dealerPersonKey: 'a', dealerSignature: 'sig' });
    await service.createBackupKey(b, {});
    expect(commits[0][0].data?.['dealerSignature']).toBe('sig');
  });

  it('rotateShares writes the vault and the shares only', async () => {
    const { service, txWrites } = makeService({ txVault: { keyEpoch: 1, updatedAt: '20260101000000' } });
    await service.rotateShares('v1', 1, { shares: { p1: share(2), _recovery: share(2) }, hasRecoveryShare: true });
    expect(txWrites.map((w) => w.path)).toEqual(['vaults/v1', 'vaults/v1/shares/p1', 'vaults/v1/shares/_recovery']);
    expect(txWrites[0].data).toMatchObject({ keyEpoch: 2, needsRotation: false, hasRecoveryShare: true });
  });

  it('rotateShares aborts when the vault moved on', async () => {
    const { service } = makeService({ txVault: { keyEpoch: 3 } });
    await expect(service.rotateShares('v1', 1, { shares: { p1: share(2) }, hasRecoveryShare: false })).rejects.toBeInstanceOf(VaultEpochConflictError);
  });

  it('reencryptBatch skips an item changed since it was read and keeps updatedAt', async () => {
    const { service, txWrites } = makeService({
      txVault: { keyEpoch: 2 },
      txDocs: { 'vaults/v1/items/a': { ciphertext: 'old-a', keyEpoch: 1 }, 'vaults/v1/items/b': { ciphertext: 'changed', keyEpoch: 1 } },
    });
    const r = await service.reencryptBatch('v1', 2, [
      { okey: 'a', readCiphertext: 'old-a', update: enc(2) },
      { okey: 'b', readCiphertext: 'old-b', update: enc(2) },
    ]);
    expect(r).toEqual({ written: 1, skipped: 1, deferred: [], tooLarge: [] });
    expect(txWrites).toHaveLength(1);
    expect(txWrites[0].data).toEqual({ ciphertext: 'ct2', iv: 'iv2', keyEpoch: 2 });
  });

  it('reencryptBatch skips an item already at the epoch', async () => {
    const { service } = makeService({ txVault: { keyEpoch: 2 }, txDocs: { 'vaults/v1/items/a': { ciphertext: 'x', keyEpoch: 2 } } });
    expect(await service.reencryptBatch('v1', 2, [{ okey: 'a', readCiphertext: 'x', update: enc(2) }])).toEqual({ written: 0, skipped: 1, deferred: [], tooLarge: [] });
  });

  it('reencryptBatch trims 401 updates to 400; the last one is deferred to the next batch', async () => {
    const many = Array.from({ length: VAULT_REENCRYPT_MAX_ITEMS + 1 }, (_, i) => ({ okey: `i${i}`, readCiphertext: 'x', update: enc(2) }));
    const txDocs = Object.fromEntries(many.map((u) => [`vaults/v1/items/${u.okey}`, { ciphertext: 'x', keyEpoch: 1 }]));
    const { service, txWrites } = makeService({ txVault: { keyEpoch: 2 }, txDocs });
    expect(await service.reencryptBatch('v1', 2, many)).toEqual({ written: 400, skipped: 0, deferred: ['i400'], tooLarge: [] });
    expect(txWrites).toHaveLength(400);
  });

  it('reencryptBatch trims a batch to VAULT_REENCRYPT_MAX_BYTES instead of refusing it; the rest is deferred', async () => {
    expect(VAULT_REENCRYPT_MAX_BYTES).toBe(9 * 1024 * 1024);
    const big = (okey: string) => ({ okey, readCiphertext: 'x', update: { ciphertext: 'c'.repeat(4 * 1024 * 1024), iv: 'iv', keyEpoch: 2 } });
    const updates = [big('a'), big('b'), big('c')];
    const txDocs = Object.fromEntries(updates.map((u) => [`vaults/v1/items/${u.okey}`, { ciphertext: 'x', keyEpoch: 1 }]));
    const { service, txWrites } = makeService({ txVault: { keyEpoch: 2 }, txDocs });
    expect(await service.reencryptBatch('v1', 2, updates)).toEqual({ written: 2, skipped: 0, deferred: ['c'], tooLarge: [] });
    expect(txWrites.map((w) => w.path)).toEqual(['vaults/v1/items/a', 'vaults/v1/items/b']);
  });

  it('reencryptBatch skips and reports a single item over the cap, so a loop cannot spin on it', async () => {
    const huge = { okey: 'h', readCiphertext: 'x', update: { ciphertext: 'c'.repeat(VAULT_REENCRYPT_MAX_BYTES), iv: 'iv', keyEpoch: 2 } };
    const small = { okey: 's', readCiphertext: 'x', update: enc(2) };
    const txDocs = { 'vaults/v1/items/h': { ciphertext: 'x', keyEpoch: 1 }, 'vaults/v1/items/s': { ciphertext: 'x', keyEpoch: 1 } };
    const { service, txWrites } = makeService({ txVault: { keyEpoch: 2 }, txDocs });
    expect(await service.reencryptBatch('v1', 2, [huge, small])).toEqual({ written: 1, skipped: 0, deferred: [], tooLarge: ['h'] });
    expect(txWrites.map((w) => w.path)).toEqual(['vaults/v1/items/s']);
    // only the oversized item: nothing is written, the caller stops on «wrote nothing»
    const alone = makeService({ txVault: { keyEpoch: 2 }, txDocs });
    expect(await alone.service.reencryptBatch('v1', 2, [huge])).toEqual({ written: 0, skipped: 0, deferred: [], tooLarge: ['h'] });
    expect(alone.fs.runTransactionWithRetry).not.toHaveBeenCalled();
  });

  it('reencryptBatch aborts on another epoch', async () => {
    const { service } = makeService({ txVault: { keyEpoch: 3 } });
    await expect(service.reencryptBatch('v1', 2, [{ okey: 'a', readCiphertext: 'x', update: enc(2) }])).rejects.toBeInstanceOf(VaultEpochConflictError);
  });

  it('dropPreviousKeys deletes the field on the given shares at the same epoch', async () => {
    const { service, txWrites } = makeService({ txVault: { keyEpoch: 2 }, txDocs: { 'vaults/v1': { keyEpoch: 2 }, 'vaults/v1/shares/p1': { keyEpoch: 2 }, 'vaults/v1/shares/_recovery': { keyEpoch: 2 } } });
    await service.dropPreviousKeys('v1', 2, ['p1', '_recovery']);
    expect(txWrites.map((w) => [w.path, w.data])).toEqual([
      ['vaults/v1/shares/p1', { previousKeys: '<deleteField>' }],
      ['vaults/v1/shares/_recovery', { previousKeys: '<deleteField>' }],
    ]);
  });

  it('dropPreviousKeys skips a share that does not exist', async () => {
    const { service, txWrites } = makeService({ txDocs: { 'vaults/v1': { keyEpoch: 2 }, 'vaults/v1/shares/p1': { keyEpoch: 2 } } });
    await service.dropPreviousKeys('v1', 2, ['p1', '_recovery']);
    expect(txWrites.map((w) => w.path)).toEqual(['vaults/v1/shares/p1']);
  });

  it('removeLeaver is a no-op when the person is not listed', async () => {
    const { service, txWrites } = makeService({ txVault: {} });
    await service.removeLeaver('v1', 'a');
    expect(txWrites).toEqual([]);
  });

  it('removeLeaver writes the list without that person', async () => {
    const { service, txWrites } = makeService({ txVault: { leavers: [{ personKey: 'a', leftAt: '1', keyEpoch: 1 }, { personKey: 'b', leftAt: '2', keyEpoch: 1 }] } });
    await service.removeLeaver('v1', 'a');
    expect(txWrites).toEqual([{ op: 'update', path: 'vaults/v1', data: { leavers: [{ personKey: 'b', leftAt: '2', keyEpoch: 1 }] } }]);
  });

  it('replaceBackupKey sends dealerSignature and changeKey to the op', async () => {
    callable.mockResolvedValue({ data: { ok: true, vaults: 0 } });
    const { service } = makeService();
    await service.replaceBackupKey({
      newBackupKey: { backupKeyId: 'k', publicKey: {}, threshold: 2, trusteePersonKeys: ['a', 'b'] }, trusteeShares: {}, recoveryShares: {}, proof: 'p', dealerSignature: 'ds', changeKey: 'c1',
    });
    expect(callable).toHaveBeenCalledWith(expect.objectContaining({ op: 'replaceBackupKey', dealerSignature: 'ds', changeKey: 'c1' }));
  });

  it('the retired recoveryShare op has no client method any more (F4): recovery completes through replaceBackupKey', async () => {
    callable.mockResolvedValue({ data: { ok: true, vaults: 1 } });
    const { service } = makeService();
    expect('writeRecoveredShare' in service).toBe(false);
    await service.replaceBackupKey({
      newBackupKey: { backupKeyId: 'k', publicKey: {}, threshold: 2, trusteePersonKeys: ['a', 'b'] }, trusteeShares: {}, recoveryShares: {}, proof: 'p', dealerSignature: 'ds',
      recovery: { recoveryKey: 'r1', share: share() },
    });
    expect(callable).toHaveBeenLastCalledWith(expect.objectContaining({ op: 'replaceBackupKey', recovery: expect.objectContaining({ recoveryKey: 'r1' }) }));
  });

  it('proposeTrusteeChange calls the op and returns the key', async () => {
    callable.mockResolvedValue({ data: { changeKey: 'c9' } });
    const { service } = makeService();
    expect(await service.proposeTrusteeChange(['a', 'b'], 2)).toEqual({ changeKey: 'c9' });
    expect(callable).toHaveBeenLastCalledWith({ op: 'proposeTrusteeChange', newTrusteePersonKeys: ['a', 'b'], newThreshold: 2 });
  });

  it('cancelTrusteeChange and resignBackupKey write the rule-allowed fields', async () => {
    const { service, commits } = makeService();
    await service.cancelTrusteeChange('c1');
    await service.resignBackupKey('scs', 'sig');
    expect(commits[0][0]).toMatchObject({ op: 'update', path: 'vaultTrusteeChanges/c1', data: { state: 'cancelled' } });
    expect(commits[1][0]).toMatchObject({ path: 'vaultBackupKeys/scs', data: { dealerSignature: 'sig' } });
  });
});
