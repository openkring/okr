import { initialMarbles, Marble } from './kringdog.board';
import { Card, createDeck, deal, HAND_SIZES, partnerOf, Rank, Seat, shuffle, teamOf } from './kringdog.cards';
import { applyMove, Move, movesForCard, sevenNextParts, sevenSplits } from './kringdog.moves';

export type Phase = 'exchange' | 'play' | 'over';

export interface KringDogState {
  seed: number;
  /** cards not dealt yet; a fresh shuffled deck at every 6-card round */
  deck: Card[];
  hands: Card[][];
  marbles: Marble[];
  dealer: Seat;
  turn: Seat;
  /** 0, 1, 2 …; the hand size is HAND_SIZES[round % 5] */
  round: number;
  phase: Phase;
  /** card id each seat gives its partner in the exchange, null until given */
  given: (number | null)[];
  /** seats that discarded their hand and sit out the rest of the round */
  folded: boolean[];
  lastPlayed: { seat: Seat; card: Card; as: Rank } | null;
  winner: 0 | 1 | null;
}

export type KringDogAction =
  | { type: 'exchange'; seat: Seat; cardId: number }
  /** `as` is the card's rank, or for a Joker the rank it stands for */
  | { type: 'play'; seat: Seat; cardId: number; as: Rank; move: Move }
  | { type: 'discard'; seat: Seat };

export interface LegalPlay {
  cardId: number;
  as: Rank;
  moves: readonly Move[];
}

