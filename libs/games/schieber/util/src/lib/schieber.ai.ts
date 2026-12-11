import { Card, RANKS, Rank, SUITS, Seat, Side, Suit, TRUMP_MODES, TrumpMode, fullDeck, sameCard, sideOf } from './schieber.cards';
import { SchieberAction, SchieberState } from './schieber.engine';
import { PlayedCard, beats, cardPoints, isTrump, legalCards, rankStrength, trickLeader } from './schieber.rules';

/** What one seat may know: its own hand and the table. Never another seat's cards. */
export interface SeatView {
  seat: Seat;
  hand: Card[];
  announcer: Seat;
  pushed: boolean;
  trump: TrumpMode | null;
  trick: PlayedCard[];
  played: PlayedCard[];
  cardPoints: Record<Side, number>;
}

/** Pause before a computer card or choice, so people can follow the play. */
export const COMPUTER_DELAY_MS = 600;

/** Below this, an announcer pushes rather than choose. */
const CHOOSE_THRESHOLD = 38;

export function viewFor(s: SchieberState, seat: Seat): SeatView {
  return {
    seat, hand: [...s.hands[seat]], announcer: s.announcer, pushed: s.pushed, trump: s.trump,
    trick: [...s.trick], played: [...s.played], cardPoints: { ...s.cardPoints },
  };
}

// ── trump choice ────────────────────────────────────────────────────────────

const TRUMP_WEIGHT: Partial<Record<Rank, number>> = { 11: 12, 9: 9, 14: 6, 13: 4, 12: 4, 10: 3 };

/** How many top cards of a suit we hold without a gap, from the strongest down. */
function topRun(hand: Card[], suit: Suit, order: readonly Rank[]): number {
  let n = 0;
  for (const rank of order) {
    if (!hand.some(c => c.suit === suit && c.rank === rank)) break;
    n++;
  }
  return n;
}

function trumpScore(hand: Card[], mode: TrumpMode): number {
  if (mode === 'obenabe' || mode === 'undenufe') {
    const order = mode === 'obenabe' ? [...RANKS].reverse() : RANKS;
    return SUITS.reduce((sum, suit) => {
      const run = topRun(hand, suit, order);
      return sum + run * 7 + (run > 0 ? hand.filter(c => c.suit === suit).length - run : 0);
    }, 0);
  }
  return hand.reduce((sum, c) => {
    if (c.suit === mode) return sum + (TRUMP_WEIGHT[c.rank] ?? 2);
    return sum + (c.rank === 14 ? 4 : 0);
  }, 0);
}

export function computerTrump(view: SeatView): SchieberAction {
  const ranked = TRUMP_MODES.map(mode => ({ mode, score: trumpScore(view.hand, mode) }))
    .sort((x, y) => y.score - x.score);
  const best = ranked[0];
  if (!view.pushed && view.seat === view.announcer && best.score < CHOOSE_THRESHOLD) return { type: 'push', seat: view.seat };
  return { type: 'chooseTrump', seat: view.seat, trump: best.mode };
}

// ── card play ───────────────────────────────────────────────────────────────

/** Cards this seat has not seen: not in its hand, not played. */
function unseen(view: SeatView): Card[] {
  return fullDeck().filter(c => !view.hand.some(h => sameCard(h, c)) && !view.played.some(p => sameCard(p.card, c)));
}

/** No unseen card of the same suit is stronger: the card is the highest left ("Bock"). */
function isBock(card: Card, view: SeatView, trump: TrumpMode): boolean {
  return !unseen(view).some(c => c.suit === card.suit && rankStrength(c, trump) > rankStrength(card, trump));
}

const byPointsThenStrength = (trump: TrumpMode) => (x: Card, y: Card) =>
  cardPoints(x, trump) - cardPoints(y, trump) || rankStrength(x, trump) - rankStrength(y, trump);

/** The cheapest card to give away: non-trump first, fewest points, weakest. */
function discard(cards: Card[], trump: TrumpMode): Card {
  const plain = cards.filter(c => !isTrump(c, trump));
  return [...(plain.length ? plain : cards)].sort(byPointsThenStrength(trump))[0];
}

function lead(view: SeatView, legal: Card[], trump: TrumpMode): Card {
  const trumpsOut = unseen(view).some(c => isTrump(c, trump));
  const myTrumps = legal.filter(c => isTrump(c, trump));
  const bockTrump = myTrumps.find(c => isBock(c, view, trump));
  if (trumpsOut && bockTrump) return bockTrump;
  const bock = legal.filter(c => !isTrump(c, trump) && isBock(c, view, trump))
    .sort((x, y) => cardPoints(y, trump) - cardPoints(x, trump))[0];
  if (bock) return bock;
  return discard(legal, trump);
}

function follow(view: SeatView, legal: Card[], trump: TrumpMode): Card {
  const trick = view.trick;
  const best = trickLeader(trick, trump);
  const leadSuit = trick[0].card.suit;
  const last = trick.length === 3;
  const partnerHolds = sideOf(best.seat) === sideOf(view.seat);
  const partnerSafe = partnerHolds && (last || isBock(best.card, view, trump));

  if (partnerSafe) {
    const plain = legal.filter(c => !isTrump(c, trump));
    const pool = plain.length ? plain : legal;
    return [...pool].sort((x, y) => cardPoints(y, trump) - cardPoints(x, trump) || rankStrength(x, trump) - rankStrength(y, trump))[0];
  }
  if (partnerHolds) return discard(legal, trump);

  const winners = legal.filter(c => beats(c, best.card, leadSuit, trump))
    .sort((x, y) => Number(isTrump(x, trump)) - Number(isTrump(y, trump)) || rankStrength(x, trump) - rankStrength(y, trump));
  const trickPoints = trick.reduce((sum, p) => sum + cardPoints(p.card, trump), 0);
  if (winners.length) {
    const cheapest = winners[0];
    const usesTrump = isTrump(cheapest, trump) && leadSuit !== trump;
    if (last) {
      if (!usesTrump || trickPoints >= 10) return cheapest;
    } else {
      const safe = winners.find(c => isBock(c, view, trump));
      if (safe && (!isTrump(safe, trump) || trickPoints >= 10)) return safe;
      if (trickPoints >= 10) return winners[winners.length - 1];
    }
  }
  return discard(legal, trump);
}

export function computerCard(view: SeatView): Card {
  const trump = view.trump as TrumpMode;
  const legal = legalCards(view.hand, view.trick, trump);
  if (legal.length === 1) return legal[0];
  return view.trick.length === 0 ? lead(view, legal, trump) : follow(view, legal, trump);
}
