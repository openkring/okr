import { describe, expect, it } from 'vitest';

import { initialMarbles, Marble, path, Pos, RING, startOf } from './kringdog.board';
import { Seat } from './kringdog.cards';

const ring = (i: number): Pos => ({ at: 'ring', i });
const home = (i: 0 | 1 | 2 | 3): Pos => ({ at: 'home', i });
const marble = (seat: Seat, n: 0 | 1 | 2 | 3, pos: Pos, blocking = false): Marble => ({ seat, n, pos, blocking });
const last = (p: Pos[] | null): Pos | undefined => p?.[p.length - 1];

describe('kringdog board', () => {
  it('has 64 holes, start hole 16 * seat and 16 marbles in the kennel', () => {
    expect(RING).toBe(64);
    expect([0, 1, 2, 3].map(s => startOf(s as Seat))).toEqual([0, 16, 32, 48]);
    const ms = initialMarbles();
    expect(ms).toHaveLength(16);
    expect(ms.every(m => m.pos.at === 'kennel' && !m.blocking)).toBe(true);
    expect(new Set(ms.map(m => `${m.seat}.${m.n}`)).size).toBe(16);
  });

  it('moves forward on the ring and returns every hole passed', () => {
    const m = marble(0, 0, ring(10));
    expect(path(m, 5, [m])).toEqual([ring(11), ring(12), ring(13), ring(14), ring(15)]);
  });

  it('wraps around the ring', () => {
    const m = marble(1, 0, ring(62));
    expect(last(path(m, 5, [m]))).toEqual(ring(3));
  });

  it('enters home when passing the own start hole, or stays on the ring with intoHome false', () => {
    const m = marble(0, 0, ring(62));
    expect(path(m, 5, [m], true)).toEqual([ring(63), ring(0), home(0), home(1), home(2)]);
    expect(path(m, 5, [m])).toEqual(path(m, 5, [m], true));
    expect(last(path(m, 5, [m], false))).toEqual(ring(3));
  });

  it('intoHome is irrelevant when the own start hole is not crossed', () => {
    const m = marble(0, 0, ring(10));
    expect(path(m, 5, [m], false)).toEqual(path(m, 5, [m], true));
  });

  it('intoHome true returns null when the home path is illegal, even if the ring path is legal', () => {
    const m = marble(0, 0, ring(62));
    const other = marble(0, 1, home(1));
    expect(path(m, 5, [m, other], true)).toBeNull();
    expect(last(path(m, 5, [m, other], false))).toEqual(ring(3));
  });

  it('a non-blocking marble on its own start hole enters home moving forward', () => {
    const m = marble(0, 0, ring(0));
    expect(path(m, 2, [m])).toEqual([home(0), home(1)]);
    expect(last(path(m, 3, [m], false))).toEqual(ring(3));
  });

  it('a blocking marble on its own start hole must go round first', () => {
    const m = marble(0, 0, ring(0), true);
    expect(path(m, 3, [m])).toEqual([ring(1), ring(2), ring(3)]);
  });

  it('cannot pass or land on a blocking marble of any seat', () => {
    const m = marble(0, 0, ring(10));
    const b = marble(2, 0, ring(32), true);
    const c = marble(0, 1, ring(13), true);
    expect(path(m, 5, [m, c])).toBeNull();
    expect(path(m, 3, [m, c])).toBeNull();
    expect(path(m, 2, [m, c])).not.toBeNull();
    const f = marble(1, 0, ring(30));
    expect(path(f, 5, [f, b])).toBeNull();
    expect(path(f, 2, [f, b])).toBeNull();
    expect(path(f, 1, [f, b])).not.toBeNull();
  });

  it('passes and lands on non-blocking marbles', () => {
    const m = marble(0, 0, ring(10));
    const o = marble(1, 0, ring(13));
    expect(path(m, 5, [m, o])).not.toBeNull();
    expect(last(path(m, 3, [m, o]))).toEqual(ring(13));
  });

  it('moves backward on the ring and never into home', () => {
    const m = marble(1, 0, ring(16));
    expect(path(m, -4, [m])).toEqual([ring(15), ring(14), ring(13), ring(12)]);
    const z = marble(0, 0, ring(2));
    expect(last(path(z, -4, [z]))).toEqual(ring(62));
  });

  it('backward moves are blocked by blocking marbles', () => {
    const m = marble(1, 0, ring(16));
    const b = marble(0, 0, ring(14), true);
    expect(path(m, -4, [m, b])).toBeNull();
  });

  it('moves inside home, cannot jump or land on a marble there, cannot overshoot or go backward', () => {
    const m = marble(0, 0, home(0));
    expect(path(m, 3, [m])).toEqual([home(1), home(2), home(3)]);
    const o = marble(0, 1, home(2));
    expect(path(m, 3, [m, o])).toBeNull();
    expect(path(m, 2, [m, o])).toBeNull();
    expect(path(m, 1, [m, o])).toEqual([home(1)]);
    const e = marble(0, 0, home(2));
    expect(path(e, 2, [e])).toBeNull();
    expect(path(e, -1, [e])).toBeNull();
  });

  it('home of another seat does not interfere', () => {
    const m = marble(0, 0, home(0));
    const o = marble(1, 0, home(2));
    expect(path(m, 3, [m, o])).not.toBeNull();
  });

  it('has no path from the kennel', () => {
    const m = marble(0, 0, { at: 'kennel' });
    expect(path(m, 3, [m])).toBeNull();
  });
});