const SEATS: Seat[] = [0, 1, 2, 3];
const PLAIN_RANKS: Exclude<Rank, 'JOKER'>[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SEVEN = 7;

const next = (s: Seat): Seat => ((s + 1) % 4) as Seat;

/** Deals the round's cards; a 6-card round starts from a freshly shuffled full deck. */
function dealRound(seed: number, round: number, dealer: Seat, deck: Card[]): Pick<KringDogState, 'deck' | 'hands'> {
  const size = HAND_SIZES[round % HAND_SIZES.length];
  const source = round % HAND_SIZES.length === 0 ? shuffle(createDeck(), seed + round) : deck;
  const { hands, rest } = deal(source, size, next(dealer));
  return { deck: rest, hands };
}

export function newGame(seed: number, dealer: Seat = 0): KringDogState {
  return {
    seed,
    ...dealRound(seed, 0, dealer, []),
    marbles: initialMarbles(),
    dealer,
    turn: next(dealer),
    round: 0,
    phase: 'exchange',
    given: [null, null, null, null],
    folded: [false, false, false, false],
    lastPlayed: null,
    winner: null,
  };
}

function movesFor(rank: Exclude<Rank, 'JOKER'>, seat: Seat, marbles: Marble[]): Move[] {
  return rank === '7' ? sevenSplits(seat, marbles) : movesForCard(rank, seat, marbles);
}

/** Every card the seat may play now, with each rank it may stand for and its moves. Empty when it is not the seat's turn. */
export function legalPlays(s: KringDogState, seat: Seat): LegalPlay[] {
  if (s.phase !== 'play' || s.turn !== seat) return [];
  const byRank = new Map<Exclude<Rank, 'JOKER'>, Move[]>();
  const cached = (rank: Exclude<Rank, 'JOKER'>): readonly Move[] => {
    if (!byRank.has(rank)) byRank.set(rank, movesFor(rank, seat, s.marbles));
    return byRank.get(rank)!;
  };
  const plays: LegalPlay[] = [];
  for (const card of s.hands[seat]) {
    const ranks = card.rank === 'JOKER' ? PLAIN_RANKS : [card.rank];
    for (const as of ranks) {
      const moves = cached(as);
      if (moves.length > 0) plays.push({ cardId: card.id, as, moves });
    }
  }
  return plays;
}

/** Structural equality for plain data (moves): key order does not matter. */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(k => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** R10: every part, in order, is one `sevenNextParts` offers, and the parts use exactly seven steps. */
function isLegalSplit(seat: Seat, marbles: Marble[], move: Move): boolean {
  if (move.kind !== 'split' || move.parts.length === 0) return false;
  const total = move.parts.reduce((sum, p) => sum + p.steps, 0);
  if (total !== SEVEN) return false;
  return move.parts.every((part, i) =>
    sevenNextParts(seat, marbles, move.parts.slice(0, i)).some(offered => deepEqual(offered, part))
  );
}

function isLegalPlay(s: KringDogState, a: Extract<KringDogAction, { type: 'play' }>): boolean {
  const card = s.hands[a.seat].find(c => c.id === a.cardId);
  const as = a.as as Exclude<Rank, 'JOKER'>;
  if (!card || !PLAIN_RANKS.includes(as)) return false;
  if (card.rank !== 'JOKER' && card.rank !== as) return false;
  if (as === '7') return isLegalSplit(a.seat, s.marbles, a.move);
  return movesForCard(as, a.seat, s.marbles).some(m => deepEqual(m, a.move));
}

export function isLegal(s: KringDogState, a: KringDogAction): boolean {
  switch (a.type) {
    case 'exchange':
      return s.phase === 'exchange' && s.given[a.seat] === null && s.hands[a.seat].some(c => c.id === a.cardId);
    case 'play':
      return s.phase === 'play' && s.turn === a.seat && isLegalPlay(s, a);
    case 'discard':
      return s.phase === 'play' && s.turn === a.seat && legalPlays(s, a.seat).length === 0;
  }
}

/** Once all four have given, each seat swaps its given card for its partner's. */
function finishExchange(s: KringDogState): KringDogState {
  const given = s.given as number[];
  const hands = SEATS.map(seat => {
    const received = s.hands[partnerOf(seat)].find(c => c.id === given[partnerOf(seat)])!;
    return [...s.hands[seat].filter(c => c.id !== given[seat]), received];
  });
  const withHands = { ...s, hands };
  return { ...withHands, given: [null, null, null, null], phase: 'play', turn: nextToPlay(withHands, s.dealer)! };
}

/** First seat clockwise after `from` that still holds cards and has not folded (`from` itself last). */
function nextToPlay(s: Pick<KringDogState, 'hands' | 'folded'>, from: Seat): Seat | null {
  let seat = from;
  for (let k = 0; k < 4; k++) {
    seat = next(seat);
    if (s.hands[seat].length > 0 && !s.folded[seat]) return seat;
  }
  return null;
}

/** Passes the turn, or starts the next round once every hand is empty. */
function advance(s: KringDogState, from: Seat): KringDogState {
  const turn = nextToPlay(s, from);
  if (turn !== null) return { ...s, turn };
  const round = s.round + 1;
  const dealer = next(s.dealer);
  return {
    ...s,
    ...dealRound(s.seed, round, dealer, s.deck),
    round,
    dealer,
    turn: next(dealer),
    phase: 'exchange',
    folded: [false, false, false, false],
  };
}

const teamHome = (marbles: Marble[], team: 0 | 1): boolean =>
  marbles.filter(m => teamOf(m.seat) === team).every(m => m.pos.at === 'home');

/** Pure reducer; throws `Error('illegal action')` for anything `isLegal` rejects. */
export function apply(s: KringDogState, a: KringDogAction): KringDogState {
  if (!isLegal(s, a)) throw new Error('illegal action');
  switch (a.type) {
    case 'exchange': {
      const given = s.given.map((g, i) => (i === a.seat ? a.cardId : g));
      const after = { ...s, given };
      return given.every(g => g !== null) ? finishExchange(after) : after;
    }
    case 'discard': {
      const hands = s.hands.map((h, i) => (i === a.seat ? [] : h));
      const folded = s.folded.map((f, i) => i === a.seat || f);
      return advance({ ...s, hands, folded }, a.seat);
    }
    case 'play': {
      const card = s.hands[a.seat].find(c => c.id === a.cardId)!;
      const marbles = applyMove(s.marbles, a.move);
      const hands = s.hands.map((h, i) => (i === a.seat ? h.filter(c => c.id !== a.cardId) : h));
      const played: KringDogState = { ...s, marbles, hands, lastPlayed: { seat: a.seat, card, as: a.as } };
      const winner = ([0, 1] as const).find(t => teamHome(marbles, t));
      if (winner !== undefined) return { ...played, phase: 'over', winner };
      return advance(played, a.seat);
    }
  }
}
