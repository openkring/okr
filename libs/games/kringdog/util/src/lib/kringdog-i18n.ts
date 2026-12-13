import type { Signal } from '@angular/core';

const PFX = '@games/kringdog/feature.';

/** Keys only; the German strings (de.json) belong to the feature lib. {params} are filled with fill(). */
export const KRINGDOG_I18N_KEYS = {
  title:               PFX + 'title',

  setup_title:         PFX + 'setup.title',
  mode_solo:           PFX + 'setup.mode_solo',
  mode_with:           PFX + 'setup.mode_with',
  mode_against:        PFX + 'setup.mode_against',
  mode_four:           PFX + 'setup.mode_four',
  invite:              PFX + 'setup.invite',
  start:               PFX + 'setup.start',

  your_turn:           PFX + 'play.your_turn',
  give_partner_card:   PFX + 'play.give_partner_card',
  discard:             PFX + 'play.discard',
  last_card:           PFX + 'play.last_card',
  computer_n:          PFX + 'play.computer_n',
  you:                 PFX + 'play.you',
  partner:             PFX + 'play.partner',
  team_won:            PFX + 'play.team_won',
  team_lost:           PFX + 'play.team_lost',
  turn_of:             PFX + 'play.turn_of',
  no_move:             PFX + 'play.no_move',
  wait_exchange:       PFX + 'play.wait_exchange',
  choose_marble:       PFX + 'play.choose_marble',
  play_again:          PFX + 'play.play_again',
  new_game:            PFX + 'play.new_game',
  new_game_confirm:    PFX + 'play.new_game_confirm',
  rules_button:        PFX + 'play.rules_button',
  seat_n:              PFX + 'play.seat_n',
  card_joker:          PFX + 'play.card_joker',

  choose_one:          PFX + 'choose.one',
  choose_eleven:       PFX + 'choose.eleven',
  choose_out:          PFX + 'choose.out',
  choose_forward:      PFX + 'choose.forward',
  choose_back:         PFX + 'choose.back',
  choose_joker_as:     PFX + 'choose.joker_as',
  choose_seven_left:   PFX + 'choose.seven_left',
  choose_undo:         PFX + 'choose.undo',
  choose_how:          PFX + 'choose.how',
  choose_into_home:    PFX + 'choose.into_home',
  choose_along_ring:   PFX + 'choose.along_ring',
  choose_swap:         PFX + 'choose.swap',

  live_waiting:        PFX + 'live.waiting',
  live_declined:       PFX + 'live.declined',
  live_away:           PFX + 'live.away',
  live_computer_plays: PFX + 'live.computer_plays',
  live_aborted:        PFX + 'live.aborted',

  rules_title:         PFX + 'rules.title',
  rules_goal_title:    PFX + 'rules.goal.title',
  rules_goal_body:     PFX + 'rules.goal.body',
  rules_board_title:   PFX + 'rules.board.title',
  rules_board_body:    PFX + 'rules.board.body',
  rules_deal_title:    PFX + 'rules.deal.title',
  rules_deal_body:     PFX + 'rules.deal.body',
  rules_cards_title:   PFX + 'rules.cards.title',
  rules_cards_body:    PFX + 'rules.cards.body',
  /** one row each in the card table of the rules modal */
  rules_card_ace:      PFX + 'rules.cards.ace',
  rules_card_king:     PFX + 'rules.cards.king',
  rules_card_queen:    PFX + 'rules.cards.queen',
  rules_card_jack:     PFX + 'rules.cards.jack',
  rules_card_four:     PFX + 'rules.cards.four',
  rules_card_seven:    PFX + 'rules.cards.seven',
  rules_card_number:   PFX + 'rules.cards.number',
  rules_card_joker:    PFX + 'rules.cards.joker',
  rules_blocking_title: PFX + 'rules.blocking.title',
  rules_blocking_body: PFX + 'rules.blocking.body',
  rules_sending_title: PFX + 'rules.sending.title',
  rules_sending_body:  PFX + 'rules.sending.body',
  rules_home_title:    PFX + 'rules.home.title',
  rules_home_body:     PFX + 'rules.home.body',
  rules_helping_title: PFX + 'rules.helping.title',
  rules_helping_body:  PFX + 'rules.helping.body',
  rules_winning_title: PFX + 'rules.winning.title',
  rules_winning_body:  PFX + 'rules.winning.body',
} as const satisfies Record<string, string>;

export type KringDogI18n = { [K in keyof typeof KRINGDOG_I18N_KEYS]: Signal<string> };

/** The invitation toast of `provideKringDogInvites()` (games-kringdog-invites); strings in the feature lib's json. */
export const KRINGDOG_INVITE_I18N_KEYS = {
  text:    PFX + 'invite.text',
  accept:  PFX + 'invite.accept',
  decline: PFX + 'invite.decline',
  expired: PFX + 'invite.expired',
} as const satisfies Record<string, string>;
