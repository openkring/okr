// §15.5: the recovery trigger checks new approvals on the server — a needed in-person / fingerprint tick that is
// missing or wrong removes the approval and tells the approver; an accepted one is stamped with `checkedAt`.
import { fingerprint } from '@okr/security-vault-util';

const h = vi.hoisted(() => {
  type Doc = Record<string, unknown>;
  const store = new Map<string, Doc>();
  const updates: { path: string; data: Doc }[] = [];
  const createTimes = new Map<string, number>();
  const ref = (path: string) => ({ path, id: path.split('/').pop() });
  const snap = (path: string) => ({
    id: path.split('/').pop(), ref: ref(path), exists: store.has(path), data: () => store.get(path), get: (f: string) => store.get(path)?.[f],
    createTime: createTimes.has(path) ? { toMillis: () => createTimes.get(path), toDate: () => new Date(createTimes.get(path) as number) } : undefined,
  });
  const db = {
    runTransaction: async (fn: (tx: unknown) => unknown) => fn({
      get: async (r: { path: string }) => snap(r.path),
      update: (r: { path: string }, data: Doc) => updates.push({ path: r.path, data }),
    }),
    collection: (c: string) => ({ doc: (id: string) => ({ ...ref(`${c}/${id}`), get: async () => snap(`${c}/${id}`) }) }),
  };
  return { store, updates, createTimes, db, notice: vi.fn() };
});

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => h.db }));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_o: unknown, fn: unknown) => fn }));
vi.mock('./vault-notify', () => ({
  NOTICE: {
    recoveryRequested: { title: 'req', body: 'b' }, recoveryDone: { title: 'done', body: 'b' }, recoveryExpired: { title: 'exp', body: 'b' },
    recoveryCancelled: { title: 'can', body: 'b' }, approvalRefused: { title: 'refused', body: 'b' },
  },
  sendVaultNotice: h.notice,
  trusteesOf: async () => ['tina', 'tom'],
}));

import { handleVaultRecoveryWritten } from './on-vault-recovery-written';

const KEY_I = { kty: 'EC', crv: 'P-256', x: 'aaaa', y: 'bbbb' };
const KEY_S = { kty: 'EC', crv: 'P-256', x: 'cccc', y: 'dddd' };
const approval = (k: string, p: Record<string, unknown> = {}) => ({ trusteePersonKey: k, wrapped: {}, signature: 's', at: '20261205100000', ...p });
const request = (approvals: unknown[]) => ({ tenants: ['scs'], vaultKey: 'v1', requestedBy: 'rita', targetPersonKey: 'rita', state: 'open', approvals });
const event = (before: unknown, after: unknown) => ({
  params: { requestKey: 'rq1' },
  data: { before: { exists: !!before, data: () => before }, after: { exists: !!after, data: () => after } },
} as never);

let fp = '';
beforeAll(async () => {
  fp = await fingerprint('rita', KEY_I, KEY_S);
});

beforeEach(() => {
  h.store.clear();
  h.updates.length = 0;
  h.createTimes.clear();
  h.notice.mockReset();
  h.store.set('userKeys/rita', { identityPublicKey: KEY_I, signingPublicKey: KEY_S });
  h.createTimes.set('vaultRecoveries/rq1', Date.parse('2026-12-05T08:00:00Z'));
});

describe('handleVaultRecoveryWritten (§15.5)', () => {
  it('personal vault: stamps a ticked approval with the right fingerprint, removes a wrong one and tells that approver', async () => {
    h.store.set('vaults/v1', { tenants: ['scs'], ownerKind: 'person', ownerKey: 'rita', memberPersonKeys: ['rita'] });
    const after = request([approval('tina', { spokeInPerson: true, shownFingerprint: fp }), approval('tom', { spokeInPerson: true, shownFingerprint: '1' })]);
    h.store.set('vaultRecoveries/rq1', after);
    await handleVaultRecoveryWritten(event(request([]), after));
    expect(h.updates).toHaveLength(1);
    const written = h.updates[0]?.data['approvals'] as { trusteePersonKey: string; checkedAt?: string }[];
    expect(written.map((a) => a.trusteePersonKey)).toEqual(['tina']);
    expect(written[0]?.checkedAt).toMatch(/^\d{14}$/);
    expect(h.notice).toHaveBeenCalledTimes(1);
    expect(h.notice.mock.calls[0]?.slice(0, 3)).toEqual([['tom'], 'scs', { title: 'refused', body: 'b' }]);
  });

  it('personal vault: an approval without the in-person tick is removed', async () => {
    h.store.set('vaults/v1', { tenants: ['scs'], ownerKind: 'person', ownerKey: 'rita', memberPersonKeys: ['rita'] });
    const after = request([approval('tina', { shownFingerprint: fp })]);
    h.store.set('vaultRecoveries/rq1', after);
    await handleVaultRecoveryWritten(event(request([]), after));
    expect(h.updates[0]?.data['approvals']).toEqual([]);
    expect(h.notice.mock.calls[0]?.[0]).toEqual(['tina']);
  });

  it('office vault, requester with old keys: no tick needed, the approval is stamped', async () => {
    h.store.set('vaults/v1', { tenants: ['scs'], ownerKind: 'responsibility', ownerKey: 'r1', memberPersonKeys: ['rita'] });
    const after = request([approval('tina')]);
    h.store.set('vaultRecoveries/rq1', after);
    await handleVaultRecoveryWritten(event(request([]), after));
    expect((h.updates[0]?.data['approvals'] as { checkedAt?: string }[])[0]?.checkedAt).toMatch(/^\d{14}$/);
    expect(h.notice).not.toHaveBeenCalled();
  });

  it('writes nothing when every approval is already checked (its own write)', async () => {
    h.store.set('vaults/v1', { tenants: ['scs'], ownerKind: 'person', ownerKey: 'rita', memberPersonKeys: ['rita'] });
    const after = request([approval('tina', { spokeInPerson: true, shownFingerprint: fp, checkedAt: '20261205100100' })]);
    h.store.set('vaultRecoveries/rq1', after);
    await handleVaultRecoveryWritten(event(request([approval('tina', { spokeInPerson: true, shownFingerprint: fp })]), after));
    expect(h.updates).toEqual([]);
    expect(h.notice).not.toHaveBeenCalled();
  });

  it('a closed request is not checked; the close notice still goes out', async () => {
    h.store.set('vaults/v1', { tenants: ['scs'], ownerKind: 'person', ownerKey: 'rita', memberPersonKeys: ['rita'] });
    const after = { ...request([approval('tina')]), state: 'cancelled' };
    h.store.set('vaultRecoveries/rq1', after);
    await handleVaultRecoveryWritten(event(request([approval('tina')]), after));
    expect(h.updates).toEqual([]);
    expect(h.notice).toHaveBeenCalledTimes(1);
    expect(h.notice.mock.calls[0]?.slice(0, 3)).toEqual([['tina', 'tom'], 'scs', { title: 'can', body: 'b' }]);
  });
});
