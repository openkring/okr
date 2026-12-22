import { Signal } from '@angular/core';

import { PFX } from './scope';

export const QR_CODE_I18N_KEYS = {
  title:             PFX + 'title',
  text_label:        PFX + 'text.label',
  text_placeholder:  PFX + 'text.placeholder',
  text_clear:        PFX + 'text.clear',
  ecc_label:         PFX + 'ecc.label',
  ecc_hint:          PFX + 'ecc.hint',
  ecc_L:             PFX + 'ecc.L',
  ecc_M:             PFX + 'ecc.M',
  ecc_Q:             PFX + 'ecc.Q',
  ecc_H:             PFX + 'ecc.H',
  color_dark:        PFX + 'color.dark',
  color_light:       PFX + 'color.light',
  color_reset:       PFX + 'color.reset',
  color_inverted:    PFX + 'color.inverted',
  color_lowContrast: PFX + 'color.lowContrast',
  png_size:          PFX + 'png.size',
  download_svg:      PFX + 'download.svg',
  download_png:      PFX + 'download.png',
  print:             PFX + 'print',
  empty:             PFX + 'empty',
  tooLong:           PFX + 'tooLong',
  download_failed:   PFX + 'download.failed',
  link_action:       PFX + 'link.action',
  link_hint:         PFX + 'link.hint',
} satisfies Record<string, string>;

export type QrCodeI18n = { [K in keyof typeof QR_CODE_I18N_KEYS]: Signal<string> };
