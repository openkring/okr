import { describe, expect, it } from 'vitest';

import { initialMarbles, Marble, Pos } from './kringdog.board';
import { Card, partnerOf, Rank, Seat } from './kringdog.cards';
import { apply, isLegal, KringDogState, legalPlays, newGame } from './kringdog.engine';

const ring = (i: number): Pos => ({ at: 'ring', i });
const home = (i: 0 | 1 | 2 | 3): Pos => ({ at: 'home', i });

/** All kennel, then overrides by `seat.n`. */
function board(over: Record<string, { pos: Pos; blocking?: boolean }> = {}): Marble[] {
  return initialMarbles().map(m => {
    const o = over[`${m.seat}.${m.n}`];
    return o ? { ...m, pos: o.pos, blocking: o.blocking ?? false } : m;
  });
}

let nextId = 1000;
const card = (rank: Rank): Card => ({ id: nextId++, rank, suit: rank === 'JOKER' ? null : 'S' });

/** A play-phase state with the given hands and board; seat `turn` is to play. */
function playState(hands: Card[][], marbles: Marble[] = initialMarbles(), turn: Seat = 1): KringDogState {
  return {
    seed: 7, deck: [], hands, marbles, dealer: 0, turn, round: 0, phase: 'play',
    given: [null, null, null, null], folded: [false, false, false, false], lastPlayed: null, winner: null,
  };
}

/** Every seat gives its first card. */
function exchangeAll(s: KringDogState): KringDogState {
  for (const seat of [0, 1, 2, 3] as const) s = apply(s, { type: 'exchange', seat, cardId: s.hands[seat][0].id });
  return s;
}

/** One action by whoever is due: give the first card, play the first legal move, or discard. */
function step(s: KringDogState): KringDogState {
  if (s.phase === 'exchange') return exchangeAll(s);
  const plays = legalPlays(s, s.turn);
  if (plays.length === 0) return apply(s, { type: 'discard', seat: s.turn });
  const p = plays[0];
  return apply(s, { type: 'play', seat: s.turn, cardId: p.cardId, as: p.as, move: p.moves[0] });
}

