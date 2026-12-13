import { totals as jassTotals } from '@okr/games-jasstafel-util';

import { Card, SEATS, Seat, Side, TrumpMode, createRng, deal, nextSeat, partnerOf, sameCard, sideOf, sortHand } from './schieber.cards';
import { SchieberHandResult, gameWinner, toJassGame } from './schieber.jass';
import { PlayedCard, cardPoints, legalCards, trickWinner } from './schieber.rules';
import { LEGACY_SCHIEBER_RULES, SchieberRules, trumpMultiplier } from './schieber.settings';
import { Weis, bestWeisSide, findWeis, weisTotal } from './schieber.weis';

export type SchieberPhase = 'trump' | 'play' | 'handDone' | 'gameDone';

export interface SchieberState {
  id: string;
  seed: number;
  /** 0-based number of the hand being played */
  handNo: number;
  /** the cards still held, per seat */
  hands: Card[][];
  /** who chooses trump (or pushes) this hand, and leads the first trick */
  announcer: Seat;
  pushed: boolean;
  trumpMaker: Seat | null;
  trump: TrumpMode | null;
  phase: SchieberPhase;
  turn: Seat;
  trick: PlayedCard[];
  lastTrick: PlayedCard[] | null;
  /** every card played in this hand, in order */
  played: PlayedCard[];
  cardPoints: Record<Side, number>;
  tricksWon: Record<Side, number>;
  /** every seat's Weis, found when trump is chosen */
  declared: { seat: Seat; weis: Weis[] }[];
  /** the side that scores its Weis; decided once the first trick is complete */
  weisSide: Side | null;
  stoeckSide: Side | null;
  results: SchieberHandResult[];
  winner: Side | null;
  startedAt: string;
  /** the rules of this Partie; absent on a game stored before they existed (see `rulesOf`) */
  rules?: SchieberRules;
}

export const rulesOf = (s: Pick<SchieberState, 'rules'>): SchieberRules => s.rules ?? LEGACY_SCHIEBER_RULES;

export type SchieberAction =
  | { type: 'push'; seat: Seat }
  | { type: 'chooseTrump'; seat: Seat; trump: TrumpMode }
  | { type: 'playCard'; seat: Seat; card: Card }
  | { type: 'nextHand' };

export class SchieberRuleError extends Error {
  constructor(public readonly code: string) {
    super(`Schieber: ${code}`);
    this.name = 'SchieberRuleError';
  }
}

const zero = (): Record<Side, number> => ({ a: 0, b: 0 });

function freshHand(seed: number, handNo: number, announcer: Seat): Pick<SchieberState,
  'handNo' | 'hands' | 'announcer' | 'pushed' | 'trumpMaker' | 'trump' | 'phase' | 'turn' | 'trick' | 'lastTrick' | 'played' | 'cardPoints' | 'tricksWon' | 'declared' | 'weisSide' | 'stoeckSide'> {
  return {
    handNo, hands: deal(seed + handNo), announcer, pushed: false, trumpMaker: null, trump: null, phase: 'trump',
    turn: announcer, trick: [], lastTrick: null, played: [], cardPoints: zero(), tricksWon: zero(), declared: [],
    weisSide: null, stoeckSide: null,
  };
}

export function createSchieber(seed: number, opts: { id?: string; now?: string; rules?: SchieberRules } = {}): SchieberState {
  const announcer = Math.floor(createRng(seed + 7919)() * 4) as Seat;
  return {
    id: opts.id ?? globalThis.crypto.randomUUID(),
    seed,
    ...freshHand(seed, 0, announcer),
    results: [],
    winner: null,
    startedAt: opts.now ?? '',
    rules: opts.rules ?? LEGACY_SCHIEBER_RULES,
  };
}

/** Who must act in the trump phase: the announcer, or the partner after a push. */
export const trumpChooser = (s: SchieberState): Seat => (s.pushed ? partnerOf(s.announcer) : s.announcer);

function weisOfSide(s: SchieberState, side: Side): number {
  if (s.weisSide !== side) return 0;
  return s.declared.filter(d => sideOf(d.seat) === side).reduce((sum, d) => sum + weisTotal(d.weis), 0);
}

/** The running hand as Jasstafel would score it, for the score strip. */
export function currentHandResult(s: SchieberState): SchieberHandResult {
  const matchSide = s.tricksWon.a === 9 ? 'a' : s.tricksWon.b === 9 ? 'b' : undefined;
  const trump = s.trump ?? 'eicheln';
  return {
    trumpMaker: s.trumpMaker ?? s.announcer,
    trump,
    multiplier: trumpMultiplier(rulesOf(s).multipliers, trump),
    cardPoints: { ...s.cardPoints },
    weis: { a: weisOfSide(s, 'a'), b: weisOfSide(s, 'b') },
    stoeckSide: s.stoeckSide ?? undefined,
    matchSide,
  };
}

