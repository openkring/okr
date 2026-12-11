import { describe, expect, it } from 'vitest';

import { Card, Rank, Seat, Suit, cardId } from './schieber.cards';
import { SeatView, computerCard, computerTrump, viewFor } from './schieber.ai';
import { SchieberState, apply, createSchieber, trumpChooser } from './schieber.engine';
import { legalCards } from './schieber.rules';

const c = (suit: Suit, rank: Rank): Card => ({ suit, rank });
const view = (over: Partial<SeatView>): SeatView => ({
  seat: 0, hand: [], announcer: 0, pushed: false, trump: null, trick: [], played: [], cardPoints: { a: 0, b: 0 }, ...over,
});

const STRONG: Card[] = [c('eicheln', 11), c('eicheln', 9), c('eicheln', 14), c('eicheln', 13), c('eicheln', 10), c('rosen', 14), c('rosen', 7), c('schellen', 6), c('schilten', 8)];
const WEAK: Card[] = [c('schellen', 7), c('rosen', 8), c('eicheln', 7), c('schilten', 9), c('rosen', 9), c('eicheln', 8), c('schellen', 10), c('schilten', 7), c('rosen', 12)];

describe('computerTrump', () => {
  it('chooses the suit of a strong trump hand', () => {
    expect(computerTrump(view({ hand: STRONG }))).toEqual({ type: 'chooseTrump', seat: 0, trump: 'eicheln' });
  });

  it('pushes a weak hand as announcer', () => {
    expect(computerTrump(view({ hand: WEAK }))).toEqual({ type: 'push', seat: 0 });
  });

  it('still chooses with a weak hand once pushed to', () => {
    const a = computerTrump(view({ seat: 2, hand: WEAK, pushed: true }));
    expect(a.type).toBe('chooseTrump');
  });
});

describe('computerCard', () => {
  it('smears points onto a trick the partner already holds', () => {
    const v = view({
      seat: 3, trump: 'eicheln', hand: [c('rosen', 10), c('rosen', 8), c('schellen', 6)],
      trick: [{ seat: 0, card: c('rosen', 6) }, { seat: 1, card: c('rosen', 14) }, { seat: 2, card: c('rosen', 7) }],
    });
    expect(cardId(computerCard(v))).toBe('rosen-10');
  });

  it('takes the trick as last player with the highest card of the suit', () => {
    const v = view({
      seat: 3, trump: 'eicheln', hand: [c('rosen', 14), c('rosen', 7)],
      trick: [{ seat: 0, card: c('rosen', 13) }, { seat: 1, card: c('rosen', 6) }, { seat: 2, card: c('rosen', 12) }],
    });
    expect(cardId(computerCard(v))).toBe('rosen-14');
  });
});

/** Runs one game; seats of side `a` use the computer, side `b` the computer too or the first legal card. */
function runGame(seed: number, sideBSmart: boolean): SchieberState {
  let s = createSchieber(seed, { id: 'x' });
  const smart = (seat: Seat) => seat % 2 === 0 || sideBSmart;
  while (s.phase !== 'gameDone') {
    if (s.phase === 'handDone') s = apply(s, { type: 'nextHand' });
    else if (s.phase === 'trump') {
      const seat = trumpChooser(s);
      s = apply(s, smart(seat) ? computerTrump(viewFor(s, seat)) : { type: 'chooseTrump', seat, trump: 'obenabe' });
    } else {
      const seat = s.turn;
      const card = smart(seat) ? computerCard(viewFor(s, seat)) : legalCards(s.hands[seat], s.trick, s.trump!)[0];
      s = apply(s, { type: 'playCard', seat, card });
    }
  }
  return s;
}

describe('computer games', () => {
  it('never breaks a rule over 300 games', () => {
    for (let seed = 1; seed <= 300; seed++) expect(runGame(seed, true).winner).not.toBeNull();
  });

  it('beats a side that plays the first legal card', () => {
    let wins = 0;
    for (let seed = 1; seed <= 100; seed++) if (runGame(seed, false).winner === 'a') wins++;
    expect(wins).toBeGreaterThan(60);
  });
});
