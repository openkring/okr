import type { Signal } from '@angular/core';

const PFX = '@games/schieber/feature.';

/** {params} are filled with fill(). */
export const SCHIEBER_I18N_KEYS = {
  title:            PFX + 'title',
  new_game:         PFX + 'action.new_game',
  new_game_confirm: PFX + 'action.new_game_confirm',
  next_hand:        PFX + 'action.next_hand',
  push:             PFX + 'action.push',
  view_jasstafel:   PFX + 'action.view_jasstafel',

  your_turn:        PFX + 'play.your_turn',
  turn_of:          PFX + 'play.turn_of',
  choose_trump:     PFX + 'play.choose_trump',
  partner_chooses:  PFX + 'play.partner_chooses',
  trump:            PFX + 'play.trump',
  last_trick:       PFX + 'play.last_trick',
  computer:         PFX + 'play.computer',
  you:              PFX + 'play.you',
  weis_seat:        PFX + 'play.weis_seat',

  trump_eicheln:    PFX + 'trump.eicheln',
  trump_rosen:      PFX + 'trump.rosen',
  trump_schellen:   PFX + 'trump.schellen',
  trump_schilten:   PFX + 'trump.schilten',
  trump_obenabe:    PFX + 'trump.obenabe',
  trump_undenufe:   PFX + 'trump.undenufe',

  team_us:          PFX + 'score.team_us',
  team_them:        PFX + 'score.team_them',
  this_hand:        PFX + 'score.this_hand',
  weis:             PFX + 'score.weis',
  stoeck:           PFX + 'score.stoeck',
  match:            PFX + 'score.match',
  hand_done:        PFX + 'score.hand_done',
  game_done:        PFX + 'score.game_done',
  won:              PFX + 'score.won',
  lost:             PFX + 'score.lost',
  saved:            PFX + 'score.saved',
  storage_failed:   PFX + 'score.storage_failed',
} as const;

export type SchieberI18n = { [K in keyof typeof SCHIEBER_I18N_KEYS]: Signal<string> };
