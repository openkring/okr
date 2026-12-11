import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({
  onRequest: (_o: unknown, h: unknown) => h,
  onCall: (_o: unknown, h: unknown) => h,
  HttpsError: class HttpsError extends Error { constructor(public code: string, m: string) { super(m); } },
}));
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'secret' }), projectID: { value: () => 'proj' } }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }));
vi.mock('../calendar/deliver', () => ({ brandOf: () => ({ appName: '' }), NO_TENANT_LINKS: {}, tenantLinks: async () => ({}) }));
vi.mock('../email/mailing-answer', () => ({ pageFrame: async () => undefined }));

import { fakeDb, Store } from '../credit/testing/credit-fake-db';
import { subscribeSignup } from './confirm';
import type { NewsletterSignupDoc } from './types';

const T = 'la21';
const NOW = new Date('2026-12-11T10:00:00Z');

const signup = (over: Partial<NewsletterSignupDoc> = {}): NewsletterSignupDoc => ({
  tenants: [T], groupKey: 'nl1', formKey: 'f1', firstName: 'Anna', lastName: 'Muster', email: 'anna@example.ch',
  city: '', createdAt: '20261211100000', expiresAt: '20261218100000', state: 'pending', ...over,
});
const gnl = (name: string, over: Record<string, unknown> = {}) => ({
  name, kind: 'newsletter', isArchived: false, tenants: [T], newsletterScope: 'public', parentModelType: 'group', parentName: name, ...over,
});

let store: Store;
const subs = () => Object.entries(store).filter(([p]) => p.startsWith('newsletterSubscriptions/')).map(([, d]) => d);
const run = async (s: NewsletterSignupDoc) => {
  store['newsletterSignups/s1'] = { ...s };
  const db = fakeDb(store);
  return subscribeSignup(db, db.collection('newsletterSignups').doc('s1') as never, s, T, 'Dorfnews', NOW);
};

beforeEach(() => {
  store = {
    'groups/nl1': { name: 'Dorfnews', kind: 'newsletter', isArchived: false, tenants: [T], newsletterScope: 'public', parentModelType: 'org', parentKey: T },
    'groups/chor-newsletter': gnl('Chor-News'),
    'groups/velo-newsletter': gnl('Velo-Post'),
    'groups/now-group-newsletter': gnl('Jetzt intern', { newsletterScope: 'group' }),
    'groups/gone-newsletter': gnl('Weg', { isArchived: true }),
  };
});

describe('subscribeSignup (spec 1.213 §5.7)', () => {
  it('creates one subscription per kept key and names every newsletter', async () => {
    const names = await run(signup({ extraGroupKeys: ['chor-newsletter', 'velo-newsletter'] }));
    expect(names).toEqual(['Dorfnews', 'Chor-News', 'Velo-Post']);
    expect(subs().map((s) => s['groupKey']).sort()).toEqual(['chor-newsletter', 'nl1', 'velo-newsletter']);
    // one person for all three
    expect(new Set(subs().map((s) => s['personKey'])).size).toBe(1);
    expect(subs().every((s) => s['source'] === 'form' && s['confirmedAt'] !== '')).toBe(true);
    expect(store['newsletterSignups/s1']).toMatchObject({ state: 'confirmed' });
  });

  it('is idempotent on a second click: no further subscription', async () => {
    const s = signup({ extraGroupKeys: ['chor-newsletter'] });
    await run(s);
    const before = subs().length;
    const db = fakeDb(store);
    const names = await subscribeSignup(db, db.collection('newsletterSignups').doc('s1') as never, s, T, 'Dorfnews', NOW);
    expect(subs()).toHaveLength(before);
    expect(names).toEqual(['Dorfnews', 'Chor-News']);
  });

  it('re-checks each extra key: one turned group-scope or archived since the signup is skipped', async () => {
    const names = await run(signup({ extraGroupKeys: ['chor-newsletter', 'now-group-newsletter', 'gone-newsletter', 'missing'] }));
    expect(names).toEqual(['Dorfnews', 'Chor-News']);
    expect(subs().map((s) => s['groupKey']).sort()).toEqual(['chor-newsletter', 'nl1']);
  });

  it('writes one admin-task set per signup: a differing name over the main and two extras gives one task', async () => {
    store['users/u1'] = { tenants: [T], roles: { memberAdmin: true }, personKey: 'adm' };
    store['persons/adm'] = { firstName: 'Mia', lastName: 'Admin', tenants: [T] };
    store['persons/p1'] = { firstName: 'Anne', lastName: 'Muster-Meier', tenants: [T] };
    store['addresses/a1'] = { addressChannel: 'email', email: 'anna@example.ch', parentKey: 'person.p1', tenants: [T], isFavorite: true, isArchived: false };
    await run(signup({ extraGroupKeys: ['chor-newsletter', 'velo-newsletter'] }));
    expect(subs()).toHaveLength(3);
    const tasks = Object.entries(store).filter(([p]) => p.startsWith('tasks/')).map(([, d]) => d);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ relatedKey: 'person.p1' });
  });

  it('an older signup without extraGroupKeys subscribes the fixed newsletter only', async () => {
    expect(await run(signup())).toEqual(['Dorfnews']);
    expect(subs()).toHaveLength(1);
  });
});
