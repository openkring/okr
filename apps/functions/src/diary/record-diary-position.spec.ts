import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';

import { dueDiaryEntry, ownDiaryTenant, runDiaryDailyEntries } from './diary-daily-entry';
import { diaryPlaces, validateDiaryPositions } from './record-diary-position';

const today = '20270106';
const reading = { date: today, latitude: -51.7, longitude: -57.9 };
const source = {
  tenants: ['bka'], authorKey: 'u1', from: '', to: '', pulls: [],
  automation: { createEntry: true, entryTime: '06:00', addLocation: true, morningTime: '06:00', eveningTime: '22:00', timezone: 'Europe/Zurich' },
};
const now = new Date('2027-01-06T05:00:00Z');

describe('validateDiaryPositions', () => {
  it('keeps only the known fields and drops a malformed key', () => {
    expect(validateDiaryPositions({ readings: [{ ...reading, placeKey: 'a/b', extra: 1 } as never] }, today)).toEqual([reading]);
    expect(validateDiaryPositions({ readings: [{ ...reading, placeKey: 'gn-3435910' }] }, today)[0].placeKey).toBe('gn-3435910');
  });
  it.each([
    ['no readings', { readings: [] }],
    ['too many', { readings: Array(21).fill(reading) }],
    ['a month', { readings: [{ ...reading, date: '20270100' }] }],
    ['an old day', { readings: [{ ...reading, date: '20260101' }] }],
    ['a future day', { readings: [{ ...reading, date: '20270108' }] }],
    ['a wrong latitude', { readings: [{ ...reading, latitude: 91 }] }],
  ])('rejects %s', (_name, data) => {
    expect(() => validateDiaryPositions(data as never, today)).toThrow();
  });
});

describe('diaryPlaces', () => {
  it('offers own and shared places, never those of another tenant', () => {
    const places = diaryPlaces([
      { id: 'own', data: { tenants: ['bka'], name: 'Own' } },
      { id: 'shared', data: { tenants: ['system'], name: 'Shared' } },
      { id: 'foreign', data: { tenants: ['scs'], name: 'Foreign' } },
      { id: 'missing', data: undefined },
    ], 'bka');
    expect(places.map(p => p.okey)).toEqual(['own', 'shared']);
  });
});

describe('dueDiaryEntry', () => {
  it('opens a draft in the diary of the settings doc', () => {
    expect(dueDiaryEntry('u1', source, now)).toMatchObject({ okey: 'bka__u1__20270106', authorKey: 'u1', tenants: ['bka'], status: 'draft' });
  });
  it('ignores a settings doc that is not its owner’s, or has no automation', () => {
    expect(dueDiaryEntry('u2', source, now)).toBeUndefined();
    expect(dueDiaryEntry('u1', { ...source, automation: undefined }, now)).toBeUndefined();
  });
});

describe('ownDiaryTenant', () => {
  const db = (user: unknown) => ({ collection: () => ({ doc: () => ({ get: async () => ({ data: () => user }) }) }) }) as unknown as Firestore;
  it.each([
    ['a member', { tenants: ['scs', 'bka'] }, source, 'bka'],
    ['another tenant', { tenants: ['scs'] }, source, undefined],
    ['an archived user', { tenants: ['bka'], isArchived: true }, source, undefined],
    ['no user', undefined, source, undefined],
    ['somebody else’s settings', { tenants: ['bka'] }, { ...source, authorKey: 'u2' }, undefined],
    ['a tenant that is no text', { tenants: ['bka'] }, { ...source, tenants: [7] }, undefined],
  ])('%s', async (_name, user, settings, expected) => {
    expect(await ownDiaryTenant(db(user), 'u1', settings as never)).toBe(expected);
  });
});

describe('runDiaryDailyEntries', () => {
  const owner = { id: 'u1', data: () => source as unknown };
  function fakeDb(existing: string[], create = vi.fn(async () => undefined), docs = [owner], user: unknown = { tenants: ['bka'] }) {
    const db = {
      collection: (name: string) => name === 'diarySources' ? { where: () => ({ get: async () => ({ docs }) }) }
        : name === 'users' ? { doc: () => ({ get: async () => ({ data: () => user }) }) }
        : { doc: (id: string) => ({ get: async () => ({ exists: existing.includes(id) }), create }) },
    } as unknown as Firestore;
    return { db, create };
  }
  it('creates the missing entry without its okey', async () => {
    const { db, create } = fakeDb([]);
    await runDiaryDailyEntries(now, db);
    expect(create).toHaveBeenCalledTimes(1);
    const written = (create.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(written).toMatchObject({ date: '20270106', status: 'draft' });
    expect(written).not.toHaveProperty('okey');
  });
  it('leaves an existing entry alone', async () => {
    const { db, create } = fakeDb(['bka__u1__20270106']);
    await runDiaryDailyEntries(now, db);
    expect(create).not.toHaveBeenCalled();
  });
  it('writes nothing for a tenant the owner does not belong to', async () => {
    const { db, create } = fakeDb([], undefined, undefined, { tenants: ['scs'] });
    await runDiaryDailyEntries(now, db);
    expect(create).not.toHaveBeenCalled();
  });
  it('goes on after a malformed settings doc', async () => {
    const broken = { id: 'u0', data: () => ({ ...source, authorKey: 'u0', tenants: [{}], automation: { ...source.automation, timezone: 7 } }) };
    const unreadable = { id: 'u9', data: () => { throw new Error('broken'); } };
    const { db, create } = fakeDb([], undefined, [broken, unreadable, owner]);
    await runDiaryDailyEntries(now, db);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('accepts that the author was faster', async () => {
    const { db } = fakeDb([], vi.fn(async () => { throw Object.assign(new Error('exists'), { code: 6 }); }));
    await expect(runDiaryDailyEntries(now, db)).resolves.toBeUndefined();
  });
});
