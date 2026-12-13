import { describe, expect, it } from 'vitest';

import { Seat, TRUMP_MODES, nextSeat, partnerOf } from './schieber.cards';
import { SchieberRuleError, SchieberState, apply, createSchieber, schieberHandScores, schieberTotals } from './schieber.engine';
import { legalCards } from './schieber.rules';

/** Plays the current hand with the first legal card everywhere until the hand (or game) ends. */
function playOut(s: SchieberState): SchieberState {
  while (s.phase === 'play') {
    const card = legalCards(s.hands[s.turn], s.trick, s.trump!)[0];
    s = apply(s, { type: 'playCard', seat: s.turn, card });
  }
  return s;
}

function choose(s: SchieberState, trump = s.trump ?? 'obenabe'): SchieberState {
  return apply(s, { type: 'chooseTrump', seat: s.announcer, trump });
}

describe('trump choice', () => {
  it('starts with the announcer to choose', () => {
    const s = createSchieber(7);
    expect(s.phase).toBe('trump');
    expect(s.turn).toBe(s.announcer);
  });

  it('hands the choice to the partner after a push', () => {
    let s = createSchieber(7);
    s = apply(s, { type: 'push', seat: s.announcer });
    expect(s.turn).toBe(partnerOf(s.announcer));
    s = apply(s, { type: 'chooseTrump', seat: partnerOf(s.announcer), trump: 'rosen' });
    expect(s.trumpMaker).toBe(partnerOf(s.announcer));
    expect(s.phase).toBe('play');
    expect(s.turn).toBe(s.announcer);
  });

  it('refuses a second push', () => {
    let s = createSchieber(7);
    s = apply(s, { type: 'push', seat: s.announcer });
    expect(() => apply(s, { type: 'push', seat: partnerOf(s.announcer) })).toThrow(SchieberRuleError);
  });

  it('refuses a choice from the wrong seat', () => {
    const s = createSchieber(7);
    expect(() => apply(s, { type: 'chooseTrump', seat: nextSeat(s.announcer), trump: 'rosen' })).toThrow(SchieberRuleError);
  });
});

describe('playing cards', () => {
  it('refuses a card out of turn', () => {
    const s = choose(createSchieber(3));
    const other = nextSeat(s.turn);
    expect(() => apply(s, { type: 'playCard', seat: other, card: s.hands[other][0] })).toThrow(SchieberRuleError);
  });

  it('refuses an illegal card', () => {
    let s = choose(createSchieber(3), 'obenabe');
    s = apply(s, { type: 'playCard', seat: s.turn, card: s.hands[s.turn][0] });
    const lead = s.trick[0].card.suit;
    const hand = s.hands[s.turn];
    const off = hand.find(c => c.suit !== lead);
    if (hand.some(c => c.suit === lead) && off) {
      expect(() => apply(s, { type: 'playCard', seat: s.turn, card: off })).toThrow(SchieberRuleError);
    }
  });

  it('gives the trick to its winner, who leads next', () => {
    let s = choose(createSchieber(11), 'rosen');
    for (let i = 0; i < 4; i++) s = apply(s, { type: 'playCard', seat: s.turn, card: legalCards(s.hands[s.turn], s.trick, 'rosen')[0] });
    expect(s.trick).toHaveLength(0);
    expect(s.lastTrick).toHaveLength(4);
    expect(s.tricksWon.a + s.tricksWon.b).toBe(1);
  });
});

describe('a whole hand', () => {
  it('shares out 157 card points, or ends in a Match', () => {
    for (const trump of TRUMP_MODES) {
      const s = playOut(choose(createSchieber(21), trump));
      const r = s.results[0];
      if (r.matchSide) expect(r.cardPoints[r.matchSide]).toBe(157);
      else expect(r.cardPoints.a + r.cardPoints.b).toBe(157);
      expect(s.phase).toBe('handDone');
    }
  });

  it('records a Match when one side takes every trick', () => {
    // search seeds for a hand that ends 9–0 with first-legal play
    for (let seed = 0; seed < 3000; seed++) {
      const s = playOut(choose(createSchieber(seed), 'eicheln'));
      if (s.tricksWon.a === 9 || s.tricksWon.b === 9) {
        const side = s.tricksWon.a === 9 ? 'a' : 'b';
        expect(s.results[0].matchSide).toBe(side);
        // Eicheln counts ×1: the Match side gets 257 (last trick included), the other side no card points
        const r = s.results[0];
        const other = side === 'a' ? 'b' : 'a';
        const extras = (x: 'a' | 'b') => r.weis[x] + (r.stoeckSide === x ? 20 : 0);
        const totals = schieberTotals(s);
        expect(totals[side]).toBe(257 + extras(side));
        expect(totals[other]).toBe(extras(other));
        return;
      }
    }
    throw new Error('no Match found in 3000 seeds');
  });

  it('credits Stöck to the side holding König and Ober of trump', () => {
    for (let seed = 0; seed < 500; seed++) {
      const start = createSchieber(seed);
      const holder = ([0, 1, 2, 3] as Seat[]).find(p => start.hands[p].some(c => c.suit === 'rosen' && c.rank === 13) && start.hands[p].some(c => c.suit === 'rosen' && c.rank === 12));
      if (holder === undefined) continue;
      const s = playOut(choose(start, 'rosen'));
      expect(s.results[0].stoeckSide).toBe(holder % 2 === 0 ? 'a' : 'b');
      return;
    }
    throw new Error('no Stöck hand found');
  });

  it('rotates the announcer to the next seat', () => {
    let s = playOut(choose(createSchieber(5)));
    const first = s.announcer;
    s = apply(s, { type: 'nextHand' });
    expect(s.announcer).toBe(nextSeat(first));
    expect(s.phase).toBe('trump');
    expect(s.hands.every(h => h.length === 9)).toBe(true);
  });
});

describe('whole games', () => {
  it('always ends with a winner and never breaks a rule', () => {
    for (let seed = 1; seed <= 200; seed++) {
      let s = createSchieber(seed);
      let hands = 0;
      while (s.phase !== 'gameDone') {
        if (s.phase === 'handDone') s = apply(s, { type: 'nextHand' });
        s = playOut(choose(s, TRUMP_MODES[(seed + hands) % TRUMP_MODES.length]));
        hands++;
        expect(hands).toBeLessThan(40);
      }
      expect(s.winner).not.toBeNull();
      const t = schieberTotals(s);
      expect(Math.max(t.a, t.b)).toBeGreaterThanOrEqual(1000);
    }
  });
});

describe('schieberHandScores', () => {
  it('lists every completed hand with its trump, trump side and points summing to the totals', () => {
    let s = createSchieber(11);
    const made: { trump: string; side: 'a' | 'b' }[] = [];
    for (let i = 0; i < 3; i++) {
      if (s.phase === 'handDone') s = apply(s, { type: 'nextHand' });
      const trump = TRUMP_MODES[i];
      made.push({ trump, side: s.announcer % 2 === 0 ? 'a' : 'b' });
      s = playOut(choose(s, trump));
    }
    const scores = schieberHandScores(s);
    expect(scores.map(h => ({ trump: h.trump, side: h.trumpSide }))).toEqual(made);
    const t = schieberTotals(s);
    expect(scores.reduce((sum, h) => sum + h.points.a, 0)).toBe(t.a);
    expect(scores.reduce((sum, h) => sum + h.points.b, 0)).toBe(t.b);
  });

  it('is empty before the first hand is done', () => {
    expect(schieberHandScores(createSchieber(3))).toEqual([]);
  });
});
