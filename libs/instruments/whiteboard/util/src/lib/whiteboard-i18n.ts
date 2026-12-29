import { Signal } from '@angular/core';

const F = '@instruments/whiteboard/feature.';
const U = '@instruments/whiteboard/ui.';

/** Feature-level i18n keys for the whiteboard (list, editor page, item editor). */
export const WHITEBOARD_I18N_KEYS = {
  as_title:                  '@actionsheet.title',
  whiteboard:                F + 'whiteboard',
  plural:                    F + 'plural',
  desc:                      F + 'desc',
  empty:                     F + 'empty',

  create_label:              F + 'operation.create.label',
  edit_label:                F + 'operation.edit.label',
  view_label:                F + 'operation.view.label',
  delete_confirm:            F + 'operation.delete.confirm',
  note_edit:                 F + 'note.edit',
  note_view:                 F + 'note.view',
  label_edit:                F + 'label.edit',
  label_view:                F + 'label.view',
  icon_edit:                 F + 'icon.edit',
  icon_view:                 F + 'icon.view',

  changeConfirmation_ok:           F + 'changeConfirmation.ok',
  changeConfirmation_cancel:       F + 'changeConfirmation.cancel',
  changeConfirmation_confirmation: F + 'changeConfirmation.confirmation',

  as_choose:                 F + 'actionsheet.choose',
  as_open:                   F + 'actionsheet.open',
  as_edit:                   F + 'actionsheet.edit',
  as_delete:                 F + 'actionsheet.delete',

  // editor toolbar
  addNote:                   F + 'editor.addNote',
  addLabel:                  F + 'editor.addLabel',
  chooseTemplate:            F + 'editor.chooseTemplate',
  templateInfo:              F + 'editor.templateInfo',
  zoomIn:                    F + 'editor.zoomIn',
  zoomOut:                   F + 'editor.zoomOut',
  zoomReset:                 F + 'editor.zoomReset',
  emptyCanvas:               F + 'editor.emptyCanvas',
  addDrawing:                F + 'editor.addDrawing',
  addIcon:                   F + 'editor.addIcon',
  openDrawing:               F + 'editor.openDrawing',
  itemOptions:               F + 'editor.itemOptions',
  drawing:                   F + 'editor.drawing',
  drawingMissing:            F + 'editor.drawingMissing',
  drawingEmpty:              F + 'editor.drawingEmpty',

  // context menu of the editor
  tools_menu:                F + 'tools.menu',
  tools_settings:            F + 'tools.settings',
  tools_print:               F + 'tools.print',
  tools_share:               F + 'tools.share',
  tools_export:              F + 'tools.export',
  tools_shareEmail:          F + 'tools.shareEmail',
  tools_shareChat:           F + 'tools.shareChat',
  tools_shareQrCode:         F + 'tools.shareQrCode',
  tools_shareCopy:           F + 'tools.shareCopy',
  tools_shareCopied:         F + 'tools.shareCopied',
  tools_shareCopyError:      F + 'tools.shareCopyError',
  tools_shareText:           F + 'tools.shareText',
  tools_shareConfirm:        F + 'tools.shareConfirm',
  tools_shareSent:           F + 'tools.shareSent',
  tools_shareError:          F + 'tools.shareError',
  tools_exportImage:         F + 'tools.exportImage',
  tools_exportList:          F + 'tools.exportList',
  tools_exportField:         F + 'tools.exportField',
  tools_exportError:         F + 'tools.exportError',

  cancel:                    '@cancel',
  save:                      '@save.label',
  ok:                        '@ok',
  done:                      F + 'done',

  // whiteboard fields (ui)
  name_label:                U + 'name.label',
  name_placeholder:          U + 'name.placeholder',
  name_helper:               U + 'name.helper',
  description_label:         U + 'description.label',
  description_placeholder:   U + 'description.placeholder',
  rotated_label:             U + 'rotated.label',
  rotated_helper:            U + 'rotated.helper',
  useRoles_label:            U + 'useRoles.label',
  useRoles_helper:           U + 'useRoles.helper',
  roleNeeded_label:          U + 'roleNeeded.label',
  editRoleNeeded_label:      U + 'editRoleNeeded.label',

  // item (note/label) editor fields (ui)
  itemName_label:            U + 'item.name.label',
  itemName_placeholder:      U + 'item.name.placeholder',
  itemUrl_label:             U + 'item.url.label',
  itemUrl_placeholder:       U + 'item.url.placeholder',
  itemUrl_open:              U + 'item.url.open',
  itemColor_label:           U + 'item.color.label',
  itemOwner_label:           U + 'item.owner.label',
} satisfies Record<string, string>;

export type WhiteboardI18n = { [K in keyof typeof WHITEBOARD_I18N_KEYS]: Signal<string> };
