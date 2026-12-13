import { Marble, path, Pos, startOf } from './kringdog.board';
import { partnerOf, Rank, Seat } from './kringdog.cards';

export type MarbleRef = { seat: Seat; n: 0 | 1 | 2 | 3 };
export type Move =
  | { kind: 'out'; marble: MarbleRef }
  | { kind: 'step'; marble: MarbleRef; steps: number; intoHome: boolean }
  | { kind: 'swap'; marble: MarbleRef; other: MarbleRef }
  | { kind: 'split'; parts: { marble: MarbleRef; steps: number; intoHome: boolean }[] };

const isRef = (m: Marble, r: MarbleRef): boolean => m.seat === r.seat && m.n === r.n;
const ref = (m: Marble): MarbleRef => ({ seat: m.seat, n: m.n });
const samePos = (a: Pos, b: Pos): boolean =>
  a.at === b.at && (a.at === 'kennel' || a.i === (b as { i: number }).i);

/** Seats whose marbles `seat` moves: itself, or its partner once all four own marbles are home. */
export function movableSeat(seat: Seat, marbles: Marble[]): Seat {
  const allHome = marbles.filter(m => m.seat === seat).every(m => m.pos.at === 'home');
  return allHome ? partnerOf(seat) : seat;
}

/** Forward steps (and 4 backward) per rank; Jack and the 7 are handled elsewhere. */
function stepsFor(rank: Exclude<Rank, 'JOKER' | '7'>): number[] {
  switch (rank) {
    case 'A':
      return [1, 11];
    case 'K':
      return [13];
    case 'Q':
      return [12];
    case '4':
      return [4, -4];
    case 'J':
      return [];
    default:
      return [Number(rank)];
  }
}

function outMoves(movable: Seat, marbles: Marble[]): Move[] {
  const kennel = marbles.filter(m => m.seat === movable && m.pos.at === 'kennel').sort((a, b) => a.n - b.n);
  if (kennel.length === 0) return [];
  const start = startOf(movable);
  const blocked = marbles.some(m => m.seat === movable && m.blocking && m.pos.at === 'ring' && m.pos.i === start);
  return blocked ? [] : [{ kind: 'out', marble: ref(kennel[0]) }];
}

function stepMoves(movable: Seat, marbles: Marble[], stepCounts: number[]): Move[] {
  const moves: Move[] = [];
  for (const m of marbles.filter(x => x.seat === movable && x.pos.at !== 'kennel')) {
    for (const steps of stepCounts) {
      const seen: Pos[] = [];
      for (const intoHome of [true, false]) {
        const p = path(m, steps, marbles, intoHome);
        if (!p) continue;
        const landing = p[p.length - 1];
        if (seen.some(s => samePos(s, landing))) continue;
        seen.push(landing);
        moves.push({ kind: 'step', marble: ref(m), steps, intoHome });
      }
    }
  }
  return moves;
}

function jackMoves(movable: Seat, marbles: Marble[]): Move[] {
  const onRing = marbles.filter(m => m.pos.at === 'ring' && !m.blocking);
  const moves: Move[] = [];
  for (const a of onRing.filter(m => m.seat === movable)) {
    for (const b of onRing) {
      if (b === a) continue;
      // two own marbles: the swap is symmetric, list it once
      if (b.seat === movable && b.n < a.n) continue;
      moves.push({ kind: 'swap', marble: ref(a), other: ref(b) });
    }
  }
  return moves;
}

/** Every legal move for a played card (a Joker is played as the rank it stands for). Never splits. */
export function movesForCard(rank: Exclude<Rank, 'JOKER' | '7'>, seat: Seat, marbles: Marble[]): Move[] {
  const movable = movableSeat(seat, marbles);
  if (rank === 'J') return jackMoves(movable, marbles);
  const moves = stepMoves(movable, marbles, stepsFor(rank));
  if (rank === 'A' || rank === 'K') moves.push(...outMoves(movable, marbles));
  return moves;
}

const sendHome = (m: Marble): Marble => ({ ...m, pos: { at: 'kennel' }, blocking: false });

/** Pure: returns a new array. A marble landed on is sent to its kennel; moved marbles stop blocking. */
export function applyMove(marbles: Marble[], move: Move): Marble[] {
  switch (move.kind) {
    case 'split':
      return move.parts.reduce(applyPart, marbles);
    case 'swap': {
      const a = marbles.find(m => isRef(m, move.marble))!;
      const b = marbles.find(m => isRef(m, move.other))!;
      return marbles.map(m => {
        if (m === a) return { ...m, pos: b.pos, blocking: false };
        if (m === b) return { ...m, pos: a.pos, blocking: false };
        return m;
      });
    }
    case 'out': {
      const start = startOf(move.marble.seat);
      return marbles.map(m => {
        if (isRef(m, move.marble)) return { ...m, pos: { at: 'ring', i: start }, blocking: true };
        if (m.pos.at === 'ring' && m.pos.i === start) return sendHome(m);
        return m;
      });
    }
    case 'step': {
      const mover = marbles.find(m => isRef(m, move.marble))!;
      const p = path(mover, move.steps, marbles, move.intoHome);
      if (!p) throw new Error('illegal step');
      const landing = p[p.length - 1];
      return marbles.map(m => {
        if (m === mover) return { ...m, pos: landing, blocking: false };
        if (landing.at === 'ring' && m.pos.at === 'ring' && m.pos.i === landing.i) return sendHome(m);
        return m;
      });
    }
  }
}

