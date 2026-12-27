import { Signal } from '@angular/core';

const PFX = '@calendar/calevent/feature.';

/** The «Kalender synchronisieren» modal of the Google calendar sync (spec 1.244). */
export const GOOGLE_SYNC_I18N_KEYS = {
  title:              PFX + 'googleSync.title',
  intro:              PFX + 'googleSync.intro',
  data_title:         PFX + 'googleSync.data.title',
  data_events:        PFX + 'googleSync.data.events',
  data_organisers:    PFX + 'googleSync.data.organisers',
  data_comments:      PFX + 'googleSync.data.comments',
  private_account:    PFX + 'googleSync.privateAccount',
  connect:            PFX + 'googleSync.connect',
  reconnect:          PFX + 'googleSync.reconnect',
  native_hint:        PFX + 'googleSync.nativeHint',
  connecting:         PFX + 'googleSync.connecting',
  connected:          PFX + 'googleSync.connected',
  connect_failed:     PFX + 'googleSync.connectFailed',
  account:            PFX + 'googleSync.account',
  last_sync:          PFX + 'googleSync.lastSync',
  never:              PFX + 'googleSync.never',
  status:             PFX + 'googleSync.status.label',
  status_active:      PFX + 'googleSync.status.active',
  status_error:       PFX + 'googleSync.status.error',
  status_revoked:     PFX + 'googleSync.status.revoked',
  revoked_hint:       PFX + 'googleSync.revokedHint',
  sync_now:           PFX + 'googleSync.syncNow',
  syncing:            PFX + 'googleSync.syncing',
  synced:             PFX + 'googleSync.synced',
  disconnect:         PFX + 'googleSync.disconnect.label',
  disconnect_confirm: PFX + 'googleSync.disconnect.confirm',
  disconnected:       PFX + 'googleSync.disconnect.conf',
  answer_hint:        PFX + 'googleSync.answerHint',
  apple_title:        PFX + 'googleSync.apple.title',
  apple_account:      PFX + 'googleSync.apple.account',
  apple_select:       PFX + 'googleSync.apple.select',
  outlook_title:      PFX + 'googleSync.outlook.title',
  outlook_text:       PFX + 'googleSync.outlook.text',
  // one per GOOGLE_SYNC_ERROR_CODES
  error_notAllowed:   PFX + 'sync.error.notAllowed',
  error_invalid:      PFX + 'sync.error.invalid',
  error_grantInvalid: PFX + 'sync.error.grantInvalid',
  error_reconnect:    PFX + 'sync.error.reconnect',
  error_busy:         PFX + 'sync.error.busy',
  error_failed:       PFX + 'sync.error.failed',
  ok: '@ok',
  cancel: '@cancel',
};

export type GoogleSyncI18n = { [K in keyof typeof GOOGLE_SYNC_I18N_KEYS]: Signal<string> };
