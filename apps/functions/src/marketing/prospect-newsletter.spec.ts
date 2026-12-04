import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { fakeDb, Store } from '../credit/testing/credit-fake-db';
import { deleteProspectSignups, endProspectSubscriptions } from './prospect-newsletter';

const T = 'kring';
let store: Store;

beforeEach(() => {
  store = {
    'persons/p1': { firstName: 'Anna', lastName: 'Muster', tenants: [T] },
    'newsletterSubscriptions/a': { tenants: [T], personKey: 'p1', groupKey: 'nl1', prospectKey: 'pr1', dateOfExit: '', isArchived: false },
    'newsletterSubscriptions/b': { tenants: [T], personKey: 'p1', groupKey: 'nl2', prospectKey: 'pr1', dateOfExit: '', isArchived: false },
    'newsletterSubscriptions/gone': { tenants: [T], personKey: 'p1', groupKey: 'nl3', prospectKey: 'pr1', dateOfExit: '20260101', isArchived: false },
    'newsletterSubscriptions/other': { tenants: [T], personKey: 'p2', groupKey: 'nl1', prospectKey: 'pr2', dateOfExit: '', isArchived: false },
    'newsletterSubscriptions/legacy': { tenants: [T], personKey: 'p1', groupKey: 'nl4', dateOfExit: '', isArchived: false },
    'newsletterSubscriptions/foreign': { tenants: ['x'], personKey: 'p1', groupKey: 'nl1', prospectKey: 'pr1', dateOfExit: '', isArchived: false },
    'newsletterSignups/s1': { tenants: [T], groupKey: 'nl1', email: 'anna@x.ch', state: 'pending', prospectKey: 'pr1' },
    'newsletterSignups/s2': { tenants: [T], groupKey: 'nl2', email: 'anna@x.ch', state: 'pending', prospectKey: 'pr1' },
    'newsletterSignups/sOther': { tenants: [T], groupKey: 'nl1', email: 'bea@x.ch', state: 'pending', prospectKey: 'pr2' },
    'newsletterSignups/sForm': { tenants: [T], groupKey: 'nl1', email: 'anna@x.ch', state: 'pending' },
    'newsletterSignups/sForeign': { tenants: ['x'], groupKey: 'nl1', email: 'anna@x.ch', state: 'pending', prospectKey: 'pr1' },
  };
});

describe('endProspectSubscriptions', () => {
  it("ends only this prospect's active subscriptions of the tenant and returns the count", async () => {
    expect(await endProspectSubscriptions(fakeDb(store), T, 'pr1', '20261204')).toBe(2);
    expect(store['newsletterSubscriptions/a']['dateOfExit']).toBe('20261204');
    expect(store['newsletterSubscriptions/b']['dateOfExit']).toBe('20261204');
    expect(store['newsletterSubscriptions/gone']['dateOfExit']).toBe('20260101');
    expect(store['newsletterSubscriptions/other']['dateOfExit']).toBe('');
    expect(store['newsletterSubscriptions/legacy']['dateOfExit']).toBe('');
    expect(store['newsletterSubscriptions/foreign']['dateOfExit']).toBe('');
  });

  it('leaves the person alone', async () => {
    const before = JSON.stringify(store['persons/p1']);
    await endProspectSubscriptions(fakeDb(store), T, 'pr1', '20261204');
    expect(JSON.stringify(store['persons/p1'])).toBe(before);
    expect(store['persons/p1']).toBeDefined();
  });

  it('is idempotent and a no-op without a key', async () => {
    const db = fakeDb(store);
    expect(await endProspectSubscriptions(db, T, 'pr1', '20261204')).toBe(2);
    expect(await endProspectSubscriptions(db, T, 'pr1', '20261205')).toBe(0);
    expect(await endProspectSubscriptions(db, T, '', '20261205')).toBe(0);
    expect(store['newsletterSubscriptions/legacy']['dateOfExit']).toBe('');
  });
});

describe('deleteProspectSignups (spec 1.192 §9: revoke drops the pending invitation)', () => {
  it("deletes only this prospect's pending sign-ups of the tenant and returns the count", async () => {
    expect(await deleteProspectSignups(fakeDb(store), T, 'pr1')).toBe(2);
    expect(store['newsletterSignups/s1']).toBeUndefined();
    expect(store['newsletterSignups/s2']).toBeUndefined();
    expect(store['newsletterSignups/sOther']).toBeDefined();
    expect(store['newsletterSignups/sForm']).toBeDefined();
    expect(store['newsletterSignups/sForeign']).toBeDefined();
  });

  it('is idempotent and a no-op without a key', async () => {
    const db = fakeDb(store);
    expect(await deleteProspectSignups(db, T, 'pr1')).toBe(2);
    expect(await deleteProspectSignups(db, T, 'pr1')).toBe(0);
    expect(await deleteProspectSignups(db, T, '')).toBe(0);
    expect(store['newsletterSignups/sForm']).toBeDefined();
  });
});
