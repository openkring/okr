import type { Signal } from '@angular/core';

import { PFX } from './scope';

/** i18n keys of the drawing UI (resolved to signals via `I18nService.translateAll` in the feature store). */
export const DRAWING_I18N_KEYS = {
  name_label: PFX + 'name.label',
  name_helper: PFX + 'name.helper',
  name_required: PFX + 'name.required',
  name_tooLong: PFX + 'name.tooLong',
  width_label: PFX + 'width.label',
  height_label: PFX + 'height.label',
  size_tooSmall: PFX + 'size.tooSmall',
  size_tooLarge: PFX + 'size.tooLarge',
  roleNeeded_label: PFX + 'roleNeeded.label',
  roleNeeded_helper: PFX + 'roleNeeded.helper',
  editRoleNeeded_label: PFX + 'editRoleNeeded.label',
  editRoleNeeded_helper: PFX + 'editRoleNeeded.helper',
  notDrawing: PFX + 'notDrawing',
} as const;

export type DrawingI18n = { [K in keyof typeof DRAWING_I18N_KEYS]: Signal<string> };
