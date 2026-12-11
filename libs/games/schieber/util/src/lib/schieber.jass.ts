import { DEFAULT_JASS_CONFIG, JassGame, JassHand, JassPlayer, createGame, winner } from '@okr/games-jasstafel-util';

import { Seat, Side, TrumpMode } from './schieber.cards';
import { TRUMP_MULTIPLIER } from './schieber.rules';

/** One finished hand, in the shape Jasstafel scores (points before the multiplier). */
export interface SchieberHandResult {
  trumpMaker: Seat;
  trump: TrumpMode;
  cardPoints: Record<Side, number>;
  weis: Record<Side, number>;
  stoeckSide?: Side;
  matchSide?: Side;
}

export function toJassHand(r: SchieberHandResult): JassHand {
  return {
    trumpMakerIdx: r.trumpMaker,
    trump: '',
    multiplier: TRUMP_MULTIPLIER[r.trump],
    cardPoints: { ...r.cardPoints },
    weis: { ...r.weis },
    stoeckSideId: r.stoeckSide,
    matchSideId: r.matchSide,
  };
}

export function toJassGame(id: string, players: JassPlayer[], hands: SchieberHandResult[], startedAt: string, finishedAt?: string): JassGame {
  const game = createGame('schieber', players, DEFAULT_JASS_CONFIG, { id, now: startedAt });
  return { ...game, hands: hands.map(toJassHand), finishedAt };
}

/**
 * The winning side once a side has reached the target, decided by Jasstafel's own race rule
 * (within the deciding hand: Stöck, then Weis, then cards), so the game and its history entry agree.
 */
export function gameWinner(hands: SchieberHandResult[]): Side | null {
  const w = winner(toJassGame('', [], hands, ''));
  return w === 'a' || w === 'b' ? w : null;
}
