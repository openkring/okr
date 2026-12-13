import type { Signal } from '@angular/core';

const PFX = '@games/schieber/feature.';

/** {params} are filled with fill(). */
export const SCHIEBER_I18N_KEYS = {
  title:            PFX + 'title',

  rules_title:      PFX + 'rules.title',
  rules_goal:       PFX + 'rules.goal',
  rules_trump:      PFX + 'rules.trump',
  rules_play:       PFX + 'rules.play',
  rules_points:     PFX + 'rules.points',
  rules_mult:       PFX + 'rules.mult',
  rules_weis:       PFX + 'rules.weis',
  rules_settings:   PFX + 'rules.settings',
  new_game:         PFX + 'action.new_game',
  new_game_confirm: PFX + 'action.new_game_confirm',
  next_hand:        PFX + 'action.next_hand',
  push:             PFX + 'action.push',

  your_turn:        PFX + 'play.your_turn',
  turn_of:          PFX + 'play.turn_of',
  choose_trump:     PFX + 'play.choose_trump',
  partner_chooses:  PFX + 'play.partner_chooses',
  trump:            PFX + 'play.trump',
  last_trick:       PFX + 'play.last_trick',
  computer:         PFX + 'play.computer',
  you:              PFX + 'play.you',
  weis_announced:   PFX + 'play.weis_announced',
  weis_sequence:    PFX + 'play.weis_sequence',
  weis_four:        PFX + 'play.weis_four',
  partner_pushed:   PFX + 'play.partner_pushed',
  starts:           PFX + 'play.starts',
  pushed:           PFX + 'play.pushed',

  trump_eicheln:    PFX + 'trump.eicheln',
  trump_rosen:      PFX + 'trump.rosen',
  trump_schellen:   PFX + 'trump.schellen',
  trump_schilten:   PFX + 'trump.schilten',
  trump_obenabe:    PFX + 'trump.obenabe',
  trump_undenufe:   PFX + 'trump.undenufe',
  trump_fr_eicheln: PFX + 'trump_fr.eicheln',
  trump_fr_rosen:   PFX + 'trump_fr.rosen',
  trump_fr_schellen: PFX + 'trump_fr.schellen',
  trump_fr_schilten: PFX + 'trump_fr.schilten',
  deck_de:          PFX + 'deck.de',
  deck_fr:          PFX + 'deck.fr',

  settings_title:   PFX + 'settings.title',
  settings_cards:   PFX + 'settings.cards',
  settings_multipliers: PFX + 'settings.multipliers',
  mult_classic:     PFX + 'settings.mult_classic',
  mult_single:      PFX + 'settings.mult_single',
  settings_target:  PFX + 'settings.target',
  settings_target_helper: PFX + 'settings.target_helper',
  settings_weis:    PFX + 'settings.weis',
  save:             PFX + 'settings.save',

  team_us:          PFX + 'score.team_us',
  team_them:        PFX + 'score.team_them',
  this_hand:        PFX + 'score.this_hand',
  weis:             PFX + 'score.weis',
  stoeck:           PFX + 'score.stoeck',
  match:            PFX + 'score.match',
  hand_done:        PFX + 'score.hand_done',
  game_done:        PFX + 'score.game_done',
  hand_no:          PFX + 'score.hand_no',
  total:            PFX + 'score.total',
  won:              PFX + 'score.won',
  lost:             PFX + 'score.lost',
  saved:            PFX + 'score.saved',
  storage_failed:   PFX + 'score.storage_failed',

  with_partner:     PFX + 'action.with_partner',
  leave:            PFX + 'action.leave',
  leave_confirm:    PFX + 'action.leave_confirm',
  back_to_solo:     PFX + 'action.back_to_solo',
  cancel:           PFX + 'action.cancel',
  waiting_for:      PFX + 'live.waiting_for',
  waiting_host:     PFX + 'live.waiting_host',
  no_account:       PFX + 'live.no_account',
  partner_declined: PFX + 'live.partner_declined',
  partner_away:     PFX + 'live.partner_away',
  partner_replaced: PFX + 'live.partner_replaced',
  partner_left:     PFX + 'live.partner_left',
  aborted_text:     PFX + 'live.aborted_text',
  invite_failed:    PFX + 'live.invite_failed',
  no_answer:        PFX + 'live.no_answer',
  you_replaced:     PFX + 'live.you_replaced',
} as const;

/** The invitation toast's texts, resolved by the app-level listener (`games-schieber-invites`). */
export const SCHIEBER_INVITE_I18N_KEYS = {
  text:             PFX + 'invite.text',
  accept:           PFX + 'invite.accept',
  decline:          PFX + 'invite.decline',
  expired:          PFX + 'invite.expired',
} as const;

export type SchieberInviteI18n = { [K in keyof typeof SCHIEBER_INVITE_I18N_KEYS]: Signal<string> };

export type SchieberI18n = { [K in keyof typeof SCHIEBER_I18N_KEYS]: Signal<string> };
