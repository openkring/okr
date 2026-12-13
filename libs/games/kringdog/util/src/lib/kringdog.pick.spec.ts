import { describe, expect, it } from 'vitest';

import { Move, MarbleRef } from './kringdog.moves';
import { marblesOf, pickMove } from './kringdog.pick';

const r = (seat: 0 | 1 | 2 | 3, n: 0 | 1 | 2 | 3): MarbleRef => ({ seat, n });
const step = (m: MarbleRef, steps: number, intoHome = true): Move => ({ kind: 'step', marble: m, steps, intoHome });
const swap = (m: MarbleRef, other: MarbleRef): Move => ({ kind: 'swap', marble: m, other });

describe('marblesOf', () => {
  it('names both marbles of a swap and every marble of a split', () => {
    expect(marblesOf(swap(r(0, 0), r(1, 2)))).toEqual([r(0, 0), r(1, 2)]);
    expect(marblesOf({ kind: 'split', parts: [{ marble: r(0, 1), steps: 3, intoHome: true }, { marble: r(0, 2), steps: 4, intoHome: true }] }))
      .toEqual([r(0, 1), r(0, 2)]);
  });
});

describe('pickMove', () => {
  it('plays a single move at once, the same object', () => {
    const only = step(r(0, 0), 5);
    expect(pickMove([only], []).play).toBe(only);
  });

  it('lights up the marbles first when several marbles can move', () => {
    const p = pickMove([step(r(0, 0), 5), step(r(0, 1), 5)], []);
    expect(p.play).toBeNull();
    expect(p.selectable).toEqual([r(0, 0), r(0, 1)]);
    expect(p.choices).toEqual([]);
  });

  it('a marble tap with one move left plays it', () => {
    const b = step(r(0, 1), 5);
    expect(pickMove([step(r(0, 0), 5), b], [r(0, 1)]).play).toBe(b);
  });

  it('offers the chooser when the same marble has several moves (Ace 1 / 11)', () => {
    const one = step(r(0, 0), 1);
    const eleven = step(r(0, 0), 11);
    const p = pickMove([one, eleven, step(r(0, 1), 1)], [r(0, 0)]);
    expect(p.play).toBeNull();
    expect(p.choices).toEqual([one, eleven]);
    expect(p.selectable).toEqual([]);
  });

  it('offers the chooser for into home or along the ring', () => {
    const home = step(r(0, 0), 3, true);
    const ring = step(r(0, 0), 3, false);
    expect(pickMove([home, ring], [r(0, 0)]).choices).toEqual([home, ring]);
  });

  it('matches a swap whichever of its two marbles is tapped', () => {
    const own = swap(r(0, 0), r(0, 1)); // own ↔ own, listed once with the lower n as mover
    const other = swap(r(0, 0), r(1, 3));
    expect(pickMove([own, other], [r(0, 1)]).play).toBe(own);
    expect(pickMove([own, other], [r(1, 3)]).play).toBe(other);
    // the mover tapped: the partners of the swap light up
    expect(pickMove([own, other], [r(0, 0)]).selectable).toEqual([r(0, 1), r(1, 3)]);
  });

  it('a stale tap leaves nothing to play', () => {
    expect(pickMove([step(r(0, 0), 5)], [r(2, 0)])).toEqual({ play: null, selectable: [], choices: [] });
  });
});
