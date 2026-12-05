// The Firestore side of membership: one transaction per vault, shares deleted only when they exist,
// needsRotation set only then; the nightly job ends an expired window and notifies the trustees.
const h = vi.hoisted(() => {
  type Doc = Record<string, unknown>;
  const store = new Map<string, Doc>();
  const updates: { path: string; data: Doc }[] = [];
  const deletes: string[] = [];
  const createTimes = new Map<string, number>();
  const ref = (path: string): any => ({
    path,
    id: path.split('/').pop(),
    collection: (c: string) => ({ doc: (id: string) => ref(`${path}/${c}/${id}`) }),
  });
  const snap = (path: string) => ({
    id: path.split('/').pop(), ref: ref(path), exists: store.has(path), data: () => store.get(path), get: (f: string) => store.get(path)?.[f],
    createTime: createTimes.has(path) ? { toMillis: () => createTimes.get(path) } : undefined,
  });
  const db = {
    runTransaction: async (fn: (tx: unknown) => unknown) => fn({
      get: async (r: { path: string }) => snap(r.path),
      getAll: async (...rs: { path: string }[]) => rs.map((r) => snap(r.path)),
      update: (r: { path: string }, data: Doc) => updates.push({ path: r.path, data }),
      delete: (r: { path: string }) => deletes.push(r.path),
    }),
    collection: (c: string) => {
      const filters: [string, unknown][] = [];
      const q: any = {
        where: (f: string, _op: string, v: unknown) => { filters.push([f, v]); return q; },
        doc: (id: string) => ({ ...ref(`${c}/${id}`), get: async () => snap(`${c}/${id}`) }),
        get: async () => ({
          docs: [...store.keys()]
            .filter((p) => p.startsWith(`${c}/`) && p.split('/').length === 2)
            .filter((p) => filters.every(([f, v]) => store.get(p)?.[f] === v))
            .map(snap),
        }),
      };
      return q;
    },
  };
  return { store, updates, deletes, createTimes, db, notice: vi.fn() };
});

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => h.db }));
vi.mock('./vault-notify', () => ({
  NOTICE: { handoverExpired: { title: 't', body: 'b' }, trusteeChangeExpired: { title: 'x', body: 'b' }, handoverOpened: { title: 'o', body: 'b' }, handoverSuccessor: { title: 's', body: 'b' } },
  sendVaultNotice: h.notice,
  trusteesOf: async () => ['tina'],
}));

import { handleVaultMembership } from './vault-membership';
import { runVaultNightly } from './vault-nightly';
import type { ResponsibilityWrittenEvent } from '../responsibility/responsibility-written-event';

const person = (key: string) => ({ key, modelType: 'person' });
const office = (holder: string) => ({ tenants: ['scs'], responsibleAvatar: person(holder), validFrom: '', validTo: '', delegateValidFrom: '', delegateValidTo: '' });
const officeVault = (p: Record<string, unknown>) => ({ tenants: ['scs'], ownerKind: 'responsibility', ownerKey: 'r1', keyEpoch: 2, needsRotation: false, handoverFrom: '', handoverUntil: '', ...p });
const event = (before: unknown, after: unknown) => ({
  params: { id: 'r1' },
  data: { before: { data: () => before }, after: { data: () => after } },
} as unknown as ResponsibilityWrittenEvent);

beforeEach(() => {
  h.store.clear();
  h.updates.length = 0;
  h.deletes.length = 0;
  h.createTimes.clear();
  h.notice.mockReset();
});