/** Points of the completed hands, multiplied, per side. */
export function schieberTotals(s: SchieberState): Record<Side, number> {
  const t = jassTotals(toJassGame('', [], s.results, ''));
  return { a: t['a'] ?? 0, b: t['b'] ?? 0 };
}

/** One completed hand as shown on the score sheet: its trump, the side that made it, and the points (multiplied). */
export interface SchieberHandScore {
  trump: TrumpMode;
  trumpSide: Side;
  points: Record<Side, number>;
  matchSide: Side | null;
}

/** The completed hands of the running Partie, in order, each with its own (multiplied) points. */
export function schieberHandScores(s: SchieberState): SchieberHandScore[] {
  let before = { a: 0, b: 0 };
  return s.results.map((r, i) => {
    const after = schieberTotals({ ...s, results: s.results.slice(0, i + 1) });
    const points = { a: after.a - before.a, b: after.b - before.b };
    before = after;
    return { trump: r.trump, trumpSide: sideOf(r.trumpMaker), points, matchSide: r.matchSide ?? null };
  });
}

function playCard(s: SchieberState, seat: Seat, card: Card): SchieberState {
  const trump = s.trump as TrumpMode;
  const hand = s.hands[seat];
  if (!hand.some(c => sameCard(c, card))) throw new SchieberRuleError('card_not_held');
  if (!legalCards(hand, s.trick, trump).some(c => sameCard(c, card))) throw new SchieberRuleError('card_not_allowed');

  const hands = s.hands.map((h, i) => (i === seat ? h.filter(c => !sameCard(c, card)) : h));
  const played = [...s.played, { seat, card }];
  let trick = [...s.trick, { seat, card }];
  let { stoeckSide, weisSide, lastTrick } = s;

  // Stöck: counted when its holder plays the second of König and Ober of trump
  if (rulesOf(s).weis && card.suit === trump && (card.rank === 12 || card.rank === 13)) {
    const otherRank = card.rank === 12 ? 13 : 12;
    if (played.some(p => p.seat === seat && p.card.suit === trump && p.card.rank === otherRank)) stoeckSide = sideOf(seat);
  }

  let turn = nextSeat(seat);
  const cardPts = { ...s.cardPoints };
  const tricksWon = { ...s.tricksWon };
  if (trick.length === 4) {
    const winnerSeat = trickWinner(trick, trump);
    const side = sideOf(winnerSeat);
    const last = played.length === 36;
    cardPts[side] += trick.reduce((sum, p) => sum + cardPoints(p.card, trump), 0) + (last ? 5 : 0);
    tricksWon[side] += 1;
    lastTrick = trick;
    trick = [];
    turn = winnerSeat;
    if (played.length === 4) weisSide = bestWeisSide(s.declared, trump, s.announcer);
  }

  const next: SchieberState = { ...s, hands, played, trick, lastTrick, turn, cardPoints: cardPts, tricksWon, stoeckSide, weisSide };
  if (played.length < 36) return next;

  const results = [...s.results, currentHandResult(next)];
  const winner = gameWinner(results, rulesOf(s).target);
  return { ...next, results, winner, phase: winner ? 'gameDone' : 'handDone' };
}

/** Pure: the state after `action`, or a `SchieberRuleError` when the action breaks a rule. */
export function apply(s: SchieberState, action: SchieberAction): SchieberState {
  switch (action.type) {
    case 'push':
      if (s.phase !== 'trump' || s.pushed || action.seat !== s.announcer) throw new SchieberRuleError('push_not_allowed');
      return { ...s, pushed: true, turn: partnerOf(s.announcer) };

    case 'chooseTrump': {
      if (s.phase !== 'trump' || action.seat !== trumpChooser(s)) throw new SchieberRuleError('trump_not_yours');
      const trump = action.trump;
      return {
        ...s,
        trump,
        trumpMaker: action.seat,
        phase: 'play',
        turn: s.announcer,
        hands: s.hands.map(h => sortHand(h, trump)),
        declared: rulesOf(s).weis ? SEATS.map(seat => ({ seat, weis: findWeis(s.hands[seat]) })) : [],
      };
    }

    case 'playCard':
      if (s.phase !== 'play') throw new SchieberRuleError('not_playing');
      if (action.seat !== s.turn) throw new SchieberRuleError('not_your_turn');
      return playCard(s, action.seat, action.card);

    case 'nextHand':
      if (s.phase !== 'handDone') throw new SchieberRuleError('hand_not_done');
      return { ...s, ...freshHand(s.seed, s.handNo + 1, nextSeat(s.announcer)) };
  }
}

