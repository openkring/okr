import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: vi.fn(),
  FieldValue: { delete: () => ({ methodName: 'FieldValue.delete' }) },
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
import { handleListUhuModerators, handleListUhuPartners, handleSetUhuHelperPartner, handleSetUhuModerator } from './moderators';

const seed = (): Store => ({
  'users/op': { tenants: ['bka'], roles: { admin: true } },
  'users/mod': { tenants: ['scs'], personKey: 'modP', roles: { uhuModerator: true } },
  'users/target': { tenants: ['scs'], personKey: 'tgtP', roles: { member: true } },
  'uhu-helpers/h1': { tenants: ['uhu'], personKey: 'hP', partnerKey: '', partnerName: '' },
  'partners/pa': { status: 'active', name: 'Partner AG', orgKey: 'org1' },
  'partners/pb': { status: 'suspended', name: 'Gesperrt AG', orgKey: 'org2' },
  'partners/pc': { status: 'active', name: 'Ohne Org', orgKey: '' },
  'partners/pd': { status: 'active', name: 'Geloescht AG', orgKey: '', isArchived: true },
  'orgs/org1': { name: 'Partner Informatik AG' },
});
const setMod = (uid: string, data: Record<string, unknown>) => handleSetUhuModerator({ auth: { uid }, data } as never);
const setPartner = (uid: string, data: Record<string, unknown>) => handleSetUhuHelperPartner({ auth: { uid }, data } as never);

async function refusal(p: Promise<unknown>): Promise<{ code: string }> {
  try { await p; } catch (e) { return { code: (e as { code: string }).code }; }
  throw new Error('expected a refusal');
}

describe('setUhuModerator', () => {
  let store: Store;
  beforeEach(() => {
    store = seed();
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
  });

  it('the operator sets the role on the person users doc, keeping the other roles', async () => {
    expect(await setMod('op', { personKey: 'tgtP', on: true })).toEqual({ ok: true });
    expect(store['users/target']['roles']).toEqual({ member: true, uhuModerator: true });
  });

  it('writes every users doc of a person with two docs, in one batch', async () => {
    store['users/target2'] = { tenants: ['kwa'], personKey: 'tgtP', roles: { admin: true } };
    const db = fakeDb(store);
    const batchSpy = vi.spyOn(db, 'batch');
    vi.mocked(getFirestore).mockReturnValue(db);
    expect(await setMod('op', { personKey: 'tgtP', on: true })).toEqual({ ok: true });
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(store['users/target']['roles']).toEqual({ member: true, uhuModerator: true });
    expect(store['users/target2']['roles']).toEqual({ admin: true, uhuModerator: true });
  });

  it('on:false deletes the field instead of writing false', async () => {
    expect(await setMod('op', { personKey: 'modP', on: false })).toEqual({ ok: true });
    expect(store['users/mod']['roles']).toEqual({});
    expect('uhuModerator' in (store['users/mod']['roles'] as object)).toBe(false);
  });

  it('refuses a moderator who is not the operator, even for themselves', async () => {
    expect((await refusal(setMod('mod', { personKey: 'tgtP', on: true }))).code).toBe('permission-denied');
    expect((await refusal(setMod('mod', { personKey: 'modP', on: false }))).code).toBe('permission-denied');
    expect(store['users/mod']['roles']).toEqual({ uhuModerator: true });
    expect(store['users/target']['roles']).toEqual({ member: true });
  });

  it('validates the arguments and reports an unknown person', async () => {
    expect((await refusal(setMod('op', { personKey: 'tgtP', on: 'yes' }))).code).toBe('invalid-argument');
    expect((await refusal(setMod('op', { personKey: '', on: true }))).code).toBe('invalid-argument');
    expect((await refusal(setMod('op', { personKey: 'ghost', on: true }))).code).toBe('not-found');
  });
});

