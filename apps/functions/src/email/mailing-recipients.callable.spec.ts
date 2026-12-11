import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_o: unknown, h: unknown) => h,
  HttpsError: class HttpsError extends Error { constructor(public code: string, m: string) { super(m); } },
}));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => state.db }));
vi.mock('@okr/shared-util-functions', () => ({ checkAppCheckToken: vi.fn(), checkAuthentication: vi.fn() }));

import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { getMailingRecipients } from './mailing-recipients';

const T = 'scs';
type Callable = (r: unknown) => Promise<{ recipients: { personKey: string }[]; households: unknown[] }>;
const call = (uid: string, data: unknown) => (getMailingRecipients as unknown as Callable)({ auth: { uid }, data });
const ask = (uid: string, groupKey: string) => call(uid, { tenantId: T, personKeys: ['sub', 'nonsub'], groupKey });

let store: Store;

beforeEach(() => {
  store = {
    'users/ca': { roles: { contentAdmin: true }, tenants: [T], personKey: 'pc' },
    'users/ga': { roles: { registered: true }, tenants: [T], personKey: 'pa' },
    'users/mem': { roles: { registered: true }, tenants: [T], personKey: 'pm' },
    'groups/g1': { kind: 'group', tenants: [T], admins: [{ key: 'pa' }], memberKeys: ['pa', 'pm'], hasNewsletter: true },
    // a group newsletter with no admins of its own: g1's admin manages it (spec 1.213 §5.2)
    'groups/g1-newsletter': { kind: 'newsletter', newsletterScope: 'group', parentModelType: 'group', parentKey: 'g1', tenants: [T], admins: [], adminKeys: [], isArchived: false },
    'newsletterSubscriptions/s1': { personKey: 'sub', groupKey: 'g1-newsletter', tenants: [T], dateOfEntry: '20260101', dateOfExit: '', isArchived: false },
  };
  state.db = fakeDb(store);
});

describe('getMailingRecipients for a newsletter', () => {
  it('answers a contentAdmin, limited to the active subscribers', async () => {
    const r = await ask('ca', 'g1-newsletter');
    expect(r.recipients.map((x) => x.personKey)).toEqual(['sub']);
    expect(r.households).toEqual([]);
  });

  it('answers the parent group\'s admin who is not in the newsletter\'s admins[]', async () => {
    const r = await ask('ga', 'g1-newsletter');
    expect(r.recipients.map((x) => x.personKey)).toEqual(['sub']);
  });

  it('refuses a plain member', async () => {
    await expect(ask('mem', 'g1-newsletter')).rejects.toMatchObject({ code: 'permission-denied' });
  });
});
