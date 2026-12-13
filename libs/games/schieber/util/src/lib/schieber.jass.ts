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
  /** the multiplier the hand counted with; a hand stored before the setting existed counts as its trump says */
  multiplier?: number;
}

export function toJassHand(r: SchieberHandResult): JassHand {
  return {
    trumpMakerIdx: r.trumpMaker,
    trump: '',
    multiplier: r.multiplier ?? TRUMP_MULTIPLIER[r.trump],
    cardPoints: { ...r.cardPoints },
    weis: { ...r.weis },
    stoeckSideId: r.stoeckSide,
    matchSideId: r.matchSide,
  };
}

export function toJassGame(id: string, players: JassPlayer[], hands: SchieberHandResult[], startedAt: string, finishedAt?: string, target = DEFAULT_JASS_CONFIG.schieberTarget): JassGame {
  const game = createGame('schieber', players, { ...DEFAULT_JASS_CONFIG, schieberTarget: target }, { id, now: startedAt });
  return { ...game, hands: hands.map(toJassHand), finishedAt };
}

/**
 * The winning side once a side has reached the target, decided by Jasstafel's own race rule
 * (within the deciding hand: Stöck, then Weis, then cards), so the game and its history entry agree.
 */
export function gameWinner(hands: SchieberHandResult[], target = DEFAULT_JASS_CONFIG.schieberTarget): Side | null {
  const w = winner(toJassGame('', [], hands, '', undefined, target));
  return w === 'a' || w === 'b' ? w : null;
}
