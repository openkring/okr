import { Card, Rank, Seat, Suit, TrumpMode } from './schieber.cards';

export interface PlayedCard { seat: Seat; card: Card; }

/** The club setting: one constant, so it can become a tenant setting later. */
export const TRUMP_MULTIPLIER: Record<TrumpMode, number> = {
  eicheln: 1, rosen: 1, schellen: 2, schilten: 2, obenabe: 3, undenufe: 3,
};

const TRUMP_POINTS: Partial<Record<Rank, number>> = { 11: 20, 9: 14, 14: 11, 10: 10, 13: 4, 12: 3 };
const PLAIN_POINTS: Partial<Record<Rank, number>> = { 14: 11, 10: 10, 13: 4, 12: 3, 11: 2 };
const OBENABE_POINTS: Partial<Record<Rank, number>> = { ...PLAIN_POINTS, 8: 8 };
const UNDENUFE_POINTS: Partial<Record<Rank, number>> = { 6: 11, 10: 10, 8: 8, 13: 4, 12: 3, 11: 2 };

/** Trump order, weakest first: 6 7 8 10 O K A 9 U. */
const TRUMP_ORDER: Rank[] = [6, 7, 8, 10, 12, 13, 14, 9, 11];

export const isTrump = (card: Card, trump: TrumpMode): boolean => card.suit === trump;

export function cardPoints(card: Card, trump: TrumpMode): number {
  const table = trump === 'obenabe' ? OBENABE_POINTS
    : trump === 'undenufe' ? UNDENUFE_POINTS
    : isTrump(card, trump) ? TRUMP_POINTS
    : PLAIN_POINTS;
  return table[card.rank] ?? 0;
}

/** Strength within one suit: higher is stronger. */
export function rankStrength(card: Card, trump: TrumpMode): number {
  if (isTrump(card, trump)) return TRUMP_ORDER.indexOf(card.rank);
  return trump === 'undenufe' ? 14 - card.rank : card.rank;
}

/** Does `challenger` take a trick currently held by `best`, with `leadSuit` led? */
export function beats(challenger: Card, best: Card, leadSuit: Suit, trump: TrumpMode): boolean {
  const ct = isTrump(challenger, trump);
  const bt = isTrump(best, trump);
  if (ct !== bt) return ct;
  if (challenger.suit !== best.suit) return !ct && challenger.suit === leadSuit && best.suit !== leadSuit;
  return rankStrength(challenger, trump) > rankStrength(best, trump);
}

/** The card currently holding the trick, and who played it. */
export function trickLeader(trick: PlayedCard[], trump: TrumpMode): PlayedCard {
  const lead = trick[0].card.suit;
  return trick.reduce((best, p) => (beats(p.card, best.card, lead, trump) ? p : best));
}

export const trickWinner = (trick: PlayedCard[], trump: TrumpMode): Seat => trickLeader(trick, trump).seat;

export function legalCards(hand: Card[], trick: PlayedCard[], trump: TrumpMode): Card[] {
  if (trick.length === 0) return [...hand];
  const lead = trick[0].card.suit;
  const trumps = hand.filter(c => isTrump(c, trump));

  let allowed: Card[];
  const followers = hand.filter(c => c.suit === lead);
  if (lead === trump) {
    const onlyPuur = trumps.length === 1 && trumps[0].rank === 11;
    allowed = followers.length === 0 || onlyPuur ? [...hand] : followers;
  } else {
    allowed = followers.length === 0 ? [...hand] : [...followers, ...trumps];
  }

  // under-trump ban: not when trump was led, and not with an all-trump hand
  const best = trickLeader(trick, trump).card;
  if (lead !== trump && isTrump(best, trump) && trumps.length < hand.length) {
    allowed = allowed.filter(c => !isTrump(c, trump) || rankStrength(c, trump) > rankStrength(best, trump));
  }
  return allowed;
}
