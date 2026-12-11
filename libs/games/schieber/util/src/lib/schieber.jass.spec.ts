import { describe, expect, it } from 'vitest';

import { SchieberHandResult, gameWinner, toJassGame, toJassHand } from './schieber.jass';

const hand = (over: Partial<SchieberHandResult> = {}): SchieberHandResult => ({
  trumpMaker: 0, trump: 'eicheln', cardPoints: { a: 100, b: 57 }, weis: { a: 0, b: 0 }, ...over,
});

describe('toJassHand', () => {
  it('carries the multiplier of the trump', () => {
    expect(toJassHand(hand({ trump: 'schilten' })).multiplier).toBe(2);
    expect(toJassHand(hand({ trump: 'undenufe' })).multiplier).toBe(3);
  });

  it('maps Stöck, Match and the trump maker to Jasstafel fields', () => {
    const j = toJassHand(hand({ trumpMaker: 3, stoeckSide: 'b', matchSide: 'a', cardPoints: { a: 157, b: 0 } }));
    expect(j).toMatchObject({ trumpMakerIdx: 3, trump: '', stoeckSideId: 'b', matchSideId: 'a', cardPoints: { a: 157, b: 0 } });
  });
});

describe('toJassGame', () => {
  it('builds a Schieber game for Jasstafel', () => {
    const g = toJassGame('g1', [], [hand()], '20261211120000', '20261211130000');
    expect(g).toMatchObject({ id: 'g1', variant: 'schieber', startedAt: '20261211120000', finishedAt: '20261211130000' });
    expect(g.sides.map(s => s.id)).toEqual(['a', 'b']);
    expect(g.hands).toHaveLength(1);
  });
});

describe('gameWinner', () => {
  it('is null below the target', () => {
    expect(gameWinner([hand(), hand()])).toBeNull();
  });

  it('decides the deciding hand Stöck first, as Jasstafel does', () => {
    // a stands at 980 and b at 990; in the last hand b makes more card points, but a's Stöck comes first
    const before = hand({ cardPoints: { a: 980, b: 990 } });
    const deciding = hand({ cardPoints: { a: 10, b: 147 }, stoeckSide: 'a' });
    expect(gameWinner([before, deciding])).toBe('a');
  });
});