describe('kringdog engine', () => {
  it('newGame deals 6 cards each from a 110-card deck and starts with the exchange', () => {
    const s = newGame(42);
    expect(s.phase).toBe('exchange');
    expect(s.hands.map(h => h.length)).toEqual([6, 6, 6, 6]);
    expect(s.deck.length).toBe(110 - 24);
    expect(s.round).toBe(0);
    expect(s.dealer).toBe(0);
    expect(s.winner).toBeNull();
    expect(newGame(42)).toEqual(s);
    expect(newGame(43).hands).not.toEqual(s.hands);
  });

  it('after four exchanges each hand holds the partner’s card and play starts left of the dealer', () => {
    const s0 = newGame(5, 2);
    const given = s0.hands.map(h => h[0]);
    let s = s0;
    for (const seat of [0, 1, 2] as const) {
      s = apply(s, { type: 'exchange', seat, cardId: s.hands[seat][0].id });
      expect(s.phase).toBe('exchange');
    }
    expect(isLegal(s, { type: 'exchange', seat: 0, cardId: s.hands[0][1].id })).toBe(false);
    expect(isLegal(s, { type: 'exchange', seat: 3, cardId: s0.hands[0][1].id })).toBe(false);
    s = apply(s, { type: 'exchange', seat: 3, cardId: s.hands[3][0].id });
    expect(s.phase).toBe('play');
    expect(s.turn).toBe(3);
    expect(s.given).toEqual([null, null, null, null]);
    for (const seat of [0, 1, 2, 3] as const) {
      expect(s.hands[seat].length).toBe(6);
      expect(s.hands[seat]).toContainEqual(given[partnerOf(seat)]);
      expect(s.hands[seat]).not.toContainEqual(given[seat]);
    }
  });

  it('a play from the wrong seat or with an unheld card is illegal', () => {
    const ace = card('A');
    const s = playState([[card('2')], [ace], [card('3')], [card('5')]]);
    const move = { kind: 'out', marble: { seat: 1, n: 0 } } as const;
    expect(isLegal(s, { type: 'play', seat: 1, cardId: ace.id, as: 'A', move })).toBe(true);
    expect(isLegal(s, { type: 'play', seat: 0, cardId: ace.id, as: 'A', move })).toBe(false);
    expect(isLegal(s, { type: 'play', seat: 1, cardId: 9999, as: 'A', move })).toBe(false);
    expect(isLegal(s, { type: 'play', seat: 1, cardId: ace.id, as: 'K', move })).toBe(false);
    expect(() => apply(s, { type: 'play', seat: 0, cardId: ace.id, as: 'A', move })).toThrow('illegal action');
  });

  it('discard is illegal while a legal play exists', () => {
    const s = playState([[card('2')], [card('5'), card('K')], [card('3')], [card('5')]]);
    expect(legalPlays(s, 1).map(p => p.as)).toEqual(['K']);
    expect(isLegal(s, { type: 'discard', seat: 1 })).toBe(false);
    expect(legalPlays(s, 0)).toEqual([]);
    expect(isLegal(s, { type: 'discard', seat: 0 })).toBe(false); // not seat 0's turn
  });

  it('after a discard the seat is skipped until the round ends', () => {
    let s = playState([[card('A'), card('A')], [card('2'), card('3')], [card('A'), card('2')], [card('A'), card('A')]]);
    s = apply(s, { type: 'discard', seat: 1 });
    expect(s.hands[1]).toEqual([]);
    expect(s.folded[1]).toBe(true);
    const turns: Seat[] = [s.turn];
    while (s.round === 0) {
      s = step(s);
      if (s.round === 0) turns.push(s.turn);
    }
    expect(turns).toEqual([2, 3, 0, 2, 3, 0]);
    expect(s.folded).toEqual([false, false, false, false]);
    expect(s.phase).toBe('exchange');
  });

  it('round sizes go 6, 5, 4, 3, 2, 6 and the dealer rotates clockwise', () => {
    let s = newGame(11, 3);
    const sizes = [s.hands[0].length];
    const dealers = [s.dealer];
    const decks = [s.deck.length];
    while (s.round < 5) {
      const round = s.round;
      s = step(s);
      if (s.round !== round) {
        sizes.push(s.hands[0].length);
        dealers.push(s.dealer);
        decks.push(s.deck.length);
      }
    }
    expect(sizes).toEqual([6, 5, 4, 3, 2, 6]);
    expect(dealers).toEqual([3, 0, 1, 2, 3, 0]);
    expect(decks).toEqual([86, 66, 50, 38, 30, 86]);
  });

  it('a team with all eight marbles home wins and the game is over', () => {
    const ms = board({
      '0.0': { pos: ring(0) }, '0.1': { pos: home(1) }, '0.2': { pos: home(2) }, '0.3': { pos: home(3) },
      '2.0': { pos: home(0) }, '2.1': { pos: home(1) }, '2.2': { pos: home(2) }, '2.3': { pos: home(3) },
    });
    const ace = card('A');
    let s = playState([[ace, card('2')], [card('3')], [card('3')], [card('3')]], ms, 0);
    s = apply(s, { type: 'play', seat: 0, cardId: ace.id, as: 'A', move: { kind: 'step', marble: { seat: 0, n: 0 }, steps: 1, intoHome: true } });
    expect(s.phase).toBe('over');
    expect(s.winner).toBe(0);
    expect(legalPlays(s, s.turn)).toEqual([]);
    expect(isLegal(s, { type: 'discard', seat: s.turn })).toBe(false);
  });

  it('team 1 wins when seats 1 and 3 have all eight marbles home', () => {
    const ms = board({
      '1.0': { pos: ring(16) }, '1.1': { pos: home(1) }, '1.2': { pos: home(2) }, '1.3': { pos: home(3) },
      '3.0': { pos: home(0) }, '3.1': { pos: home(1) }, '3.2': { pos: home(2) }, '3.3': { pos: home(3) },
    });
    const ace = card('A');
    let s = playState([[card('3')], [ace, card('2')], [card('3')], [card('3')]], ms, 1);
    s = apply(s, { type: 'play', seat: 1, cardId: ace.id, as: 'A', move: { kind: 'step', marble: { seat: 1, n: 0 }, steps: 1, intoHome: true } });
    expect(s.phase).toBe('over');
    expect(s.winner).toBe(1);
  });

  it('a play naming an unknown rank is illegal', () => {
    const ace = card('A');
    const s = playState([[card('3')], [ace], [card('3')], [card('3')]], board(), 1);
    const move = { kind: 'out', marble: { seat: 1, n: 0 } } as const;
    expect(isLegal(s, { type: 'play', seat: 1, cardId: ace.id, as: 'Z' as Rank, move })).toBe(false);
    expect(isLegal(s, { type: 'play', seat: 1, cardId: ace.id, as: 'A', move })).toBe(true);
  });

  it('the Joker played as Ace brings a marble out', () => {
    const joker = card('JOKER');
    const s = playState([[card('2')], [joker], [card('3')], [card('5')]]);
    const plays = legalPlays(s, 1);
    expect(plays.map(p => p.as)).toEqual(['A', 'K']);
    const move = { kind: 'out', marble: { seat: 1, n: 0 } } as const;
    expect(isLegal(s, { type: 'play', seat: 1, cardId: joker.id, as: 'JOKER', move })).toBe(false);
    const next = apply(s, { type: 'play', seat: 1, cardId: joker.id, as: 'A', move });
    expect(next.marbles.find(m => m.seat === 1 && m.n === 0)!.pos).toEqual(ring(16));
    expect(next.lastPlayed).toEqual({ seat: 1, card: joker, as: 'A' });
    expect(next.hands[1]).toEqual([]);
  });

  it('a 7 accepts any legal parting of the seven steps, and only seven', () => {
    const seven = card('7');
    const ms = board({ '0.0': { pos: ring(5) }, '0.1': { pos: ring(30) } });
    const s = playState([[seven], [card('2')], [card('3')], [card('5')]], ms, 0);
    const part = (n: 0 | 1 | 2 | 3, steps: number, seat: Seat = 0) => ({ marble: { seat, n }, steps, intoHome: true });
    const play = (parts: ReturnType<typeof part>[]) =>
      ({ type: 'play', seat: 0, cardId: seven.id, as: '7', move: { kind: 'split', parts } }) as const;
    expect(legalPlays(s, 0)[0].moves.length).toBeGreaterThan(1);
    expect(isLegal(s, play([part(0, 3), part(1, 4)]))).toBe(true);
    expect(isLegal(s, play([part(1, 4), part(0, 3)]))).toBe(true);
    expect(isLegal(s, play([part(0, 3), part(1, 3)]))).toBe(false);
    expect(isLegal(s, play([part(0, 3), part(0, 4)]))).toBe(false);
    expect(isLegal(s, play([part(0, 3, 1), part(1, 4)]))).toBe(false);
    const stepAsSeven = { type: 'play', seat: 0, cardId: seven.id, as: '7', move: { kind: 'step', marble: { seat: 0, n: 0 }, steps: 7, intoHome: true } } as const;
    expect(isLegal(s, stepAsSeven)).toBe(false);
  });
});
