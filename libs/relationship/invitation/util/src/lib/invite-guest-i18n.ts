import { Signal } from '@angular/core';

/**
 * Die Beschriftungen des Modals «Gast per E-Mail einladen». Aufgeloest vom CalEventStore aus
 * CALEVENT_I18N_KEYS; Label und Platzhalter der Nachricht sind dieselben wie beim Einladen von Personen,
 * der Hinweis darunter ist eigen (er spricht vom Gast, nicht von allen Eingeladenen).
 */
export type InviteGuestI18n = {
  invite_guest_title: Signal<string>;
  /** replaces the title on small screens */
  invite_guest_short_title: Signal<string>;
  /** the save button of the change confirmation — an invitation is sent, not saved */
  invite_guest_send: Signal<string>;
  first_name_label: Signal<string>;
  last_name_label: Signal<string>;
  email_label: Signal<string>;
  invite_message_label: Signal<string>;
  invite_message_placeholder: Signal<string>;
  invite_guest_message_helper: Signal<string>;
  cancel: Signal<string>;
};
