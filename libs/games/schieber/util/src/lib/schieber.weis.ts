import { Card, RANKS, Rank, SUITS, Seat, Side, Suit, TrumpMode, nextSeat, sideOf } from './schieber.cards';

/** One Weis: a run in one suit, or four of a kind (`suit` undefined). */
export interface Weis { kind: 'sequence' | 'four'; points: number; length: number; top: Rank; suit?: Suit; }

/** Run length → points; runs of 3–9 cards. */
const SEQUENCE_POINTS: Record<number, number> = { 3: 20, 4: 50, 5: 100, 6: 150, 7: 200, 8: 250, 9: 300 };
const FOUR_POINTS: Partial<Record<Rank, number>> = { 11: 200, 9: 150, 14: 100, 13: 100, 12: 100, 10: 100 };

/** Every Weis in a hand. A card may count in a run and in a four of a kind at once. */
export function findWeis(hand: Card[]): Weis[] {
  const out: Weis[] = [];
  for (const suit of SUITS) {
    let run: Rank[] = [];
    const flush = () => {
      if (run.length >= 3) out.push({ kind: 'sequence', points: SEQUENCE_POINTS[run.length], length: run.length, top: run[run.length - 1], suit });
      run = [];
    };
    for (const rank of RANKS) {
      if (hand.some(c => c.suit === suit && c.rank === rank)) run.push(rank);
      else flush();
    }
    flush();
  }
  for (const rank of RANKS) {
    const points = FOUR_POINTS[rank];
    if (points && hand.filter(c => c.rank === rank).length === 4) out.push({ kind: 'four', points, length: 4, top: rank });
  }
  return out;
}

/** Positive when `x` beats `y`, ignoring who holds them. */
function compareWeis(x: Weis, y: Weis, trump: TrumpMode): number {
  if (x.points !== y.points) return x.points - y.points;
  if (x.length !== y.length) return x.length - y.length;
  if (x.top !== y.top) return trump === 'undenufe' ? y.top - x.top : x.top - y.top;
  const xt = x.suit !== undefined && x.suit === trump ? 1 : 0;
  const yt = y.suit !== undefined && y.suit === trump ? 1 : 0;
  return xt - yt;
}

/**
 * The side holding the single best Weis — that side then scores all of its Weis. A full tie goes to
 * the seat that comes first in play order from `firstSeat` (the one who led the first trick).
 */
export function bestWeisSide(declared: { seat: Seat; weis: Weis[] }[], trump: TrumpMode, firstSeat: Seat): Side | null {
  const order: Seat[] = [firstSeat];
  while (order.length < 4) order.push(nextSeat(order[order.length - 1]));
  let best: { seat: Seat; weis: Weis } | null = null;
  for (const seat of order) {
    for (const weis of declared.find(d => d.seat === seat)?.weis ?? []) {
      if (!best || compareWeis(weis, best.weis, trump) > 0) best = { seat, weis };
    }
  }
  return best ? sideOf(best.seat) : null;
}

export function hasStoeck(hand: Card[], trump: TrumpMode): boolean {
  return hand.some(c => c.suit === trump && c.rank === 13) && hand.some(c => c.suit === trump && c.rank === 12);
}

export const weisTotal = (weis: Weis[]): number => weis.reduce((s, w) => s + w.points, 0);
