import { describe, expect, it } from 'vitest';

import { Card, Rank, Suit } from './schieber.cards';
import { Weis, bestWeisSide, findWeis, hasStoeck } from './schieber.weis';

const c = (suit: Suit, rank: Rank): Card => ({ suit, rank });

const seq = (suit: Suit, length: number, top: Rank, points: number): Weis => ({ kind: 'sequence', points, length, top, suit });

describe('findWeis', () => {
  it('finds a three-card sequence worth 20', () => {
    expect(findWeis([c('rosen', 6), c('rosen', 7), c('rosen', 8), c('eicheln', 14)])).toEqual([seq('rosen', 3, 8, 20)]);
  });

  it('counts a five-card run once, as 100', () => {
    const hand = [c('rosen', 9), c('rosen', 10), c('rosen', 11), c('rosen', 12), c('rosen', 13)];
    expect(findWeis(hand)).toEqual([seq('rosen', 5, 13, 100)]);
  });

  it('counts four Under as 200 and lets an Under count in a sequence too', () => {
    const hand = [c('rosen', 11), c('eicheln', 11), c('schellen', 11), c('schilten', 11), c('rosen', 12), c('rosen', 13)];
    const weis = findWeis(hand);
    expect(weis).toContainEqual({ kind: 'four', points: 200, length: 4, top: 11 });
    expect(weis).toContainEqual(seq('rosen', 3, 13, 20));
    expect(weis).toHaveLength(2);
  });

  it('values four 9s 150 and four Asse 100', () => {
    const nines = [c('rosen', 9), c('eicheln', 9), c('schellen', 9), c('schilten', 9)];
    expect(findWeis(nines)).toEqual([{ kind: 'four', points: 150, length: 4, top: 9 }]);
    const asse = [c('rosen', 14), c('eicheln', 14), c('schellen', 14), c('schilten', 14)];
    expect(findWeis(asse)).toEqual([{ kind: 'four', points: 100, length: 4, top: 14 }]);
  });

  it('ignores four 7s', () => {
    expect(findWeis([c('rosen', 7), c('eicheln', 7), c('schellen', 7), c('schilten', 7)])).toEqual([]);
  });
});

describe('bestWeisSide', () => {
  it('gives the Weis to the side with the highest single Weis', () => {
    expect(bestWeisSide([
      { seat: 0, weis: [seq('rosen', 3, 8, 20)] },
      { seat: 1, weis: [seq('eicheln', 4, 9, 50)] },
    ], 'schellen', 0)).toBe('b');
  });

  it('prefers a trump sequence over an equal one', () => {
    expect(bestWeisSide([
      { seat: 0, weis: [seq('rosen', 4, 9, 50)] },
      { seat: 1, weis: [seq('eicheln', 4, 9, 50)] },
    ], 'eicheln', 0)).toBe('b');
  });

  it('settles a full tie by play order from the first seat', () => {
    const declared = [
      { seat: 0 as const, weis: [seq('rosen', 4, 9, 50)] },
      { seat: 3 as const, weis: [seq('eicheln', 4, 9, 50)] },
    ];
    expect(bestWeisSide(declared, 'obenabe', 0)).toBe('a');
    expect(bestWeisSide(declared, 'obenabe', 3)).toBe('b');
  });

  it('lets the lower sequence win in undenufe', () => {
    expect(bestWeisSide([
      { seat: 0, weis: [seq('rosen', 3, 13, 20)] },
      { seat: 1, weis: [seq('eicheln', 3, 8, 20)] },
    ], 'undenufe', 0)).toBe('b');
  });

  it('is null when nobody has a Weis', () => {
    expect(bestWeisSide([{ seat: 0, weis: [] }], 'rosen', 0)).toBeNull();
  });
});

describe('hasStoeck', () => {
  it('needs König and Ober of the trump suit', () => {
    expect(hasStoeck([c('rosen', 12), c('rosen', 13)], 'rosen')).toBe(true);
    expect(hasStoeck([c('rosen', 12), c('rosen', 13)], 'eicheln')).toBe(false);
    expect(hasStoeck([c('rosen', 12), c('rosen', 13)], 'obenabe')).toBe(false);
  });
});
