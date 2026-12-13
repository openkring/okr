import { Seat } from './kringdog.cards';

export type Pos = { at: 'kennel' } | { at: 'ring'; i: number } | { at: 'home'; i: 0 | 1 | 2 | 3 };

export interface Marble {
  seat: Seat;
  n: 0 | 1 | 2 | 3;
  pos: Pos;
  /** On its own start hole since coming out and not moved since; cleared by any move of that marble. */
  blocking: boolean;
}

export const RING = 64;
const HOME_SIZE = 4;

export const startOf = (s: Seat): number => 16 * s;

/** 16 marbles, all in the kennel. */
export function initialMarbles(): Marble[] {
  const marbles: Marble[] = [];
  for (const seat of [0, 1, 2, 3] as const) {
    for (const n of [0, 1, 2, 3] as const) marbles.push({ seat, n, pos: { at: 'kennel' }, blocking: false });
  }
  return marbles;
}

const isSame = (a: Marble, b: Marble): boolean => a.seat === b.seat && a.n === b.n;

/**
 * Holes a marble passes and lands on, moving `steps` (negative = backward), or null if impossible
 * (blocked, overshoots home, jumps or lands on a marble inside home, backward into home, in the kennel).
 * The last element is the landing hole.
 *
 * `intoHome` only matters when the path crosses the marble's own start hole as a non-blocking marble:
 * true turns into home there (null if that home path is illegal), false continues on the ring.
 */
export function path(m: Marble, steps: number, marbles: Marble[], intoHome = true): Pos[] | null {
  if (m.pos.at === 'kennel' || steps === 0 || !Number.isInteger(steps)) return null;
  const others = marbles.filter(o => !isSame(o, m));
  const blockedHoles = new Set(others.filter(o => o.blocking && o.pos.at === 'ring').map(o => (o.pos as { i: number }).i));
  const homeTaken = new Set(
    others.filter(o => o.seat === m.seat && o.pos.at === 'home').map(o => (o.pos as { i: number }).i)
  );

  if (m.pos.at === 'home') {
    if (steps < 0) return null;
    const result: Pos[] = [];
    for (let k = m.pos.i + 1; k <= m.pos.i + steps; k++) {
      if (k >= HOME_SIZE || homeTaken.has(k)) return null;
      result.push({ at: 'home', i: k as 0 | 1 | 2 | 3 });
    }
    return result;
  }

  const result: Pos[] = [];
  const start = startOf(m.seat);
  const dir = steps > 0 ? 1 : -1;
  let ringIdx = m.pos.i;
  let homeIdx = -1; // >= 0 once in home
  // a marble standing on its start hole may enter home at once unless it still blocks
  let canTurnHere = dir > 0 && intoHome && ringIdx === start && !m.blocking;
  for (let s = 0; s < Math.abs(steps); s++) {
    if (homeIdx >= 0) {
      homeIdx++;
      if (homeIdx >= HOME_SIZE || homeTaken.has(homeIdx)) return null;
      result.push({ at: 'home', i: homeIdx as 0 | 1 | 2 | 3 });
      continue;
    }
    if (canTurnHere) {
      homeIdx = 0;
      if (homeTaken.has(0)) return null;
      result.push({ at: 'home', i: 0 });
      continue;
    }
    ringIdx = (((ringIdx + dir) % RING) + RING) % RING;
    if (blockedHoles.has(ringIdx)) return null;
    result.push({ at: 'ring', i: ringIdx });
    canTurnHere = dir > 0 && intoHome && ringIdx === start;
  }
  return result;
}
