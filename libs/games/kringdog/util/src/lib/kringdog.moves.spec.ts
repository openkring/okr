import { describe, expect, it } from 'vitest';

import { initialMarbles, Marble, Pos, startOf } from './kringdog.board';
import { Seat } from './kringdog.cards';
import { applyMove, hasSevenMove, Move, movableSeat, movesForCard, sevenNextParts, sevenSplits } from './kringdog.moves';

const ring = (i: number): Pos => ({ at: 'ring', i });
const home = (i: 0 | 1 | 2 | 3): Pos => ({ at: 'home', i });

/** All kennel, then overrides by `seat.n`. */
function board(over: Record<string, { pos: Pos; blocking?: boolean }> = {}): Marble[] {
  return initialMarbles().map(m => {
    const o = over[`${m.seat}.${m.n}`];
    return o ? { ...m, pos: o.pos, blocking: o.blocking ?? false } : m;
  });
}
const find = (ms: Marble[], seat: Seat, n: number): Marble => ms.find(m => m.seat === seat && m.n === n)!;
const steps = (moves: Move[]): Move[] => moves.filter(m => m.kind === 'step');

describe('kringdog moves', () => {
  it('Ace with everything in the kennel gives exactly one out move for the lowest marble', () => {
    const moves = movesForCard('A', 0, board());
    expect(moves).toEqual([{ kind: 'out', marble: { seat: 0, n: 0 } }]);
  });

  it('Ace offers 1 and 11 forward and out', () => {
    const ms = board({ '0.0': { pos: ring(5) } });
    const moves = movesForCard('A', 0, ms);
    expect(steps(moves).map(m => (m as { steps: number }).steps).sort((a, b) => a - b)).toEqual([1, 11]);
    expect(moves.some(m => m.kind === 'out' && m.marble.n === 1)).toBe(true);
  });

  it('King out is illegal while the own blocking marble sits on the start hole', () => {
    const ms = board({ '0.0': { pos: ring(startOf(0)), blocking: true } });
    expect(movesForCard('K', 0, ms).some(m => m.kind === 'out')).toBe(false);
  });

  it('a blocking marble can still move itself (13 forward with a King)', () => {
    const ms = board({ '0.0': { pos: ring(startOf(0)), blocking: true } });
    // its own start hole: path is on the ring, intoHome does not apply
    expect(movesForCard('K', 0, ms).filter(m => m.kind === 'step')).toHaveLength(1);
  });

  it('out sends a non-blocking opponent marble on the start hole to its kennel', () => {
    const ms = board({ '1.0': { pos: ring(startOf(0)) } });
    const out = movesForCard('K', 0, ms).find(m => m.kind === 'out')!;
    const after = applyMove(ms, out);
    expect(find(after, 1, 0).pos).toEqual({ at: 'kennel' });
    expect(find(after, 0, 0).pos).toEqual(ring(startOf(0)));
    expect(find(after, 0, 0).blocking).toBe(true);
  });

  it('out sends a partner marble on the start hole home too', () => {
    const ms = board({ '2.1': { pos: ring(startOf(0)) } });
    const out = movesForCard('A', 0, ms).find(m => m.kind === 'out')!;
    expect(find(applyMove(ms, out), 2, 1).pos).toEqual({ at: 'kennel' });
  });

  it('landing on an opponent sends it to the kennel', () => {
    const ms = board({ '0.0': { pos: ring(3) }, '1.0': { pos: ring(8), blocking: false } });
    const move = movesForCard('5', 0, ms).find(m => m.kind === 'step')!;
    const after = applyMove(ms, move);
    expect(find(after, 0, 0).pos).toEqual(ring(8));
    expect(find(after, 1, 0).pos).toEqual({ at: 'kennel' });
    expect(find(after, 1, 0).blocking).toBe(false);
  });

  it('landing on the partner or an own marble sends it home too', () => {
    const ms = board({ '0.0': { pos: ring(3) }, '2.0': { pos: ring(8) }, '0.1': { pos: ring(5) } });
    const five = movesForCard('5', 0, ms).find(m => m.kind === 'step' && m.marble.n === 0)!;
    expect(find(applyMove(ms, five), 2, 0).pos).toEqual({ at: 'kennel' });
    const two = movesForCard('2', 0, ms).find(m => m.kind === 'step' && m.marble.n === 0)!;
    expect(find(applyMove(ms, two), 0, 1).pos).toEqual({ at: 'kennel' });
  });

  it('applyMove is pure', () => {
    const ms = board({ '0.0': { pos: ring(3) } });
    const copy = JSON.parse(JSON.stringify(ms));
    applyMove(ms, movesForCard('5', 0, ms)[0]);
    expect(ms).toEqual(copy);
  });

  it('a moved marble stops blocking', () => {
    const ms = board({ '0.0': { pos: ring(startOf(0)), blocking: true } });
    const after = applyMove(ms, movesForCard('2', 0, ms)[0]);
    expect(find(after, 0, 0).blocking).toBe(false);
  });

  it('Queen with only blocked paths gives no moves', () => {
    const ms = board({ '0.0': { pos: ring(0) }, '1.0': { pos: ring(6), blocking: true } });
    expect(movesForCard('Q', 0, ms)).toEqual([]);
  });

  it('4 offers both directions', () => {
    const ms = board({ '0.0': { pos: ring(10) } });
    const s = steps(movesForCard('4', 0, ms)).map(m => (m as { steps: number }).steps).sort((a, b) => a - b);
    expect(s).toEqual([-4, 4]);
  });

  it('a step into home and the same step along the ring are two moves; otherwise one', () => {
    // seat 1 start 16: marble at 14 moving 4 crosses 16 and could turn in
    const ms = board({ '1.0': { pos: ring(14) } });
    const fours = steps(movesForCard('4', 1, ms)).filter(m => (m as { steps: number }).steps === 4);
    expect(fours.map(m => (m as { intoHome: boolean }).intoHome).sort()).toEqual([false, true]);
    const ms2 = board({ '1.0': { pos: ring(20) } });
    expect(steps(movesForCard('4', 1, ms2)).filter(m => (m as { steps: number }).steps === 4)).toHaveLength(1);
  });

  it('applying a step with intoHome true lands in home', () => {
    const ms = board({ '1.0': { pos: ring(14) } });
    const m = steps(movesForCard('4', 1, ms)).find(x => (x as { intoHome: boolean }).intoHome && (x as { steps: number }).steps === 4)!;
    expect(find(applyMove(ms, m), 1, 0).pos).toEqual(home(1));
  });

  it('Jack swaps an own marble with a partner marble, nobody goes home', () => {
    const ms = board({ '0.0': { pos: ring(3) }, '2.0': { pos: ring(40) } });
    const jack = movesForCard('J', 0, ms);
    const swap = jack.find(m => m.kind === 'swap' && m.other.seat === 2)!;
    const after = applyMove(ms, swap);
    expect(find(after, 0, 0).pos).toEqual(ring(40));
    expect(find(after, 2, 0).pos).toEqual(ring(3));
    expect(after.filter(m => m.pos.at === 'kennel')).toHaveLength(14);
    expect(after.every(m => !m.blocking)).toBe(true);
  });

  it('Jack cannot use blocking, kennel or home marbles', () => {
    const ms = board({
      '0.0': { pos: ring(3) },
      '1.0': { pos: ring(20), blocking: true },
      '1.1': { pos: home(0) },
      '0.1': { pos: ring(startOf(0)), blocking: true },
    });
    expect(movesForCard('J', 0, ms)).toEqual([]);
  });

  it('Jack lists a swap between two own marbles once', () => {
    const ms = board({ '0.0': { pos: ring(3) }, '0.1': { pos: ring(9) } });
    expect(movesForCard('J', 0, ms)).toHaveLength(1);
  });

  it('movableSeat is the partner once all four own marbles are home', () => {
    expect(movableSeat(0, board())).toBe(0);
    const ms = board({ '0.0': { pos: home(0) }, '0.1': { pos: home(1) }, '0.2': { pos: home(2) }, '0.3': { pos: home(3) } });
    expect(movableSeat(0, ms)).toBe(2);
    const moves = movesForCard('A', 0, ms);
    expect(moves).toEqual([{ kind: 'out', marble: { seat: 2, n: 0 } }]);
  });

  describe('the 7', () => {
    type Split = Extract<Move, { kind: 'split' }>;
    const part = (seat: Seat, n: 0 | 1 | 2 | 3, stepCount: number, intoHome = true) => ({ marble: { seat, n }, steps: stepCount, intoHome });
    const split = (...parts: Split['parts']): Split => ({ kind: 'split', parts });

    it('7 = 3 + 4 across two marbles', () => {
      const ms = board({ '0.0': { pos: ring(5) }, '0.1': { pos: ring(20) } });
      const move = split(part(0, 0, 3), part(0, 1, 4));
      const after = applyMove(ms, move);
      expect(find(after, 0, 0).pos).toEqual(ring(8));
      expect(find(after, 0, 1).pos).toEqual(ring(24));
      const ends = sevenSplits(0, ms).map(s => applyMove(ms, s));
      expect(ends.some(e => JSON.stringify(e) === JSON.stringify(after))).toBe(true);
      expect(sevenNextParts(0, ms, [part(0, 0, 3)])).toEqual([part(0, 1, 4)]);
    });

    it('passing an opponent with a part sends it home', () => {
      const ms = board({ '0.0': { pos: ring(5) }, '1.0': { pos: ring(8) } });
      const after = applyMove(ms, split(part(0, 0, 7)));
      expect(find(after, 0, 0).pos).toEqual(ring(12));
      expect(find(after, 1, 0).pos).toEqual({ at: 'kennel' });
      expect(find(after, 1, 0).blocking).toBe(false);
    });

    it('passing an own marble sends it home; moving it first avoids that', () => {
      const ms = board({ '0.0': { pos: ring(5) }, '0.1': { pos: ring(8) } });
      expect(find(applyMove(ms, split(part(0, 0, 7))), 0, 1).pos).toEqual({ at: 'kennel' });
      const after = applyMove(ms, split(part(0, 1, 3), part(0, 0, 4)));
      expect(find(after, 0, 1).pos).toEqual(ring(11));
      expect(find(after, 0, 0).pos).toEqual(ring(9));
    });

    it('passing a partner marble sends it home', () => {
      const ms = board({ '0.0': { pos: ring(5) }, '2.0': { pos: ring(6) } });
      expect(find(applyMove(ms, split(part(0, 0, 7))), 2, 0).pos).toEqual({ at: 'kennel' });
    });

    it('a marble in home 1 passed by nobody stays', () => {
      // seat 0 passes seat 1's start hole 16; seat 1's home is off the ring and untouched
      const ms = board({ '0.0': { pos: ring(12) }, '1.0': { pos: home(1) }, '0.1': { pos: home(1) } });
      const after = applyMove(ms, split(part(0, 0, 7)));
      expect(find(after, 0, 0).pos).toEqual(ring(19));
      expect(find(after, 1, 0).pos).toEqual(home(1));
      expect(find(after, 0, 1).pos).toEqual(home(1));
    });

    it('a part that would pass a blocking marble is not offered', () => {
      const ms = board({ '0.0': { pos: ring(10) }, '0.1': { pos: ring(30) }, '1.0': { pos: ring(16), blocking: true } });
      const forFirst = sevenNextParts(0, ms, []).filter(p => p.marble.n === 0).map(p => p.steps);
      expect(forFirst).toEqual([1, 2, 3, 4, 5]);
    });

    it('hasSevenMove is false when only 5 steps are possible in total', () => {
      const ms = board({ '0.0': { pos: ring(10) }, '1.0': { pos: ring(16), blocking: true } });
      expect(hasSevenMove(0, ms)).toBe(false);
      expect(sevenSplits(0, ms)).toEqual([]);
      expect(sevenNextParts(0, ms, [])).toEqual([]);
    });

    it('hasSevenMove is true when 7 steps fit', () => {
      expect(hasSevenMove(0, board({ '0.0': { pos: ring(10) } }))).toBe(true);
      expect(hasSevenMove(0, board())).toBe(false);
    });

    it('a part is only offered if the remaining steps can still be used', () => {
      // 0.0 can take at most 5 (blocker at 16); 0.1 inside home can take at most 1
      const ms = board({ '0.0': { pos: ring(10) }, '0.1': { pos: home(2) }, '1.0': { pos: ring(16), blocking: true } });
      expect(sevenNextParts(0, ms, [])).toEqual([]);
      const ms2 = board({ '0.0': { pos: ring(10) }, '0.1': { pos: home(1) }, '1.0': { pos: ring(16), blocking: true } });
      // 5 + 2 (home 1 -> home 3) is the only way
      expect(sevenNextParts(0, ms2, [])).toEqual([part(0, 0, 5), part(0, 1, 2)]);
      expect(sevenSplits(0, ms2)).toHaveLength(1);
    });

    it('finishing the last own marble with 2 steps leaves 5 for the partner', () => {
      const ms = board({
        '0.0': { pos: home(1) },
        '0.1': { pos: home(2) },
        '0.2': { pos: home(3) },
        '0.3': { pos: ring(63) },
        '2.0': { pos: ring(40) },
      });
      const first = part(0, 3, 2, true);
      expect(sevenNextParts(0, ms, []).some(p => p.marble.n === 3 && p.steps === 2 && p.intoHome)).toBe(true);
      expect(sevenNextParts(0, ms, [first])).toEqual([part(2, 0, 5)]);
      const after = applyMove(ms, split(first, part(2, 0, 5)));
      expect(find(after, 0, 3).pos).toEqual(home(0));
      expect(find(after, 2, 0).pos).toEqual(ring(45));
      expect(movableSeat(0, after)).toBe(2);
    });

    it('a 7 can split into home and along the ring at the own start', () => {
      // seat 1 start 16: marble at 14 with 4 steps can turn in (home 1) or stay on the ring (18)
      const ms = board({ '1.0': { pos: ring(14) }, '1.1': { pos: ring(40) } });
      const fours = sevenNextParts(1, ms, []).filter(p => p.marble.n === 0 && p.steps === 4);
      expect(fours.map(p => p.intoHome).sort()).toEqual([false, true]);
    });

    it('sevenSplits sums to 7 and dedupes by end positions', () => {
      const ms = board({ '0.0': { pos: ring(5) }, '0.1': { pos: ring(20) } });
      const splits = sevenSplits(0, ms);
      expect(splits.every(s => s.parts.reduce((a, p) => a + p.steps, 0) === 7)).toBe(true);
      const keys = splits.map(s => JSON.stringify(applyMove(ms, s).map(m => m.pos)));
      expect(new Set(keys).size).toBe(keys.length);
      // 7+0, 6+1 … 0+7 → 8 distinct end positions
      expect(splits).toHaveLength(8);
    });

    it('applyMove for a split is pure and throws on an illegal part', () => {
      const ms = board({ '0.0': { pos: ring(10) }, '1.0': { pos: ring(16), blocking: true } });
      const copy = JSON.parse(JSON.stringify(ms));
      applyMove(ms, split(part(0, 0, 3)));
      expect(ms).toEqual(copy);
      expect(() => applyMove(ms, split(part(0, 0, 7)))).toThrow('illegal split part');
    });

    it('sevenSplits on a crowded board is fast', () => {
      const ms = board({
        '0.0': { pos: ring(2) },
        '0.1': { pos: ring(9) },
        '0.2': { pos: ring(20) },
        '0.3': { pos: ring(62) },
        '1.0': { pos: ring(4) },
        '1.1': { pos: ring(13) },
        '2.0': { pos: ring(24) },
        '3.0': { pos: ring(60) },
      });
      const t0 = performance.now();
      const splits = sevenSplits(0, ms);
      expect(performance.now() - t0).toBeLessThan(200);
      expect(splits.length).toBeGreaterThan(0);
    });
  });
});
