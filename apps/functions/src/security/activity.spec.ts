import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityActivityCollection } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => dbRef.current }));

import { recordActivity } from './activity';

let db: FakeFirestore;
beforeEach(() => { db = new FakeFirestore(); dbRef.current = db; });

describe('recordActivity', () => {
  it('writes a full activity doc with defaults, without okey, and returns its key', async () => {
    const key = await recordActivity({ type: 'signIn', tenants: ['scs'], uid: 'u1', ip: '1.2.3.4' });
    expect(db.ids(SecurityActivityCollection)).toEqual([key]);
    const doc = db.dump(`${SecurityActivityCollection}/${key}`) ?? {};
    expect(doc).not.toHaveProperty('okey');
    expect(doc).toMatchObject({ type: 'signIn', tenants: ['scs'], uid: 'u1', ip: '1.2.3.4', hold: false, isArchived: false, details: {} });
    expect(doc['at']).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it('keeps a given timestamp and drops undefined fields', async () => {
    const key = await recordActivity({ type: 'export', tenants: ['system'], at: '2026-12-14T10:00:00.000Z', uid: undefined });
    expect(db.dump(`${SecurityActivityCollection}/${key}`)).toMatchObject({ at: '2026-12-14T10:00:00.000Z', uid: '' });
  });

  it('files an activity without a tenant under system', async () => {
    const key = await recordActivity({ type: 'signIn', tenants: [] });
    expect(db.dump(`${SecurityActivityCollection}/${key}`)).toMatchObject({ tenants: ['system'] });
  });

  it('drops undefined values inside the map fields instead of failing the write', async () => {
    const key = await recordActivity({
      type: 'roleChange', tenants: ['scs'],
      details: { a: 'x', b: undefined as unknown as string },
      before: { roles: undefined as unknown as string }, after: { roles: 'admin' },
    });
    const doc = db.dump(`${SecurityActivityCollection}/${key}`) ?? {};
    expect(doc['details']).toEqual({ a: 'x' });
    expect(doc['before']).toEqual({});
    expect(doc['after']).toEqual({ roles: 'admin' });
  });

  it('creates the doc under a given id; an existing one gives an empty key and stays as it is', async () => {
    expect(await recordActivity({ type: 'signIn', tenants: ['scs'], uid: 'u1' }, 'log_1')).toBe('log_1');
    expect(await recordActivity({ type: 'signIn', tenants: ['scs'], uid: 'u2' }, 'log_1')).toBe('');
    expect(db.ids(SecurityActivityCollection)).toEqual(['log_1']);
    expect(db.dump(`${SecurityActivityCollection}/log_1`)).toMatchObject({ uid: 'u1' });
  });

  it('throws every other error of a create', async () => {
    const down = Object.assign(new Error('down'), { code: 14 });
    dbRef.current = { collection: () => ({ doc: () => ({ create: () => Promise.reject(down) }) }) };
    await expect(recordActivity({ type: 'signIn', tenants: ['scs'] }, 'log_1')).rejects.toBe(down);
  });
});

describe('FakeFirestore', () => {
  it('rejects a nested undefined like real Firestore', async () => {
    await expect(db.collection('x').doc('a').set({ details: { b: undefined } })).rejects.toThrow(/undefined/);
  });
});
