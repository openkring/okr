import { QrEcc } from '@okr/system-alias-util';

import { isHexColor } from './qr-code-color';
import { DEFAULT_QR_CODE_SETTINGS, QR_ECC_LEVELS, QR_PNG_SIZES, QrCodeSettings } from './qr-code.model';

export const QR_CODE_STORAGE_KEY = 'okr.qr-code.v1';

export function serializeQrCode(s: QrCodeSettings): string {
  return JSON.stringify({ text: s.text, ecc: s.ecc, dark: s.dark, light: s.light, pngSize: s.pngSize });
}

/** Restores stored settings; anything missing or invalid falls back to its default, field by field. */
export function restoreQrCode(json: string | null): QrCodeSettings {
  const d = DEFAULT_QR_CODE_SETTINGS;
  if (!json) return { ...d };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ...d };
  }
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const ecc = o['ecc'];
  const pngSize = o['pngSize'];
  return {
    text: typeof o['text'] === 'string' ? o['text'] : d.text,
    ecc: QR_ECC_LEVELS.includes(ecc as QrEcc) ? (ecc as QrEcc) : d.ecc,
    dark: isHexColor(o['dark']) ? o['dark'] : d.dark,
    light: isHexColor(o['light']) ? o['light'] : d.light,
    pngSize: typeof pngSize === 'number' && QR_PNG_SIZES.includes(pngSize) ? pngSize : d.pngSize,
  };
}
