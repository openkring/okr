import type { Signal } from '@angular/core';

/** The texts live in `libs/video/feature/src/i18n/<lang>.json` (lazy scope `video/feature`). */
const PFX = '@video/feature.';

export const VIDEO_I18N_KEYS = {
  title_event:        PFX + 'title.event',
  title_call:         PFX + 'title.call',
  open_new_window:    PFX + 'openNewWindow',
  phone_notice:       PFX + 'phoneNotice',
  fallback_hint:      PFX + 'fallbackHint',
  fallback_hint_call: PFX + 'fallbackHintCall',
  person_add:         PFX + 'personAdd',
  status_ringing:     PFX + 'status.ringing',
  status_joined:      PFX + 'status.joined',
  status_declined:    PFX + 'status.declined',
  status_noAnswer:    PFX + 'status.noAnswer',
  status_left:        PFX + 'status.left',
  nobody_answered:    PFX + 'nobodyAnswered',
  hang_up:            PFX + 'hangUp',
  invite_no_account:  PFX + 'invite.noAccount',
  invite_ended:       PFX + 'invite.ended',
  invite_error:       PFX + 'invite.error',
  invite_busy:        PFX + 'invite.busy',
  invite_busy_some:   PFX + 'invite.busySome',
  ringing_message:    PFX + 'ringing.message',
  ringing_accept:     PFX + 'ringing.accept',
  ringing_decline:    PFX + 'ringing.decline',
  ringing_unavailable: PFX + 'ringing.unavailable',
  answer_ended:       PFX + 'answer.ended',
  answer_error:       PFX + 'answer.error',
  answer_connecting:  PFX + 'answer.connecting',
  link_running:       PFX + 'link.running',
  link_ringing:       PFX + 'link.ringing',
  link_join:          PFX + 'link.join',
} satisfies Record<string, string>;

export type VideoI18n = { [K in keyof typeof VIDEO_I18N_KEYS]: Signal<string> };
