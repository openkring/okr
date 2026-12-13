export type Seat = 0 | 1 | 2 | 3;
export type Rank = 'A' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'JOKER';
/** `null` for jokers; the suit is drawing only and has no effect on the rules. */
export type Suit = 'S' | 'H' | 'D' | 'C' | null;

/** `id` is unique within a game (0..109). */
export interface Card {
  id: number;
  rank: Rank;
  suit: Suit;
}

/** Cards per hand, round after round; the cycle repeats until a team wins. */
export const HAND_SIZES = [6, 5, 4, 3, 2] as const;

/** The thirteen plain ranks (without the joker), in deck order. */
export const RANKS: readonly Exclude<Rank, 'JOKER'>[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const SUITS: readonly Exclude<Suit, null>[] = ['S', 'H', 'D', 'C'];
const JOKERS = 6;

export const partnerOf = (s: Seat): Seat => ((s + 2) % 4) as Seat;
export const teamOf = (s: Seat): 0 | 1 => (s % 2) as 0 | 1;

/** Two 52-card decks plus six jokers: 110 cards with ids 0..109. */
export function createDeck(): Card[] {
  const cards: Card[] = [];
  let id = 0;
  for (let copy = 0; copy < 2; copy++) {
    for (const suit of SUITS) {
      for (const rank of RANKS) cards.push({ id: id++, rank, suit });
    }
  }
  for (let j = 0; j < JOKERS; j++) cards.push({ id: id++, rank: 'JOKER', suit: null });
  return cards;
}

/** mulberry32: small, fast and repeatable, so a deal can be replayed from its seed. */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates with a seeded RNG; returns a new array and leaves the input untouched. */
export function shuffle<T>(items: T[], seed: number): T[] {
  const out = [...items];
  const rng = createRng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Deals `size` cards to each seat, one at a time clockwise starting at `firstSeat`.
 * `hands` is indexed by seat; `rest` is what remains of the deck.
 */
export function deal(deck: Card[], size: number, firstSeat: Seat): { hands: Card[][]; rest: Card[] } {
  const hands: Card[][] = [[], [], [], []];
  for (let n = 0; n < size * 4; n++) {
    hands[(firstSeat + n) % 4].push(deck[n]);
  }
  return { hands, rest: deck.slice(size * 4) };
}
