import { Signal } from '@angular/core';

import { PFX } from './scope';

const F = '@instruments/presentation/feature.';
const U = '@instruments/presentation/ui.';

/**
 * All i18n keys of the presentation instrument (list, editor, player, presenter view, print, forms).
 * Keys under `PFX` (this util lib) live in `src/i18n/*.json` here; `F` and `U` keys live in the
 * feature and ui libs' own `src/i18n/*.json`.
 */
export const PRESENTATION_I18N_KEYS = {
  as_title:                  '@actionsheet.title',
  presentation:              F + 'presentation',
  plural:                    F + 'plural',
  desc:                      F + 'desc',
  empty:                     F + 'empty',
  draft:                     F + 'draft',

  create_label:              F + 'operation.create.label',
  edit_label:                F + 'operation.edit.label',
  settings_label:            F + 'operation.settings.label',
  delete_confirm:            F + 'operation.delete.confirm',

  changeConfirmation_ok:           F + 'changeConfirmation.ok',
  changeConfirmation_cancel:       F + 'changeConfirmation.cancel',
  changeConfirmation_confirmation: F + 'changeConfirmation.confirmation',

  as_choose:                 F + 'actionsheet.choose',
  as_present:                F + 'actionsheet.present',
  as_edit:                   F + 'actionsheet.edit',
  as_settings:               F + 'actionsheet.settings',
  as_delete:                 F + 'actionsheet.delete',

  // editor toolbar
  addContent:                F + 'editor.addContent',
  addStopItem:               F + 'editor.addStopItem',
  addStopViewport:           F + 'editor.addStopViewport',
  addStopOverview:           F + 'editor.addStopOverview',
  present:                   F + 'editor.present',
  pdf:                       F + 'editor.pdf',
  stops:                     F + 'editor.stops',
  noStops:                   F + 'editor.noStops',
  emptyCanvas:               F + 'editor.emptyCanvas',
  editOnLargerScreen:        F + 'editor.editOnLargerScreen',
  zoomIn:                    F + 'editor.zoomIn',
  zoomOut:                   F + 'editor.zoomOut',
  zoomReset:                 F + 'editor.zoomReset',
  contentUnavailable:        F + 'editor.contentUnavailable',
  pickNotStored:             F + 'editor.pickNotStored',
  pickEmpty:                 F + 'editor.pickEmpty',
  pickNoVideo:               F + 'editor.pickNoVideo',
  deleteItem_confirm:        F + 'editor.deleteItem',
  deleteStop_confirm:        F + 'editor.deleteStop',

  // player and presenter view
  next:                      F + 'player.next',
  prev:                      F + 'player.prev',
  first:                     F + 'player.first',
  autoOn:                    F + 'player.autoOn',
  autoOff:                   F + 'player.autoOff',
  exit:                      F + 'player.exit',
  presenterView:             F + 'player.presenterView',
  start:                     F + 'player.start',
  unavailable:               F + 'player.unavailable',
  currentStop:               F + 'presenter.currentStop',
  nextStop:                  F + 'presenter.nextStop',
  notes:                     F + 'presenter.notes',
  elapsed:                   F + 'presenter.elapsed',
  stopOf:                    F + 'presenter.stopOf',
  noNotes:                   F + 'presenter.noNotes',

  // print / PDF
  print:                     F + 'print.print',
  printNotes:                F + 'print.notes',

  cancel:                    '@cancel',
  save:                      '@save.label',
  ok:                        '@ok',
  delete:                    F + 'delete',
  done:                      F + 'done',

  // presentation fields (ui)
  name_label:                U + 'name.label',
  name_placeholder:          U + 'name.placeholder',
  name_helper:               U + 'name.helper',
  description_label:         U + 'description.label',
  description_placeholder:   U + 'description.placeholder',
  isPublished_label:         U + 'isPublished.label',
  isPublished_helper:        U + 'isPublished.helper',
  autoAdvance_label:         U + 'autoAdvance.label',
  autoAdvance_helper:        U + 'autoAdvance.helper',
  defaultDwellMs_label:      U + 'defaultDwellMs.label',
  defaultDwellMs_helper:     U + 'defaultDwellMs.helper',
  loop_label:                U + 'loop.label',
  loop_helper:               U + 'loop.helper',
  background_label:          U + 'background.label',

  // item fields (ui)
  itemText_label:            U + 'item.text.label',
  itemText_placeholder:      U + 'item.text.placeholder',
  itemColor_label:           U + 'item.color.label',
  itemRotation_label:        U + 'item.rotation.label',
  itemPosition_label:        U + 'item.position.label',
  itemSize_label:            U + 'item.size.label',

  // stop fields (ui)
  stopTransition_label:      U + 'stop.transition.label',
  stopDurationMs_label:      U + 'stop.durationMs.label',
  stopDurationMs_helper:     U + 'stop.durationMs.helper',
  stopEasing_label:          U + 'stop.easing.label',
  stopViaOverview_label:     U + 'stop.viaOverview.label',
  stopViaOverview_helper:    U + 'stop.viaOverview.helper',
  stopDwellMs_label:         U + 'stop.dwellMs.label',
  stopDwellMs_helper:        U + 'stop.dwellMs.helper',
  stopNotes_label:           U + 'stop.notes.label',
  stopNotes_placeholder:     U + 'stop.notes.placeholder',
  stopNotes_helper:          U + 'stop.notes.helper',

  // value labels (util)
  kind_text:                 PFX + 'kind.text',
  kind_image:                PFX + 'kind.image',
  kind_video:                PFX + 'kind.video',
  kind_document:             PFX + 'kind.document',
  kind_section:              PFX + 'kind.section',
  kind_frame:                PFX + 'kind.frame',
  stopKind_item:             PFX + 'stopKind.item',
  stopKind_viewport:         PFX + 'stopKind.viewport',
  stopKind_overview:         PFX + 'stopKind.overview',
  transition_fly:            PFX + 'transition.fly',
  transition_cut:            PFX + 'transition.cut',
  transition_fade:           PFX + 'transition.fade',
  transition_pan:            PFX + 'transition.pan',
  easing_linear:             PFX + 'easing.linear',
  easing_easeInOut:          PFX + 'easing.easeInOut',
} satisfies Record<string, string>;

export type PresentationI18n = { [K in keyof typeof PRESENTATION_I18N_KEYS]: Signal<string> };
