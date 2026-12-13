import { describe, expect, it } from 'vitest';

import { initialMarbles, Marble, Pos } from './kringdog.board';
import { chooseAction, chooseExchange } from './kringdog.ai';
import { Card, Rank, Seat } from './kringdog.cards';
import { apply, isLegal, KringDogState, newGame } from './kringdog.engine';

const ring = (i: number): Pos => ({ at: 'ring', i });

function board(over: Record<string, { pos: Pos; blocking?: boolean }> = {}): Marble[] {
  return initialMarbles().map(m => {
    const o = over[`${m.seat}.${m.n}`];
    return o ? { ...m, pos: o.pos, blocking: o.blocking ?? false } : m;
  });
}

let nextId = 5000;
const card = (rank: Rank): Card => ({ id: nextId++, rank, suit: rank === 'JOKER' ? null : 'S' });

function playState(hands: Card[][], marbles: Marble[], turn: Seat): KringDogState {
  return {
    seed: 7, deck: [], hands, marbles, dealer: 0, turn, round: 0, phase: 'play',
    given: [null, null, null, null], folded: [false, false, false, false], lastPlayed: null, winner: null,
  };
}

function exchangeState(hands: Card[][], marbles: Marble[]): KringDogState {
  return { ...playState(hands, marbles, 1), phase: 'exchange' };
}

describe('kringdog computer player', () => {
  it('plays every game to the end with legal actions only', () => {
    const games = 200;
    const started = Date.now();
    for (let g = 0; g < games; g++) {
      let s = newGame(1000 + g, (g % 4) as Seat);
      let actions = 0;
      while (s.phase !== 'over' && actions < 5000) {
        const seats: Seat[] = s.phase === 'exchange' ? ([0, 1, 2, 3] as Seat[]).filter(x => s.given[x] === null) : [s.turn];
        for (const seat of seats) {
          const a = chooseAction(s, seat);
          expect(isLegal(s, a)).toBe(true);
          s = apply(s, a);
          actions++;
        }
      }
      expect(s.phase).toBe('over');
      expect(s.winner).not.toBeNull();
    }
    // eslint-disable-next-line no-console
    console.info(`kringdog ai: ${games} games in ${Date.now() - started} ms`);
  }, 120_000);

  it('prefers a kick when one exists', () => {
    // seat 1 holds a 3; one 3-step kicks an opponent at 19, the other marble has only a quiet 3-step
    const ms = board({ '1.0': { pos: ring(16) }, '0.0': { pos: ring(19) }, '1.1': { pos: ring(40) } });
    const three = card('3');
    const s = playState([[card('2')], [three], [card('2')], [card('2')]], ms, 1);
    const a = chooseAction(s, 1);
    expect(a).toMatchObject({ type: 'play', cardId: three.id, as: '3', move: { kind: 'step', marble: { seat: 1, n: 0 }, steps: 3 } });
  });

  it('takes a marble home rather than a quiet move', () => {
    const ms = board({ '1.0': { pos: ring(14) }, '1.1': { pos: ring(40) } });
    const five = card('5');
    const s = playState([[card('2')], [five], [card('2')], [card('2')]], ms, 1);
    const a = chooseAction(s, 1);
    expect(a).toMatchObject({ type: 'play', move: { kind: 'step', marble: { seat: 1, n: 0 }, steps: 5, intoHome: true } });
  });

  it('brings a second marble out rather than nudging the one already out', () => {
    const ms = board({ '1.0': { pos: ring(30) } });
    const ace = card('A');
    const s = playState([[card('2')], [card('3'), ace], [card('2')], [card('2')]], ms, 1);
    const a = chooseAction(s, 1);
    expect(a).toMatchObject({ type: 'play', cardId: ace.id, as: 'A', move: { kind: 'out' } });
  });

  it('discards when nothing is legal', () => {
    const s = playState([[card('2')], [card('3')], [card('2')], [card('2')]], board(), 1);
    expect(chooseAction(s, 1)).toEqual({ type: 'discard', seat: 1 });
  });

  it('gives the partner an Ace/King/Joker when the partner has no marble out', () => {
    const ace = card('A');
    const s = exchangeState([[card('2')], [card('3'), ace, card('5')], [card('2')], [card('2')]], board());
    expect(chooseExchange(s, 1)).toBe(ace.id);
    const joker = card('JOKER');
    const s2 = exchangeState([[card('2')], [card('3'), joker, card('5')], [card('2')], [card('2')]], board());
    expect(chooseExchange(s2, 1)).toBe(joker.id);
  });

  it('gives a held card and never keeps the exchange from finishing', () => {
    const hand = [card('J'), card('7'), card('2')];
    const s = exchangeState([[card('2')], hand, [card('2')], [card('2')]], board({ '3.0': { pos: ring(50) } }));
    const id = chooseExchange(s, 1);
    expect(id).toBe(hand[2].id);
    expect(isLegal(s, { type: 'exchange', seat: 1, cardId: id })).toBe(true);
  });

  it('chooses the same regardless of the other seats’ hands', () => {
    for (let seed = 1; seed <= 20; seed++) {
      let s = newGame(seed);
      for (const seat of [0, 1, 2, 3] as const) s = apply(s, chooseAction(s, seat));
      const seat = s.turn;
      const scrambled: KringDogState = {
        ...s,
        hands: s.hands.map((h, i) => (i === seat ? h : [...h].reverse().map(c => ({ ...c, rank: 'JOKER' as Rank, suit: null })))),
        deck: [],
        seed: 0,
      };
      expect(chooseAction(scrambled, seat)).toEqual(chooseAction(s, seat));
    }
  });
});