describe('setUhuHelperPartner', () => {
  let store: Store;
  beforeEach(() => {
    store = seed();
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
  });

  it('marks the helper and copies the org name', async () => {
    expect(await setPartner('op', { helperKey: 'h1', partnerKey: 'pa' })).toEqual({ ok: true });
    expect(store['uhu-helpers/h1']).toMatchObject({ partnerKey: 'pa', partnerName: 'Partner Informatik AG' });
  });

  it('falls back to the partner name when the partner has no org', async () => {
    await setPartner('op', { helperKey: 'h1', partnerKey: 'pc' });
    expect(store['uhu-helpers/h1']['partnerName']).toBe('Ohne Org');
  });

  it("'' clears both fields", async () => {
    store['uhu-helpers/h1'] = { ...store['uhu-helpers/h1'], partnerKey: 'pa', partnerName: 'X' };
    expect(await setPartner('op', { helperKey: 'h1', partnerKey: '' })).toEqual({ ok: true });
    expect(store['uhu-helpers/h1']).toMatchObject({ partnerKey: '', partnerName: '' });
  });

  it('refuses an inactive or unknown partner and an unknown helper', async () => {
    expect((await refusal(setPartner('op', { helperKey: 'h1', partnerKey: 'pb' }))).code).toBe('failed-precondition');
    expect((await refusal(setPartner('op', { helperKey: 'h1', partnerKey: 'nope' }))).code).toBe('failed-precondition');
    expect((await refusal(setPartner('op', { helperKey: 'h1', partnerKey: 'pd' }))).code).toBe('failed-precondition'); // archived
    expect((await refusal(setPartner('op', { helperKey: 'zz', partnerKey: 'pa' }))).code).toBe('not-found');
    expect(store['uhu-helpers/h1']['partnerKey']).toBe('');
  });

  it('refuses a moderator who is not the operator', async () => {
    expect((await refusal(setPartner('mod', { helperKey: 'h1', partnerKey: 'pa' }))).code).toBe('permission-denied');
    expect(store['uhu-helpers/h1']['partnerKey']).toBe('');
  });
});

describe('listUhuModerators', () => {
  beforeEach(() => {
    vi.mocked(getFirestore).mockReturnValue(fakeDb(seed()));
  });

  it('the operator gets every user with roles.uhuModerator, from any club', async () => {
    const store = seed();
    store['users/mod2'] = { tenants: ['kwa'], personKey: 'mod2P', firstName: 'Eva', lastName: 'Frei', roles: { uhuModerator: true } };
    store['users/mod'] = { ...store['users/mod'], firstName: 'Max', lastName: 'Muster' };
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    const result = await handleListUhuModerators({ auth: { uid: 'op' }, data: {} } as never);
    expect(result.moderators).toEqual(expect.arrayContaining([
      { personKey: 'modP', name: 'Max Muster', tenantId: 'scs' },
      { personKey: 'mod2P', name: 'Eva Frei', tenantId: 'kwa' },
    ]));
    expect(result.moderators).toHaveLength(2);
  });

  it('refuses a moderator who is not the operator', async () => {
    expect((await refusal(handleListUhuModerators({ auth: { uid: 'mod' }, data: {} } as never))).code).toBe('permission-denied');
  });
});

describe('listUhuPartners', () => {
  const list = (uid: string) => handleListUhuPartners({ auth: { uid }, data: {} } as never);
  beforeEach(() => {
    vi.mocked(getFirestore).mockReturnValue(fakeDb(seed()));
  });

  it('lists active partners with the org name', async () => {
    const { partners } = await list('op');
    expect(partners).toContainEqual({ partnerKey: 'pa', name: 'Partner Informatik AG' });
  });

  it('falls back to the partner name', async () => {
    const { partners } = await list('op');
    expect(partners).toContainEqual({ partnerKey: 'pc', name: 'Ohne Org' });
  });

  it('leaves out inactive partners', async () => {
    const { partners } = await list('op');
    expect(partners.map((p) => p.partnerKey)).not.toContain('pb');
  });

  it('leaves out archived partners, even when still active', async () => {
    const { partners } = await list('op');
    expect(partners.map((p) => p.partnerKey)).not.toContain('pd');
  });

  it('refuses a non-operator', async () => {
    expect((await refusal(list('mod'))).code).toBe('permission-denied');
  });

  it('sorted by name', async () => {
    const { partners } = await list('op');
    expect(partners.map((p) => p.name)).toEqual(['Ohne Org', 'Partner Informatik AG']);
  });
});