describe('handleVaultMembership', () => {
  it('applies the plan: removes the delegate, deletes the existing share and asks for a rotation', async () => {
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['alice', 'bob'] }));
    h.store.set('vaults/v1/shares/bob', {});
    await handleVaultMembership(event({ ...office('alice'), delegateAvatar: person('bob') }, office('alice')));
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]).toMatchObject({ path: 'vaults/v1', data: { memberPersonKeys: ['alice'], handoverFrom: '', handoverUntil: '', needsRotation: true } });
    expect(h.deletes).toEqual(['vaults/v1/shares/bob']);
  });

  it('a pending person without a share does not trigger a rotation', async () => {
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['alice', 'bob'] }));
    await handleVaultMembership(event({ ...office('alice'), delegateAvatar: person('bob') }, office('alice')));
    expect(h.updates[0]?.data['needsRotation']).toBe(false);
    expect(h.deletes).toEqual([]);
  });

  it('treats an owner of another tenant as deleted: every member and share goes (fail closed)', async () => {
    h.store.set('vaults/v1', officeVault({ tenants: ['other'], memberPersonKeys: ['alice'] }));
    h.store.set('vaults/v1/shares/alice', {});
    await handleVaultMembership(event(office('alice'), office('bob')));
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]?.data).toMatchObject({ memberPersonKeys: [], handoverFrom: '', handoverUntil: '', needsRotation: true });
    expect(h.deletes).toEqual(['vaults/v1/shares/alice']);
  });

  it('I4: a window that opens tells the outgoing holder (confirm) and the successor', async () => {
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['alice'] }));
    h.store.set('vaults/v1/shares/alice', { keyEpoch: 2 });
    await handleVaultMembership(event(office('alice'), office('bob')));
    expect(h.updates[0]?.data).toMatchObject({ memberPersonKeys: ['bob', 'alice'], handoverFrom: 'alice' });
    expect(h.notice).toHaveBeenCalledTimes(2);
    expect(h.notice.mock.calls[0]?.slice(0, 3)).toEqual([['alice'], 'scs', { title: 'o', body: 'b' }]);
    expect(h.notice.mock.calls[1]?.slice(0, 3)).toEqual([['bob'], 'scs', { title: 's', body: 'b' }]);
  });

  it('I4: a window that was already open is not announced again', async () => {
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['bob', 'alice'], handoverFrom: 'alice', handoverUntil: '20261218' }));
    h.store.set('vaults/v1/shares/alice', { keyEpoch: 2 });
    await handleVaultMembership(event(office('alice'), { ...office('bob'), delegateAvatar: person('carl') }));
    expect(h.notice.mock.calls.every((c) => (c[0] as string[]).length === 0)).toBe(true);
  });

  it('handleVaultMembership records the leaver whose share was deleted, not a pending one', async () => {
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['alice', 'bob', 'carl'] }));
    h.store.set('vaults/v1/shares/bob', {});
    await handleVaultMembership(event({ ...office('alice'), delegateAvatar: person('bob') }, office('alice'))); // bob leaves with a share
    expect(h.updates[0]?.data['leavers']).toEqual([{ personKey: 'bob', leftAt: expect.any(String), keyEpoch: 2 }]);
    h.updates.length = 0;
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['alice', 'carl'] }));
    await handleVaultMembership(event({ ...office('alice'), delegateAvatar: person('carl') }, office('alice'))); // carl: pending, no share
    expect(h.updates[0]?.data['leavers']).toEqual([]);
  });

  it('keeps earlier leavers when a new one is added', async () => {
    const old = { personKey: 'pOld', leftAt: '20261101120000', keyEpoch: 1 };
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['alice', 'bob'], leavers: [old] }));
    h.store.set('vaults/v1/shares/bob', {});
    await handleVaultMembership(event({ ...office('alice'), delegateAvatar: person('bob') }, office('alice')));
    expect(h.updates[0]?.data['leavers']).toEqual([old, { personKey: 'bob', leftAt: expect.any(String), keyEpoch: 2 }]);
  });

  it('ignores a change that cannot move membership', async () => {
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['alice'] }));
    await handleVaultMembership(event(office('alice'), { ...office('alice'), notes: 'x' }));
    expect(h.updates).toEqual([]);
  });
});

