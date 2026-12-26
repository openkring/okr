import { describe, expect, it, vi } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';

import { JournalGuestVisit, JournalVisitPlace } from '@okr/shared-models';

import { PlaceRecord, resolvePlaces, unlistedPeople } from './guest-access';

const BERN: JournalVisitPlace = { city: 'Bern', country: 'CH', latitude: 46.9, longitude: 7.4 };

function record(ip: string, place?: JournalVisitPlace, update = vi.fn(async () => undefined)) {
  const visit = { personKey: 'anna', ip, ...(place ? { place } : {}) } as JournalGuestVisit;
  return { visit, ref: { update } } satisfies PlaceRecord;
}

describe('resolvePlaces', () => {
  it('looks an address up once and stores it on each of its visits', async () => {
    const records = [record('203.0.113.7'), record('203.0.113.7')];
    const lookup = vi.fn(async () => BERN);
    const visits = await resolvePlaces(records, lookup);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(visits.map((v) => v.place)).toEqual([BERN, BERN]);
    for (const r of records) expect(r.ref.update).toHaveBeenCalledExactlyOnceWith({ place: BERN });
  });

  it('leaves a known place and a visit without an address alone', async () => {
    const records = [record('203.0.113.7', BERN), record('')];
    const lookup = vi.fn(async () => BERN);
    const visits = await resolvePlaces(records, lookup);
    expect(lookup).not.toHaveBeenCalled();
    expect(visits.map((v) => v.place)).toEqual([BERN, undefined]);
    for (const r of records) expect(r.ref.update).not.toHaveBeenCalled();
  });

  it('stores nothing while the database is not available', async () => {
    const records = [record('203.0.113.7')];
    const visits = await resolvePlaces(records, async () => undefined);
    expect(visits[0].place).toBeUndefined();
    expect(records[0].ref.update).not.toHaveBeenCalled();
  });

  it('stores an unknown place, so the address is not looked up again', async () => {
    const unknown = { city: '', country: '' };
    const records = [record('203.0.113.7'), record('203.0.113.7')];
    await resolvePlaces(records, async () => unknown);
    for (const r of records) expect(r.ref.update).toHaveBeenCalledExactlyOnceWith({ place: unknown });
  });

  it('answers with all places when a write fails, and warns without the address', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const failing = vi.fn(async () => { throw Object.assign(new Error('no entity 203.0.113.7'), { code: 5 }); });
    const records = [record('203.0.113.7', undefined, failing), record('203.0.113.7')];
    const visits = await resolvePlaces(records, async () => BERN);
    expect(visits.map((v) => v.place)).toEqual([BERN, BERN]);
    expect(records[1].ref.update).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('203.0.113.7');
    warn.mockRestore();
  });
});

describe('unlistedPeople', () => {
  const persons: Record<string, Record<string, unknown>> = {
    ben: { firstName: 'Ben', lastName: 'Muster', tenants: ['scs'], notes: 'private' },
    eve: { firstName: 'Eve', lastName: 'Other', tenants: ['gss'] },
  };
  const db = {
    collection: () => ({ doc: (id: string) => ({ id }) }),
    getAll: async (...args: { id?: string }[]) => args.filter((a) => a.id).map((a) => ({ id: a.id, data: () => persons[a.id as string] })),
  } as unknown as Firestore;

  it('names only persons of the tenant, with nothing but their names', async () => {
    const names = await unlistedPeople(db, ['ben', 'eve', 'gone', 'ben'], 'scs');
    expect([...names.values()]).toEqual([{ key: 'ben', name1: 'Ben', name2: 'Muster', modelType: 'person', type: '', subType: '', label: '' }]);
  });
});
