/**
 * The German-Swiss Jass deck and the four seats around the table.
 *
 * Seats 0–3 in play order: 0 is the person (bottom), 1 right, 2 the partner (top), 3 left.
 * Sides use Jasstafel's ids, so a finished game converts without mapping: `'a'` = seats 0 + 2,
 * `'b'` = seats 1 + 3.
 */
export type Suit = 'schellen' | 'rosen' | 'schilten' | 'eicheln';
export const SUITS: readonly Suit[] = ['schellen', 'rosen', 'schilten', 'eicheln'];

/** 6–10, then 11 Under, 12 Ober, 13 König, 14 Ass. */
export type Rank = 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;
export const RANKS: readonly Rank[] = [6, 7, 8, 9, 10, 11, 12, 13, 14];

export interface Card { suit: Suit; rank: Rank; }

export type TrumpMode = Suit | 'obenabe' | 'undenufe';
export const TRUMP_MODES: readonly TrumpMode[] = [...SUITS, 'obenabe', 'undenufe'];

export type Seat = 0 | 1 | 2 | 3;
export const SEATS: readonly Seat[] = [0, 1, 2, 3];
export type Side = 'a' | 'b';

export const cardId = (c: Card): string => `${c.suit}-${c.rank}`;
export const sameCard = (a: Card, b: Card): boolean => a.suit === b.suit && a.rank === b.rank;

export const sideOf = (seat: Seat): Side => (seat % 2 === 0 ? 'a' : 'b');
export const nextSeat = (seat: Seat): Seat => ((seat + 1) % 4) as Seat;
export const partnerOf = (seat: Seat): Seat => ((seat + 2) % 4) as Seat;

/** mulberry32: small, fast and repeatable, so a deal can be replayed from its seed. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function fullDeck(): Card[] {
  return SUITS.flatMap(suit => RANKS.map(rank => ({ suit, rank })));
}

/** Four hands of nine, shuffled with the seed (Fisher–Yates) and each sorted. */
export function deal(seed: number): Card[][] {
  const rng = createRng(seed);
  const deck = fullDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return [0, 1, 2, 3].map(s => sortHand(deck.slice(s * 9, s * 9 + 9)));
}

/** Grouped by suit in `SUITS` order (the trump suit first when given), highest rank first. */
export function sortHand(cards: Card[], trump?: TrumpMode | null): Card[] {
  const suitOrder = (s: Suit) => (s === trump ? -1 : SUITS.indexOf(s));
  return [...cards].sort((x, y) => suitOrder(x.suit) - suitOrder(y.suit) || y.rank - x.rank);
}
