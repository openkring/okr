import { describe, expect, it } from 'vitest';

import { cardId, deal, nextSeat, partnerOf, sideOf, sortHand } from './schieber.cards';

describe('deal', () => {
  it('gives four hands of nine distinct cards', () => {
    const hands = deal(42);
    expect(hands).toHaveLength(4);
    hands.forEach(h => expect(h).toHaveLength(9));
    expect(new Set(hands.flat().map(cardId)).size).toBe(36);
  });

  it('is repeatable for the same seed', () => {
    expect(deal(42)).toEqual(deal(42));
  });

  it('differs between seeds', () => {
    expect(deal(1)).not.toEqual(deal(2));
  });
});

describe('seats', () => {
  it('maps seats to sides and neighbours', () => {
    expect(sideOf(0)).toBe('a');
    expect(sideOf(2)).toBe('a');
    expect(sideOf(3)).toBe('b');
    expect(nextSeat(3)).toBe(0);
    expect(partnerOf(1)).toBe(3);
  });
});

describe('sortHand', () => {
  it('puts the trump suit first, highest rank first', () => {
    const sorted = sortHand([{ suit: 'rosen', rank: 6 }, { suit: 'eicheln', rank: 14 }, { suit: 'eicheln', rank: 7 }], 'eicheln');
    expect(sorted.map(cardId)).toEqual(['eicheln-14', 'eicheln-7', 'rosen-6']);
  });
});
