import { describe, expect, it } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';

import { isShutOutEmail } from './guest-invite';

/** A Firestore with the links of one journal and address rows, archived ones included. */
function fakeDb(links: Record<string, unknown>[], addresses: { parentKey: string; email?: unknown; isArchived?: boolean }[]): Firestore {
  return {
    doc: () => ({ get: async () => ({ data: () => ({ links }) }) }),
    collection: () => ({
      where: (_field: string, _op: string, keys: string[]) => ({
        select: () => ({
          get: async () => {
            if (keys.length === 0 || keys.length > 30) throw new Error('in takes 1 to 30 values');
            return { docs: addresses.filter((a) => keys.includes(a.parentKey)).map((a) => ({ data: () => ({ email: a.email }) })) };
          },
        }),
      }),
    }),
  } as unknown as Firestore;
}

describe('isShutOutEmail', () => {
  const revokedAt = '2026-12-01T00:00:00.000Z';

  it('finds a removed guest whose address is archived, in any spelling', async () => {
    const db = fakeDb([{ personKey: 'anna', linkCode: 'a', revokedAt }], [{ parentKey: 'person.anna', email: ' Anna@Example.ch', isArchived: true }]);
    expect(await isShutOutEmail(db, 'j', 'anna@example.ch')).toBe(true);
    expect(await isShutOutEmail(db, 'j', 'ben@example.ch')).toBe(false);
  });

  it('leaves a guest with a working link alone', async () => {
    const db = fakeDb([{ personKey: 'anna', linkCode: 'a', revokedAt }, { personKey: 'anna', linkCode: 'b' }], [{ parentKey: 'person.anna', email: 'anna@example.ch' }]);
    expect(await isShutOutEmail(db, 'j', 'anna@example.ch')).toBe(false);
  });

  it('works without links and with more than 30 blocked guests', async () => {
    expect(await isShutOutEmail(fakeDb([], []), 'j', 'anna@example.ch')).toBe(false);
    const many = Array.from({ length: 65 }, (_, i) => ({ personKey: `p${i}`, linkCode: `c${i}`, revokedAt }));
    const db = fakeDb(many, [{ parentKey: 'person.p1' }, { parentKey: 'person.p64', email: 'last@example.ch' }]);
    expect(await isShutOutEmail(db, 'j', 'last@example.ch')).toBe(true);
  });
});
