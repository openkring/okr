import type { Signal } from '@angular/core';

// mirrors the lib path: libs/content/external-doc/util/src/i18n/<lang>.json
const PFX = '@content/external-doc/util.';

/**
 * Texts of the Google-Dokumente page. Placeholders use single braces + fill().
 * The server's error messages are main-bundle keys (`@content.externalDoc.error.*`), shown as they come.
 */
export const EXTERNAL_DOC_I18N_KEYS = {
  title:               PFX + 'title',
  intro:               PFX + 'intro',
  empty:               PFX + 'empty',
  connect:             PFX + 'connect',
  reconnect:           PFX + 'reconnect',
  reconnect_hint:      PFX + 'reconnectHint',
  disconnect:          PFX + 'disconnect',
  disconnect_confirm:  PFX + 'disconnectConfirm',
  connected_as:        PFX + 'connectedAs',
  connected_ok:        PFX + 'connectedOk',
  connect_failed:      PFX + 'connectFailed',
  native_hint:         PFX + 'nativeHint',
  link:                PFX + 'link',
  linked:              PFX + 'linked',
  picker_unavailable:  PFX + 'pickerUnavailable',
  folder_select_title: PFX + 'folderSelect.title',
  folder_select_none:  PFX + 'folderSelect.none',
  folder_unknown:      PFX + 'folderUnknown',
  last_import:         PFX + 'lastImport',
  never_imported:      PFX + 'neverImported',
  auto_chip:           PFX + 'autoChip',
  as_title:            PFX + 'actions.title',
  edit_in_google:      PFX + 'actions.editInGoogle',
  import_now:          PFX + 'actions.importNow',
  auto_on:             PFX + 'actions.autoOn',
  auto_off:            PFX + 'actions.autoOff',
  open_folder:         PFX + 'actions.openFolder',
  unlink:              PFX + 'actions.unlink',
  unlink_confirm:      PFX + 'actions.unlinkConfirm',
  cancel:              PFX + 'actions.cancel',
  imported:            PFX + 'result.imported',
  unchanged:           PFX + 'result.unchanged',
  state_ok:            PFX + 'state.ok',
  state_pending:       PFX + 'state.pending',
  state_error:         PFX + 'state.error',
  state_gone:          PFX + 'state.gone',
  state_reconnect:     PFX + 'state.reconnect',
} satisfies Record<string, string>;

export type ExternalDocI18n = { [K in keyof typeof EXTERNAL_DOC_I18N_KEYS]: Signal<string> };
