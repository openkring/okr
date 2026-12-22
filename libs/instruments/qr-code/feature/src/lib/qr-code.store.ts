import { computed, effect, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';

import { I18nService } from '@okr/shared-i18n';
import {
  buildQrSvg, checkQrColors, DEFAULT_QR_CODE_SETTINGS, QR_CODE_I18N_KEYS, QR_CODE_STORAGE_KEY, QrCodeI18n,
  QrCodeSettings, qrFileName, restoreQrCode, serializeQrCode,
} from '@okr/instruments-qr-code-util';
import { QrEcc } from '@okr/system-alias-util';

function readStorage(): string | null {
  try {
    return localStorage.getItem(QR_CODE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStorage(value: string): void {
  try {
    localStorage.setItem(QR_CODE_STORAGE_KEY, value);
  } catch {
    // storage blocked (private mode, site data off): settings simply stay in memory
  }
}

/**
 * Owns the QR-Code generator's per-device settings (text, error correction, colours, PNG size), the
 * rendered SVG and its labels. Nothing leaves the device: the code is encoded in the browser.
 * Component-provided.
 */
export const QrCodeStore = signalStore(
  withState<QrCodeSettings>({ ...DEFAULT_QR_CODE_SETTINGS }),
  withProps(() => ({
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(QR_CODE_I18N_KEYS) as QrCodeI18n,
  })),
  withComputed((store) => ({
    result: computed(() => buildQrSvg({ text: store.text(), ecc: store.ecc(), dark: store.dark(), light: store.light() })),
    colorCheck: computed(() => checkQrColors(store.dark(), store.light())),
    fileName: computed(() => qrFileName(store.text())),
  })),
  withMethods((store) => ({
    setText: (text: string): void => patchState(store, { text }),
    setEcc: (ecc: QrEcc): void => patchState(store, { ecc }),
    setDark: (dark: string): void => patchState(store, { dark }),
    setLight: (light: string): void => patchState(store, { light }),
    setPngSize: (pngSize: number): void => patchState(store, { pngSize }),
    resetColors: (): void => patchState(store, { dark: DEFAULT_QR_CODE_SETTINGS.dark, light: DEFAULT_QR_CODE_SETTINGS.light }),
  })),
  withHooks({
    onInit(store) {
      patchState(store, restoreQrCode(readStorage()));
      effect(() => writeStorage(serializeQrCode({
        text: store.text(), ecc: store.ecc(), dark: store.dark(), light: store.light(), pngSize: store.pngSize(),
      })));
    },
  }),
);
