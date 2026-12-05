import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: vi.fn(),
  FieldValue: { increment: (operand: number) => ({ methodName: 'FieldValue.increment', operand }) },
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => 'tok' }) }));
vi.mock('@okr/shared-util-functions', async () => {
  const { HttpsError } = await import('firebase-functions/v2/https');
  const { getFirestore } = await import('firebase-admin/firestore');
  return {
    isOperatorUserData: (u?: Record<string, unknown>) => (u?.['tenants'] as string[] | undefined)?.length === 1 && (u?.['tenants'] as string[])[0] === 'bka' && (u?.['roles'] as Record<string, unknown> | undefined)?.['admin'] === true,
    checkOperatorTenant: async (request: { auth?: { uid?: string } }) => {
      const user = (await getFirestore().collection('users').doc(request.auth?.uid ?? '-').get()).data();
      if (user?.['tenants']?.[0] !== 'bka' || user?.['roles']?.['admin'] !== true) throw new HttpsError('permission-denied', 'operator only');
      return 'bka';
    },
  };
});

import { getFirestore } from 'firebase-admin/firestore';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { handleModerateUhu } from './moderate';

const seed = (): Store => ({
  // the operator tenant does not enable UHU and the operator has no personKey: moderation still works
  'users/op': { tenants: ['bka'], roles: { admin: true } },
  'users/mod': { tenants: ['scs'], personKey: 'modP', roles: { uhuModerator: true } },
  'users/member': { tenants: ['scs'], personKey: 'memP', roles: { admin: true } },
  'app-config/bka': { enabledFeatures: ['cms'] },
  'app-config/scs': {},
  'uhu-helpers/helperP': { tenants: ['uhu'], personKey: 'helperP', ratingCount: 3, ratingSum: 12, isArchived: false },
  'uhu-ratings/rt1': { tenants: ['uhu'], helperKey: 'helperP', stars: 2, isArchived: false },
  'uhu-reports/rep1': { tenants: ['uhu'], target: 'rating', targetKey: 'rt1', state: 'open' },
  'uhu-reports/rep2': { tenants: ['uhu'], target: 'rating', targetKey: 'rt1', state: 'open' },
  'uhu-reports/rep3': { tenants: ['uhu'], target: 'helper', targetKey: 'helperP', state: 'open' },
  'uhu-library/e1': { tenants: ['uhu'], state: 'published', isArchived: false, thanksCount: 2, ratingCount: 3, ratingSum: 12 },
  'uhu-reports/rep4': { tenants: ['uhu'], target: 'entry', targetKey: 'e1', state: 'open' },
  'uhu-ratings/rt2': { tenants: ['uhu'], helperKey: '', entryKey: 'e1', stars: 1, isArchived: false },
  'uhu-reports/rep5': { tenants: ['uhu'], target: 'rating', targetKey: 'rt2', state: 'open' },
  // reports about the moderator `mod` (person modP) and about the operator `opP`
  'users/opP': { tenants: ['bka'], personKey: 'opP', roles: { admin: true } },
  'uhu-helpers/scs.modP': { tenants: ['scs'], personKey: 'modP', ratingCount: 1, ratingSum: 1, isArchived: false },
  'uhu-reports/own1': { tenants: ['uhu'], target: 'helper', targetKey: 'scs.modP', state: 'open' },
  'uhu-requests/rq1': { tenants: ['uhu'], helperPersonKey: 'helperP', requesterPersonKey: 'modP', isArchived: false },
  'uhu-reports/own2': { tenants: ['uhu'], target: 'request', targetKey: 'rq1', state: 'open' },
  'uhu-ratings/rt3': { tenants: ['uhu'], helperKey: 'scs.modP', entryKey: '', stars: 1, isArchived: false },
  'uhu-reports/own3': { tenants: ['uhu'], target: 'rating', targetKey: 'rt3', state: 'open' },
  'uhu-library/e9': { tenants: ['uhu'], state: 'published', authorPersonKey: 'modP', isArchived: false, ratingCount: 1, ratingSum: 1 },
  'uhu-reports/own4': { tenants: ['uhu'], target: 'entry', targetKey: 'e9', state: 'open' },
  'uhu-ratings/rt4': { tenants: ['uhu'], helperKey: '', entryKey: 'e9', stars: 1, isArchived: false },
  'uhu-reports/own5': { tenants: ['uhu'], target: 'rating', targetKey: 'rt4', state: 'open' },
  'uhu-helpers/opP': { tenants: ['uhu'], personKey: 'opP', isArchived: false },
  'uhu-reports/opOwn': { tenants: ['uhu'], target: 'helper', targetKey: 'opP', state: 'open' },
});
const moderate = (uid: string, data: Record<string, unknown>) => handleModerateUhu({ auth: { uid }, data } as never);

async function refusal(p: Promise<unknown>): Promise<{ code: string }> {
  try { await p; } catch (e) { return { code: (e as { code: string }).code }; }
  throw new Error('expected a refusal');
}

