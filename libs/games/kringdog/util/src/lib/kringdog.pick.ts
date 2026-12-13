import { Move, MarbleRef } from './kringdog.moves';

export const sameRef = (a: MarbleRef, b: MarbleRef): boolean => a.seat === b.seat && a.n === b.n;

/** The marbles a move names: one, or both marbles of a Jack swap. A 7 split names every marble it moves. */
export function marblesOf(m: Move): MarbleRef[] {
  switch (m.kind) {
    case 'out':
    case 'step':
      return [m.marble];
    case 'swap':
      return [m.marble, m.other];
    case 'split':
      return m.parts.map(p => p.marble);
  }
}

function uniqueRefs(refs: MarbleRef[]): MarbleRef[] {
  const out: MarbleRef[] = [];
  for (const r of refs) if (!out.some(o => sameRef(o, r))) out.push(r);
  return out;
}

/** What the person may do next with the moves of one card (and one rank) after tapping `picked` marbles. */
export interface KringDogPick {
  /** exactly one move is left: play it */
  play: Move | null;
  /** marbles that still narrow the choice (tap one) */
  selectable: MarbleRef[];
  /** moves that no further marble tap can tell apart (show the chooser) */
  choices: Move[];
}

/**
 * Narrows a card's legal moves by the tapped marbles: a move stays when it names every tapped marble, so
 * a Jack swap matches whichever of its two marbles is tapped. One move left → play it. Moves whose marbles
 * are all tapped already (Ace 1 or 11, 4 forward or back, into home or along the ring) go to the chooser;
 * the marbles of the other moves light up. `moves` come from `legalPlays` and are returned unchanged.
 */
export function pickMove(moves: readonly Move[], picked: readonly MarbleRef[]): KringDogPick {
  const left = moves.filter(m => picked.every(p => marblesOf(m).some(r => sameRef(r, p))));
  if (left.length === 1) return { play: left[0], selectable: [], choices: [] };
  const covered = left.filter(m => marblesOf(m).every(r => picked.some(p => sameRef(p, r))));
  const open = left.filter(m => !covered.includes(m));
  const selectable = uniqueRefs(open.flatMap(marblesOf)).filter(r => !picked.some(p => sameRef(p, r)));
  return { play: null, selectable, choices: covered };
}
