import { Signal } from '@angular/core';

import { PFX } from './scope';

/** i18n keys of the drawing list, editor, edit modal and picker (resolved via `I18nService.translateAll`). */
export const DRAWING_FEATURE_I18N_KEYS = {
  drawings: PFX + 'list.title',
  empty: PFX + 'list.empty',
  col_name: PFX + 'list.colName',
  col_updated: PFX + 'list.colUpdated',
  col_versions: PFX + 'list.colVersions',
  as_title: PFX + 'action.title',
  open: PFX + 'action.open',
  edit: PFX + 'action.edit',
  view: PFX + 'action.view',
  export: PFX + 'action.export',
  archive: PFX + 'action.archive',
  archive_confirm: PFX + 'action.archiveConfirm',
  cancel: PFX + 'action.cancel',
  modal_create: PFX + 'modal.create',
  modal_update: PFX + 'modal.update',
  modal_view: PFX + 'modal.view',
  modal_save: PFX + 'modal.save',
  editor_title: PFX + 'editor.title',
  editor_versions: PFX + 'editor.versions',
  editor_current: PFX + 'editor.current',
  editor_restore: PFX + 'editor.restore',
  editor_restoreConfirm: PFX + 'editor.restoreConfirm',
  editor_restoreConf: PFX + 'editor.restoreConf',
  editor_restoreError: PFX + 'editor.restoreError',
  editor_saveError: PFX + 'editor.saveError',
  editor_draftRestore: PFX + 'editor.draftRestore',
  editor_offline: PFX + 'editor.offline',
  editor_readOnly: PFX + 'editor.readOnly',
  editor_noAccess: PFX + 'editor.noAccess',
  editor_notFound: PFX + 'editor.notFound',
  editor_loadError: PFX + 'editor.loadError',
  editor_emptyDrawing: PFX + 'editor.emptyDrawing',
  editor_noVersions: PFX + 'editor.noVersions',
  export_noVersion: PFX + 'export.noVersion',
  export_error: PFX + 'export.error',
  picker_title: PFX + 'picker.title',
  picker_search: PFX + 'picker.search',
  picker_new: PFX + 'picker.new',
  picker_newName: PFX + 'picker.newName',
  picker_empty: PFX + 'picker.empty',
} as const;

export type DrawingFeatureI18n = { [K in keyof typeof DRAWING_FEATURE_I18N_KEYS]: Signal<string> };
