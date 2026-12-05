import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => 'tok' }) }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn(async () => ({ recipients: 1, sent: 1, failed: 0 })) }));

import { getFirestore } from 'firebase-admin/firestore';
import { pushToPersons } from '../srv/push';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { uhuEntryFingerprint } from '@okr/social-uhu-util';
import { handleReviewUhuEntry } from './review';

const seed = (): Store => ({
  'users/op': { tenants: ['bka'], roles: { admin: true } },
  'users/mod': { tenants: ['scs'], personKey: 'modP', roles: { uhuModerator: true } },
  'users/tenantAdmin': { tenants: ['scs'], personKey: 'adm', roles: { admin: true } },
  'users/author': { tenants: ['scs'], personKey: 'authP' },
  'users/modAuthor': { tenants: ['scs'], personKey: 'modAuthP', roles: { uhuModerator: true } },
  'users/opAuthor': { tenants: ['bka'], personKey: 'opAuthP', roles: { admin: true } },
  'uhu-library/e1': { tenants: ['uhu'], state: 'review', title: 'Rudern lernen', authorPersonKey: 'authP', publishedAt: '', reviewNote: 'alt' },
  'uhu-library/e2': { tenants: ['uhu'], state: 'draft', title: 'Entwurf', authorPersonKey: 'authP' },
  'uhu-library/e4': { tenants: ['uhu'], state: 'review', title: 'Entfernt', authorPersonKey: 'authP', isArchived: true },
  'uhu-library/e5': { tenants: ['uhu'], state: 'review', title: 'Eigener', authorPersonKey: 'modAuthP' },
  'uhu-library/e6': { tenants: ['uhu'], state: 'review', title: 'Operator', authorPersonKey: 'opAuthP' },
  'uhu-library/e3': { tenants: ['uhu'], state: 'hidden', title: 'Versteckt', authorPersonKey: 'authP' },
});
let store: Store;
const fp = (key: string): Promise<string> => uhuEntryFingerprint((store[`uhu-library/${key}`] ?? {}) as never);
const review = (uid: string, data: Record<string, unknown>) => handleReviewUhuEntry({ auth: { uid }, data } as never);

async function refusal(p: Promise<unknown>): Promise<{ code: string }> {
  try { await p; } catch (e) { return { code: (e as { code: string }).code }; }
  throw new Error('expected a refusal');
}

