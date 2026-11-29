import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  listings: {} as Record<string, Record<string, unknown>>,
  boards: {} as Record<string, Record<string, unknown>>,
  updates: [] as { id: string; data: Record<string, unknown> }[],
  pushes: [] as { personKeys: string[]; payload: { title: string; url: string; tenantId: string } }[],
  stateFilter: undefined as unknown,
}));

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    collection: (name: string) => ({
      where: (_field: string, _op: string, value: unknown) => ({
        get: async () => {
          state.stateFilter = value;
          const docs = Object.entries(state.listings)
            .filter(([, data]) => (value as string[]).includes(data['state'] as string))
            .map(([id, data]) => ({
              id,
              data: () => data,
              ref: { update: async (patch: Record<string, unknown>) => { state.updates.push({ id, data: patch }); } },
            }));
          return { docs, size: docs.length };
        },
      }),
      doc: (id: string) => ({
        get: async () => {
          const data = name === 'marketplace-boards' ? state.boards[id] : undefined;
          return { id, exists: data !== undefined, data: () => data };
        },
      }),
    }),
  }),
}));

vi.mock('../srv/push', () => ({
  pushToPersons: async (personKeys: string[], payload: { title: string; url: string; tenantId: string }) => {
    state.pushes.push({ personKeys, payload });
    return { recipients: 1, sent: 1, failed: 0 };
  },
}));

import { CLOSED_TITLE, expiryDay, REMIND_TITLE, runMarketplaceExpiry } from './expiry';

const listing = (extra: Record<string, unknown>) => ({
  tenants: ['scs'], boardKey: 'b1', state: 'open', authorKey: 'P1', title: 'Skiff', availableUntil: '', openedAt: '', isArchived: false, ...extra,
});

// the 03:15 Zurich slot after 2026-11-30 — the day that just ended is 2026-11-30
const NOW = new Date('2026-12-01T02:15:00Z');

describe('runMarketplaceExpiry', () => {
  beforeEach(() => {
    state.listings = {};
    state.boards = { b1: { owner: 'tenant.scs', maxDurationDays: 0, tenants: ['scs'] } };
    state.updates = [];
    state.pushes = [];
  });

  it('closes a listing at its end date and pushes once to the author', async () => {
    state.listings = { L1: listing({ availableUntil: '20261130' }) };
    const result = await runMarketplaceExpiry(NOW);

    expect(state.stateFilter).toEqual(['open', 'reserved']);
    expect(result).toEqual({ reminded: 0, closed: 1, failed: 0 });
    expect(state.updates).toEqual([{ id: 'L1', data: { state: 'closed', closedAt: '20261201031500' } }]);
    expect(state.pushes).toHaveLength(1);
    expect(state.pushes[0].personKeys).toEqual(['P1']);
    expect(state.pushes[0].payload.title).toBe(CLOSED_TITLE);
    expect(state.pushes[0].payload.tenantId).toBe('scs');
    expect(state.pushes[0].payload.url).toBe('/private/marketplace/b1/L1');
  });

  it('reminds 7 days before the end without changing the listing', async () => {
    state.listings = { L2: listing({ availableUntil: '20261207' }) };
    const result = await runMarketplaceExpiry(NOW);

    expect(result).toEqual({ reminded: 1, closed: 0, failed: 0 });
    expect(state.updates).toEqual([]);
    expect(state.pushes.map((p) => p.payload.title)).toEqual([REMIND_TITLE]);
  });

  it('leaves archived listings, listings without a board and listings not yet due alone', async () => {
    state.listings = {
      A: listing({ availableUntil: '20261130', isArchived: true }),
      B: listing({ availableUntil: '20261130', boardKey: 'missing' }),
      C: listing({ availableUntil: '20261231' }),
      D: listing({ availableUntil: '20261130', state: 'closed' }),
    };
    const result = await runMarketplaceExpiry(NOW);

    expect(result).toEqual({ reminded: 0, closed: 0, failed: 0 });
    expect(state.updates).toEqual([]);
    expect(state.pushes).toEqual([]);
  });

  it('counts a listing with a malformed date as failed and goes on', async () => {
    state.listings = { BAD: listing({ openedAt: 'garbage!', availableUntil: '' }), OK: listing({ availableUntil: '20261130' }) };
    state.boards['b1']['maxDurationDays'] = 90;
    const result = await runMarketplaceExpiry(NOW);

    expect(result.closed).toBe(1);
    expect(result.failed).toBe(1);
    expect(state.updates.map((u) => u.id)).toEqual(['OK']);
  });

  it('keeps a listing up on its availableUntil day and closes it in the following night (ruling F13)', async () => {
    state.listings = { L3: listing({ availableUntil: '20261210' }) };
    const onTheDay = await runMarketplaceExpiry(new Date('2026-12-10T02:15:00Z')); // 10.12. 03:15 Zurich
    expect(onTheDay.closed).toBe(0);
    expect(state.updates).toEqual([]);

    const nextNight = await runMarketplaceExpiry(new Date('2026-12-11T02:15:00Z')); // 11.12. 03:15 Zurich
    expect(nextNight.closed).toBe(1);
    expect(state.updates.map((u) => u.id)).toEqual(['L3']);
  });
});

describe('expiryDay', () => {
  it('is the Zurich date of the day that just ended', () => {
    expect(expiryDay(new Date('2026-12-10T02:15:00Z'))).toBe('20261209');
    expect(expiryDay(new Date('2026-03-29T01:15:00Z'))).toBe('20260328'); // 03:15 CEST on the DST switch day
  });
});
