import { renderQrSvg } from '@okr/system-alias-util';

import { QrCodeSettings } from './qr-code.model';

export type QrBuildResult =
  | { status: 'ok'; svg: string }
  | { status: 'empty' }
  | { status: 'tooLong' };

/**
 * Renders the code as a standalone SVG through the in-repo encoder (no dependency, see
 * `@okr/system-alias-util`). The encoder throws a RangeError when the text does not fit even the largest
 * symbol (version 40) at the chosen error correction; that is reported as `tooLong`, not thrown.
 */
export function buildQrSvg(settings: Pick<QrCodeSettings, 'text' | 'ecc' | 'dark' | 'light'>): QrBuildResult {
  if (settings.text.length === 0) return { status: 'empty' };
  try {
    return {
      status: 'ok',
      svg: renderQrSvg(settings.text, { ecc: settings.ecc, dark: settings.dark, light: settings.light }),
    };
  } catch (error) {
    if (error instanceof RangeError) return { status: 'tooLong' };
    throw error;
  }
}

/**
 * File name (without extension) for a download, derived from the encoded text: the scheme and `www.`
 * of a link are dropped, everything that is not a letter or digit becomes one dash, at most 40
 * characters. `qr-code` when nothing usable is left.
 */
export function qrFileName(text: string): string {
  const slug = text
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^www\./i, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug ? `qr-${slug}` : 'qr-code';
}