describe('reviewUhuEntry', () => {
  beforeEach(() => {
    store = seed();
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    vi.mocked(pushToPersons).mockClear();
  });

  it('approves for a non-operator moderator: published, publishedAt set, note cleared, author pushed', async () => {
    expect(await review('mod', { key: 'e1', action: 'approve', fingerprint: await fp('e1') })).toEqual({ ok: true });
    expect(store['uhu-library/e1']['state']).toBe('published');
    expect(String(store['uhu-library/e1']['publishedAt'])).toMatch(/^\d{12,14}$/);
    expect(store['uhu-library/e1']['reviewNote']).toBe('');
    const call = vi.mocked(pushToPersons).mock.calls[0];
    expect(call[0]).toEqual(['authP']);
    expect(call[1]).toMatchObject({ type: 'uhu', tenantId: 'scs', title: 'Dein Beitrag ist freigegeben', url: '/private/uhu/library/e1' });
  });

  it('works for the operator too', async () => {
    expect(await review('op', { key: 'e1', action: 'approve', fingerprint: await fp('e1') })).toEqual({ ok: true });
    expect(store['uhu-library/e1']['state']).toBe('published');
  });

  it('rejects: back to draft with the note, no publishedAt change, author pushed', async () => {
    expect(await review('mod', { key: 'e1', action: 'reject', note: 'Bitte ergänze Bilder.' })).toEqual({ ok: true });
    expect(store['uhu-library/e1']).toMatchObject({ state: 'draft', reviewNote: 'Bitte ergänze Bilder.', publishedAt: '' });
    const call = vi.mocked(pushToPersons).mock.calls[0];
    expect(call[1].title).toBe('Dein Beitrag wurde zurückgegeben');
    expect(call[1].body).toContain('Bitte ergänze Bilder.');
  });

  it.each(['draft', 'hidden'])('refuses an entry that is not in review (%s)', async (state) => {
    const key = state === 'draft' ? 'e2' : 'e3';
    expect((await refusal(review('mod', { key, action: 'approve', fingerprint: await fp(key) }))).code).toBe('failed-precondition');
    expect(store[`uhu-library/${key}`]['state']).toBe(state);
    expect(pushToPersons).not.toHaveBeenCalled();
  });

  it('refuses a tenant admin, a plain author and an anonymous caller', async () => {
    expect((await refusal(review('tenantAdmin', { key: 'e1', action: 'approve', fingerprint: await fp('e1') }))).code).toBe('permission-denied');
    expect((await refusal(review('author', { key: 'e1', action: 'approve', fingerprint: await fp('e1') }))).code).toBe('permission-denied');
    expect((await refusal(handleReviewUhuEntry({ data: { key: 'e1', action: 'approve', fingerprint: await fp('e1') } } as never))).code).toBe('unauthenticated');
    expect(store['uhu-library/e1']['state']).toBe('review');
  });

  it('validates action, key and note length; an unknown entry is not-found', async () => {
    expect((await refusal(review('mod', { key: 'e1', action: 'publish' }))).code).toBe('invalid-argument');
    expect((await refusal(review('mod', { key: 'a/b', action: 'approve', fingerprint: await fp('a/b') }))).code).toBe('invalid-argument');
    expect((await refusal(review('mod', { key: 'e1', action: 'reject', note: 'x'.repeat(501) }))).code).toBe('invalid-argument');
    expect((await refusal(review('mod', { key: 'nope', action: 'approve', fingerprint: await fp('nope') }))).code).toBe('not-found');
  });

  it('a push failure does not fail the committed review', async () => {
    vi.mocked(pushToPersons).mockRejectedValueOnce(new Error('fcm down'));
    expect(await review('mod', { key: 'e1', action: 'approve', fingerprint: await fp('e1') })).toEqual({ ok: true });
    expect(store['uhu-library/e1']['state']).toBe('published');
  });

  it('refuses an archived entry in review (removed by its author): nothing is published, nobody is pushed', async () => {
    expect((await refusal(review('mod', { key: 'e4', action: 'approve', fingerprint: await fp('e4') }))).code).toBe('failed-precondition');
    expect((await refusal(review('mod', { key: 'e4', action: 'reject', note: 'x' }))).code).toBe('failed-precondition');
    expect(store['uhu-library/e4']['state']).toBe('review');
    expect(pushToPersons).not.toHaveBeenCalled();
  });

  describe('own entries (ruling R6)', () => {
    it('a volunteer moderator may neither approve nor return their own entry', async () => {
      expect((await refusal(review('modAuthor', { key: 'e5', action: 'approve', fingerprint: await fp('e5') }))).code).toBe('failed-precondition');
      expect((await refusal(review('modAuthor', { key: 'e5', action: 'reject', note: 'n' }))).code).toBe('failed-precondition');
      expect(store['uhu-library/e5']['state']).toBe('review');
      expect(pushToPersons).not.toHaveBeenCalled();
    });

    it('the operator may approve their own entry', async () => {
      expect(await review('opAuthor', { key: 'e6', action: 'approve', fingerprint: await fp('e6') })).toEqual({ ok: true });
      expect(store['uhu-library/e6']['state']).toBe('published');
    });

    it('another moderator may approve a moderator entry', async () => {
      expect(await review('mod', { key: 'e5', action: 'approve', fingerprint: await fp('e5') })).toEqual({ ok: true });
      expect(store['uhu-library/e5']['state']).toBe('published');
    });
  });

  describe('approves only the version the moderator read (fingerprint)', () => {
    it('refuses an entry whose content changed after the moderator read it, and leaves it in review', async () => {
      const seen = await fp('e1');
      store['uhu-library/e1'] = { ...store['uhu-library/e1'], body: '<p>ausgetauscht</p>' };
      expect((await refusal(review('mod', { key: 'e1', action: 'approve', fingerprint: seen }))).code).toBe('failed-precondition');
      expect(store['uhu-library/e1']['state']).toBe('review');
    });

    it('requires a fingerprint to approve, but not to return', async () => {
      expect((await refusal(review('mod', { key: 'e1', action: 'approve' }))).code).toBe('invalid-argument');
      expect((await refusal(review('mod', { key: 'e1', action: 'approve', fingerprint: 'x' }))).code).toBe('invalid-argument');
      expect(await review('mod', { key: 'e1', action: 'reject', note: 'Bitte kürzen' })).toEqual({ ok: true });
    });
  });
});