describe('moderateUhu', () => {
  let store: Store;
  beforeEach(() => {
    store = seed();
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
  });

  it('lets a non-operator moderator resolve a report, but not a tenant admin', async () => {
    expect(await moderate('mod', { reportKey: 'rep3', action: 'hide' })).toEqual({ ok: true });
    expect(store['uhu-helpers/helperP']['isArchived']).toBe(true);
    expect((await refusal(moderate('member', { reportKey: 'rep1', action: 'hide' }))).code).toBe('permission-denied');
    expect(store['uhu-reports/rep1']['state']).toBe('open');
  });

  it('hides a rating once and takes it out of the helper counters, resolving the report', async () => {
    expect(await moderate('op', { reportKey: 'rep1', target: 'rating', targetKey: 'rt1', action: 'hide' })).toEqual({ ok: true });
    expect(store['uhu-ratings/rt1']['isArchived']).toBe(true);
    expect(store['uhu-helpers/helperP']).toMatchObject({ ratingCount: 2, ratingSum: 10 });
    expect(store['uhu-reports/rep1']['state']).toBe('resolved');
    // a second report on the same rating does not decrement again
    await moderate('op', { reportKey: 'rep2', target: 'rating', targetKey: 'rt1', action: 'hide' });
    expect(store['uhu-helpers/helperP']).toMatchObject({ ratingCount: 2, ratingSum: 10 });
  });

  it('hides a helper; dismiss only resolves', async () => {
    await moderate('op', { reportKey: 'rep3', target: 'helper', targetKey: 'helperP', action: 'dismiss' });
    expect(store['uhu-helpers/helperP']['isArchived']).toBe(false);
    expect(store['uhu-reports/rep3']['state']).toBe('resolved');
    store['uhu-reports/rep3']['state'] = 'open';
    await moderate('op', { reportKey: 'rep3', target: 'helper', targetKey: 'helperP', action: 'hide' });
    expect(store['uhu-helpers/helperP']['isArchived']).toBe(true);
  });

  it('acts on the report\'s target, never on a different one the client names', async () => {
    expect(await refusal(moderate('op', { reportKey: 'rep3', target: 'helper', targetKey: 'other', action: 'hide' }))).toMatchObject({ code: 'invalid-argument' });
  });

  it('lets an operator whose tenant lacks uhu moderate', async () => {
    expect(await moderate('op', { reportKey: 'rep3', target: 'helper', targetKey: 'helperP', action: 'dismiss' })).toEqual({ ok: true });
    expect(store['uhu-reports/rep3']['state']).toBe('resolved');
  });

  it('refuses a non-operator, even one whose club has UHU on', async () => {
    expect(await refusal(moderate('member', { reportKey: 'rep1', target: 'rating', targetKey: 'rt1', action: 'hide' }))).toMatchObject({ code: 'permission-denied' });
    expect(store['uhu-reports/rep1']['state']).toBe('open');
  });
  it('moderate hides an entry: state hidden, counters untouched, not archived', async () => {
    expect(await moderate('op', { reportKey: 'rep4', target: 'entry', targetKey: 'e1', action: 'hide' })).toEqual({ ok: true });
    expect(store['uhu-library/e1']).toMatchObject({ state: 'hidden', isArchived: false, thanksCount: 2, ratingCount: 3, ratingSum: 12 });
    expect(store['uhu-reports/rep4']['state']).toBe('resolved');
  });

  it('dismisses an entry report without touching the entry', async () => {
    await moderate('op', { reportKey: 'rep4', action: 'dismiss' });
    expect(store['uhu-library/e1']['state']).toBe('published');
    expect(store['uhu-reports/rep4']['state']).toBe('resolved');
  });
  it('hiding an entry rating moves the entry counters back, not a helper\'s', async () => {
    await moderate('op', { reportKey: 'rep5', action: 'hide' });
    expect(store['uhu-ratings/rt2']['isArchived']).toBe(true);
    expect(store['uhu-library/e1']).toMatchObject({ ratingCount: 2, ratingSum: 11 });
    expect(store['uhu-helpers/helperP']).toMatchObject({ ratingCount: 3, ratingSum: 12 });
  });

  describe('no moderating a report about yourself (ruling R6)', () => {
    it.each(['own1', 'own2', 'own3', 'own4', 'own5'])('refuses a volunteer moderator on %s, for hide and dismiss, and changes nothing', async (reportKey) => {
      const before = JSON.stringify(store);
      expect((await refusal(moderate('mod', { reportKey, action: 'hide' }))).code).toBe('failed-precondition');
      expect((await refusal(moderate('mod', { reportKey, action: 'dismiss' }))).code).toBe('failed-precondition');
      expect(JSON.stringify(store)).toBe(before);
    });

    it('lets the operator resolve a report about themselves, and another moderator one about a moderator', async () => {
      expect(await moderate('opP', { reportKey: 'opOwn', action: 'dismiss' })).toEqual({ ok: true });
      expect(await moderate('op', { reportKey: 'own1', action: 'hide' })).toEqual({ ok: true });
      expect(store['uhu-helpers/scs.modP']['isArchived']).toBe(true);
    });
  });
});