const posKey = (p: Pos): string => (p.at === 'kennel' ? 'k' : `${p.at[0]}${p.i}`);

type SplitPart = Extract<Move, { kind: 'split' }>['parts'][number];
const SEVEN = 7;

/**
 * One part of a 7: the marble moves `steps` forward; every other marble on a ring hole it passes or
 * lands on goes to its kennel (own and partner's too). Home and kennel marbles are never touched.
 */
function applyPart(marbles: Marble[], part: SplitPart): Marble[] {
  const mover = marbles.find(m => isRef(m, part.marble));
  const p = mover && part.steps >= 1 ? path(mover, part.steps, marbles, part.intoHome) : null;
  if (!mover || !p) throw new Error('illegal split part');
  const landing = p[p.length - 1];
  const kicked = new Set(p.filter(h => h.at === 'ring').map(h => (h as { i: number }).i));
  return marbles.map(m => {
    if (m === mover) return { ...m, pos: landing, blocking: false };
    if (m.pos.at === 'ring' && kicked.has(m.pos.i)) return sendHome(m);
    return m;
  });
}

/**
 * Next parts for the marbles of the seat that moves now (recomputed after every part, so the partner
 * takes over once the last own marble is home). Each marble moves at most once per 7; one entry per
 * distinct landing, like `stepMoves`.
 */
function candidateParts(seat: Seat, marbles: Marble[], remaining: number, used: MarbleRef[]): SplitPart[] {
  const movable = movableSeat(seat, marbles);
  const parts: SplitPart[] = [];
  for (const m of marbles) {
    if (m.seat !== movable || m.pos.at === 'kennel' || used.some(u => isRef(m, u))) continue;
    for (let steps = 1; steps <= remaining; steps++) {
      const seen: Pos[] = [];
      for (const intoHome of [true, false]) {
        const p = path(m, steps, marbles, intoHome);
        if (!p) continue;
        const landing = p[p.length - 1];
        if (seen.some(s => samePos(s, landing))) continue;
        seen.push(landing);
        parts.push({ marble: ref(m), steps, intoHome });
      }
    }
  }
  return parts;
}

/**
 * Depth-first over every way to use exactly `remaining` more steps. `visit` gets each complete split
 * with its end marbles; returning true stops the search (and makes this return true).
 */
function searchSplits(
  seat: Seat,
  marbles: Marble[],
  remaining: number,
  chosen: SplitPart[],
  visit: (parts: SplitPart[], end: Marble[]) => boolean
): boolean {
  if (remaining === 0) return visit(chosen, marbles);
  const used = chosen.map(c => c.marble);
  for (const part of candidateParts(seat, marbles, remaining, used)) {
    const next = applyPart(marbles, part);
    if (searchSplits(seat, next, remaining - part.steps, [...chosen, part], visit)) return true;
  }
  return false;
}

const sumSteps = (parts: SplitPart[]): number => parts.reduce((sum, p) => sum + p.steps, 0);

/**
 * Parts the UI may offer next for a 7, given the parts already chosen (sum < 7). `marbles` is the
 * board before the split; `chosen` is applied here. A part is offered only if the rest of the 7 can
 * still be used in full afterwards.
 */
export function sevenNextParts(seat: Seat, marbles: Marble[], chosen: SplitPart[]): SplitPart[] {
  const current = chosen.reduce(applyPart, marbles);
  const remaining = SEVEN - sumSteps(chosen);
  if (remaining <= 0) return [];
  return candidateParts(seat, current, remaining, chosen.map(c => c.marble)).filter(part =>
    searchSplits(seat, applyPart(current, part), remaining - part.steps, [...chosen, part], () => true)
  );
}

/**
 * Every complete legal 7, deduplicated by the resulting marble positions (first one kept, in a stable
 * order: marbles in board order, fewer steps first, into home before along the ring).
 */
export function sevenSplits(seat: Seat, marbles: Marble[]): Extract<Move, { kind: 'split' }>[] {
  const splits: Extract<Move, { kind: 'split' }>[] = [];
  const seen = new Set<string>();
  searchSplits(seat, marbles, SEVEN, [], (parts, end) => {
    const key = end.map(m => posKey(m.pos)).join('|');
    if (!seen.has(key)) {
      seen.add(key);
      splits.push({ kind: 'split', parts });
    }
    return false;
  });
  return splits;
}

/** Some split of exactly 7 exists. */
export function hasSevenMove(seat: Seat, marbles: Marble[]): boolean {
  return searchSplits(seat, marbles, SEVEN, [], () => true);
}

