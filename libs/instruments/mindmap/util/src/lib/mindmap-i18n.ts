import { Signal } from '@angular/core';

const F = '@instruments/mindmap/feature.';
const U = '@instruments/mindmap/ui.';

/** All i18n keys of the mindmap (list, page, dialogs, canvas, forms). */
export const MINDMAP_I18N_KEYS = {
  as_title:                  '@actionsheet.title',
  mindmap:                   F + 'mindmap',
  plural:                    F + 'plural',
  empty:                     F + 'empty',
  notFound:                  F + 'notFound',

  create_label:              F + 'operation.create.label',
  edit_label:                F + 'operation.edit.label',
  view_label:                F + 'operation.view.label',
  save_error:                F + 'operation.save.error',
  delete_confirm:            F + 'operation.delete.confirm',
  node_edit:                 F + 'node.edit',
  node_view:                 F + 'node.view',
  node_deleteConfirm:        F + 'node.deleteConfirm',

  as_open:                   F + 'actionsheet.open',
  as_edit:                   F + 'actionsheet.edit',
  as_delete:                 F + 'actionsheet.delete',

  tooMany:                   F + 'limit.tooMany',
  tooBig:                    F + 'limit.tooBig',

  cancel:                    '@cancel',
  save:                      '@save.label',
  ok:                        '@ok',

  // canvas
  map_label:                 U + 'canvas.label',
  addChild:                  U + 'canvas.addChild',
  addSibling:                U + 'canvas.addSibling',
  options:                   U + 'canvas.options',
  deleteNode:                U + 'canvas.delete',
  undo:                      U + 'canvas.undo',
  redo:                      U + 'canvas.redo',
  zoomIn:                    U + 'canvas.zoomIn',
  zoomOut:                   U + 'canvas.zoomOut',
  fit:                       U + 'canvas.fit',
  fold:                      U + 'canvas.fold',
  unfold:                    U + 'canvas.unfold',
  openLink:                  U + 'canvas.openLink',
  openNote:                  U + 'canvas.openNote',
  unnamed:                   U + 'canvas.unnamed',

  // mindmap fields
  name_label:                U + 'name.label',
  name_placeholder:          U + 'name.placeholder',
  description_label:         U + 'description.label',
  description_placeholder:   U + 'description.placeholder',
  share_label:               U + 'share.label',
  share_helper:              U + 'share.helper',
  visibility_label:          U + 'visibility.label',

  // topic fields
  nodeName_label:            U + 'node.name.label',
  nodeName_placeholder:      U + 'node.name.placeholder',
  nodeColored_label:         U + 'node.colored.label',
  nodeColor_label:           U + 'node.color.label',
  nodeUrl_label:             U + 'node.url.label',
  nodeUrl_placeholder:       U + 'node.url.placeholder',
  nodeUrl_open:              U + 'node.url.open',
  nodeNote_label:            U + 'node.note.label',
  nodeNote_placeholder:      U + 'node.note.placeholder',
} satisfies Record<string, string>;

export type MindmapI18n = { [K in keyof typeof MINDMAP_I18N_KEYS]: Signal<string> };
