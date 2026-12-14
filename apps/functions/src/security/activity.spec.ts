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
});
