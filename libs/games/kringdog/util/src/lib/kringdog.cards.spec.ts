import { describe, expect, it } from 'vitest';

import { createDeck, deal, partnerOf, shuffle, teamOf } from './kringdog.cards';

describe('kringdog cards', () => {
  it('createDeck has 110 cards: 6 jokers, 8 of every other rank, unique ids 0..109', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(110);
    expect(deck.filter(c => c.rank === 'JOKER')).toHaveLength(6);
    expect(deck.filter(c => c.rank === 'JOKER').every(c => c.suit === null)).toBe(true);
    const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
    for (const r of ranks) expect(deck.filter(c => c.rank === r)).toHaveLength(8);
    expect(new Set(deck.map(c => c.id)).size).toBe(110);
    expect(deck.map(c => c.id).sort((a, b) => a - b)).toEqual(Array.from({ length: 110 }, (_, i) => i));
  });

  it('shuffle is deterministic per seed and leaves the input untouched', () => {
    const deck = createDeck();
    const copy = [...deck];
    const a = shuffle(deck, 7);
    expect(deck).toEqual(copy);
    expect(shuffle(deck, 7)).toEqual(a);
    expect(shuffle(deck, 8)).not.toEqual(a);
    expect(a).toHaveLength(110);
    expect(new Set(a.map(c => c.id)).size).toBe(110);
  });

  it('deal gives four hands of the size and the rest', () => {
    const { hands, rest } = deal(createDeck(), 6, 1);
    expect(hands).toHaveLength(4);
    expect(hands.every(h => h.length === 6)).toBe(true);
    expect(rest).toHaveLength(86);
  });

  it('deal starts with firstSeat; hands are indexed by seat', () => {
    const deck = createDeck();
    const { hands } = deal(deck, 2, 1);
    expect(hands[1].map(c => c.id)).toEqual([0, 4]);
    expect(hands[2].map(c => c.id)).toEqual([1, 5]);
    expect(hands[0].map(c => c.id)).toEqual([3, 7]);
  });

  it('partners and teams', () => {
    expect(partnerOf(1)).toBe(3);
    expect(partnerOf(3)).toBe(1);
    expect(teamOf(2)).toBe(0);
    expect(teamOf(3)).toBe(1);
  });
});
