import { describe, expect, it } from 'vitest';

import { DEFAULT_QR_CODE_SETTINGS, QrCodeSettings } from './qr-code.model';
import { restoreQrCode, serializeQrCode } from './qr-code-persist';

describe('qr-code persistence', () => {
  it('round-trips settings', () => {
    const s: QrCodeSettings = { text: 'hallo', ecc: 'Q', dark: '#123456', light: '#fafafa', pngSize: 2048 };
    expect(restoreQrCode(serializeQrCode(s))).toEqual(s);
  });
  it('falls back to defaults for missing or broken storage', () => {
    expect(restoreQrCode(null)).toEqual(DEFAULT_QR_CODE_SETTINGS);
    expect(restoreQrCode('{nope')).toEqual(DEFAULT_QR_CODE_SETTINGS);
    expect(restoreQrCode('42')).toEqual(DEFAULT_QR_CODE_SETTINGS);
  });
  it('replaces invalid fields one by one', () => {
    const r = restoreQrCode(JSON.stringify({ text: 7, ecc: 'X', dark: 'red', light: '#ffffff', pngSize: 333 }));
    expect(r).toEqual({ ...DEFAULT_QR_CODE_SETTINGS, light: '#ffffff' });
  });
  it('does not hand out the shared default object', () => {
    expect(restoreQrCode(null)).not.toBe(DEFAULT_QR_CODE_SETTINGS);
  });
});
