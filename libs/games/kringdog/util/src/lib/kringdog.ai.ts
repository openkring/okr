import { Marble, RING, startOf } from './kringdog.board';
import { Card, partnerOf, Rank, Seat, teamOf } from './kringdog.cards';
import { KringDogAction, KringDogState, legalPlays } from './kringdog.engine';
import { applyMove } from './kringdog.moves';

/** Scores the computer weighs; larger is better. Ties go to the earlier entry of `legalPlays`. */
const W_HOME = 100;
const W_KICK_OPPONENT = 60;
/** A team marble in the kennel: covers both "not out yet" and "was kicked"; leaving it nets positive. */
const W_KENNEL = 80;
const W_OUT = 20;
/** Extra pull to get marbles out; scales with marbles out and marbles still waiting in the kennel. */
const W_OUT_FEW = 30;
const W_DISTANCE = 0.5;
const W_DANGER = 12;
/** How far ahead of an opponent marble a marble counts as exposed. */
const DANGER_REACH = 13;
const W_BLOCK = 15;
/** Cost of spending a card that is worth keeping. */
const KEEP_COST: Partial<Record<Rank, number>> = { J: 4, '4': 3, '7': 5, JOKER: 12 };

/** Cards the computer gives away last (higher = keep). */
const KEEP_VALUE: Record<Rank, number> = {
  JOKER: 10, A: 9, K: 9, '7': 7, J: 6, '4': 5, Q: 4, '10': 3, '9': 3, '8': 3, '6': 2, '5': 2, '3': 1, '2': 1,
};
const GIFT_RANKS: Rank[] = ['A', 'K', 'JOKER'];

/** The state as the computer at `seat` may see it: every other hand, the deck and the seed are hidden. */
function viewFor(s: KringDogState, seat: Seat): KringDogState {
  return { ...s, hands: s.hands.map((h, i) => (i === seat ? h : [])), deck: [], seed: 0 };
}

/** Holes still to walk before the marble reaches its home; a marble on its start hole has the whole ring to go. */
function distanceToHome(m: Marble): number {
  if (m.pos.at !== 'ring') return 0;
  const d = (startOf(m.seat) - m.pos.i + RING) % RING;
  return d === 0 ? RING : d;
}

function boardScore(marbles: Marble[], seat: Seat): number {
  const team = teamOf(seat);
  const opponents = marbles.filter(m => teamOf(m.seat) !== team && m.pos.at === 'ring');
  let score = 0;
  let out = 0;
  let kennel = 0;
  for (const m of marbles) {
    if (teamOf(m.seat) !== team) {
      if (m.pos.at === 'kennel') score += W_KICK_OPPONENT;
      continue;
    }
    if (m.pos.at === 'kennel') {
      score -= W_KENNEL;
      kennel++;
    } else if (m.pos.at === 'home') {
      score += W_HOME;
      out++;
    } else {
      out++;
      score += W_OUT - W_DISTANCE * distanceToHome(m);
      for (const o of opponents) {
        if (o.pos.at !== 'ring') continue;
        const gap = (m.pos.i - o.pos.i + RING) % RING;
        if (gap < 1 || gap > DANGER_REACH) continue;
        if (m.blocking) score += W_BLOCK;
        else score -= (W_DANGER * (DANGER_REACH + 1 - gap)) / DANGER_REACH;
      }
    }
  }
  score += (W_OUT_FEW * out * kennel) / 4;
  return score;
}

/** Pause before each computer action, so the table stays readable. */
export const KRINGDOG_COMPUTER_DELAY_MS = 700;

/** Card the seat gives its partner: an Ace/King/Joker when the partner has no marble out, else the least useful card. */
export function chooseExchange(s: KringDogState, seat: Seat): number {
  const hand = viewFor(s, seat).hands[seat];
  const partner = partnerOf(seat);
  const partnerOut = s.marbles.some(m => m.seat === partner && m.pos.at !== 'kennel');
  if (!partnerOut) {
    for (const rank of GIFT_RANKS) {
      const gift = hand.find(c => c.rank === rank);
      if (gift) return gift.id;
    }
  }
  let worst: Card = hand[0];
  for (const c of hand) if (KEEP_VALUE[c.rank] < KEEP_VALUE[worst.rank]) worst = c;
  return worst.id;
}

/** Best legal play by board score less the card's keep cost, or a discard when nothing is legal. Reads only `hands[seat]`. */
export function chooseAction(s: KringDogState, seat: Seat): KringDogAction {
  const view = viewFor(s, seat);
  if (view.phase === 'exchange') return { type: 'exchange', seat, cardId: chooseExchange(view, seat) };
  const plays = legalPlays(view, seat);
  if (plays.length === 0) return { type: 'discard', seat };
  let best: KringDogAction | null = null;
  let bestScore = -Infinity;
  for (const play of plays) {
    const card = view.hands[seat].find(c => c.id === play.cardId)!;
    const cost = KEEP_COST[card.rank] ?? 0;
    for (const move of play.moves) {
      const score = boardScore(applyMove(view.marbles, move), seat) - cost;
      if (score > bestScore) {
        bestScore = score;
        best = { type: 'play', seat, cardId: play.cardId, as: play.as, move };
      }
    }
  }
  // `plays` is non-empty and every entry has at least one move, so `best` is set.
  return best!;
}
