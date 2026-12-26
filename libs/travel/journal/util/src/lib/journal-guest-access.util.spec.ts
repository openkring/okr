import { describe, expect, it } from 'vitest';
import { AvatarInfo } from '@okr/shared-models';

import { GuestAccessRow, guestAccessTotals } from './journal-guest-access.util';

const person = (key: string): AvatarInfo => ({ key, name1: key, name2: '', modelType: 'person', type: '', subType: '', label: '' });
const row = (key: string, extra: Partial<GuestAccessRow> = {}): GuestAccessRow => ({
  person: person(key), state: 'live', firstAt: '', lastAt: '', visits: 0, comments: 0, reactions: 0, ipCount: 0, addresses: [], ...extra,
});

describe('guestAccessTotals', () => {
  it('is all zero without rows', () => {
    expect(guestAccessTotals([])).toEqual({ guests: 0, opened: 0, visits: 0, comments: 0, reactions: 0 });
  });

  it('counts the guests, those with a visit, and sums visits, comments and reactions', () => {
    const rows = [row('anna', { visits: 3, comments: 2, reactions: 1 }), row('ben', { visits: 1, reactions: 4 }), row('cleo', { comments: 1 })];
    expect(guestAccessTotals(rows)).toEqual({ guests: 3, opened: 2, visits: 4, comments: 3, reactions: 5 });
  });
});
