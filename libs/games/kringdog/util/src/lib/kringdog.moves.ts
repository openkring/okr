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
const samePos = (a: Pos, b: Pos): boolean => JSON.stringify(a) === JSON.stringify(b);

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
      throw new Error('split: Task 4');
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