describe('runVaultNightly', () => {
  it('removes every member of a vault whose owner belongs to another tenant (fail closed)', async () => {
    h.store.set('responsibilities/r1', { ...office('bob'), tenants: ['other'] });
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['bob'] }));
    h.store.set('vaults/v1/shares/bob', {});
    const r = await runVaultNightly('20261204', new Date('2026-12-04T02:15:00Z'));
    expect(r.changed).toBe(1);
    expect(h.updates[0]?.data).toMatchObject({ memberPersonKeys: [], needsRotation: true });
    expect(h.deletes).toEqual(['vaults/v1/shares/bob']);
  });

  it('expires an open recovery older than 7 days without writing closedAt', async () => {
    h.store.set('vaultRecoveries/rc1', { state: 'open', tenants: ['scs'] });
    h.createTimes.set('vaultRecoveries/rc1', Date.parse('2026-11-26T00:00:00Z'));
    const r = await runVaultNightly('20261204', new Date('2026-12-04T02:15:00Z'));
    expect(r.expiredRecoveries).toBe(1);
    expect(h.updates).toEqual([{ path: 'vaultRecoveries/rc1', data: { state: 'expired' } }]);
  });

  it('prunes leavers older than 180 days and counts the vault', async () => {
    h.store.set('responsibilities/r1', office('bob'));
    const keep = { personKey: 'pNew', leftAt: '20261101120000', keyEpoch: 2 };
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['bob'], leavers: [{ personKey: 'pOld', leftAt: '20260501120000', keyEpoch: 1 }, keep] }));
    const r = await runVaultNightly('20261205', new Date('2026-12-05T02:15:00Z'));
    expect(r).toMatchObject({ changed: 1, prunedLeavers: 1 });
    expect(h.updates[0]?.data).toMatchObject({ memberPersonKeys: ['bob'], leavers: [keep], needsRotation: false });
    expect(h.deletes).toEqual([]);
  });

  it('expires an open trustee change older than 7 days and tells old and new trustees', async () => {
    h.store.set('vaultBackupKeys/scs', { backupKeyId: 'b1', trusteePersonKeys: ['tina', 'tom'] });
    h.store.set('vaultTrusteeChanges/c1', { state: 'open', tenants: ['scs'], oldBackupKeyId: 'b1', newTrusteePersonKeys: ['tina', 'nora'] });
    h.createTimes.set('vaultTrusteeChanges/c1', Date.parse('2026-11-26T00:00:00Z'));
    h.store.set('vaultTrusteeChanges/c2', { state: 'open', tenants: ['scs'], oldBackupKeyId: 'b1', newTrusteePersonKeys: ['tina'] });
    h.createTimes.set('vaultTrusteeChanges/c2', Date.parse('2026-12-03T00:00:00Z'));
    const r = await runVaultNightly('20261204', new Date('2026-12-04T02:15:00Z'));
    expect(r.expiredChanges).toBe(1);
    expect(h.updates).toEqual([{ path: 'vaultTrusteeChanges/c1', data: { state: 'expired' } }]);
    expect(h.notice).toHaveBeenCalledTimes(1);
    expect(h.notice.mock.calls[0]?.slice(0, 3)).toEqual([['tina', 'tom', 'nora'], 'scs', { title: 'x', body: 'b' }]);
  });

  it('cancels an open trustee change of a replaced backup key, without a notice', async () => {
    h.store.set('vaultBackupKeys/scs', { backupKeyId: 'b2', trusteePersonKeys: ['tina', 'tom'] });
    h.store.set('vaultTrusteeChanges/c1', { state: 'open', tenants: ['scs'], oldBackupKeyId: 'b1', newTrusteePersonKeys: ['tina', 'nora'] });
    h.createTimes.set('vaultTrusteeChanges/c1', Date.parse('2026-12-03T00:00:00Z'));
    const r = await runVaultNightly('20261204', new Date('2026-12-04T02:15:00Z'));
    expect(r).toMatchObject({ expiredChanges: 0, cancelledChanges: 1 });
    expect(h.updates).toEqual([{ path: 'vaultTrusteeChanges/c1', data: { state: 'cancelled' } }]);
    expect(h.notice).not.toHaveBeenCalled();
  });

  it('ends an expired window (share deleted, trustees told) and leaves a live one', async () => {
    h.store.set('responsibilities/r1', office('bob'));
    h.store.set('vaults/v1', officeVault({ memberPersonKeys: ['bob', 'alice'], handoverFrom: 'alice', handoverUntil: '20261203' }));
    h.store.set('vaults/v1/shares/alice', {});
    h.store.set('vaults/v2', officeVault({ memberPersonKeys: ['bob', 'alice'], handoverFrom: 'alice', handoverUntil: '20261204' }));

    const r = await runVaultNightly('20261204', new Date('2026-12-04T02:15:00Z'));

    expect(r).toMatchObject({ changed: 1, expiredHandovers: 1 });
    expect(h.updates.map((u) => u.path)).toEqual(['vaults/v1']);
    expect(h.updates[0]?.data).toMatchObject({ memberPersonKeys: ['bob'], handoverFrom: '', handoverUntil: '', needsRotation: true });
    expect(h.deletes).toEqual(['vaults/v1/shares/alice']);
    expect(h.notice).toHaveBeenCalledTimes(1);
    expect(h.notice.mock.calls[0]?.[0]).toEqual(['tina']);
  });
});
