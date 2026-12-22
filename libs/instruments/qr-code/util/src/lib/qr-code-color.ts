const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** True for a `#rrggbb` colour, the only form `<input type="color">` produces. */
export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR.test(value);
}

/** WCAG relative luminance (0 = black, 1 = white) of a `#rrggbb` colour. */
export function relativeLuminance(hex: string): number {
  const channel = (i: number): number => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio between two `#rrggbb` colours, 1 … 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Below this ratio many phone scanners stop finding the code. The figure is a practical floor, not a
 * norm: ISO/IEC 18004 only demands «sufficient» contrast, and scanner apps vary widely.
 */
export const QR_MIN_CONTRAST = 4;

export type QrColorCheck = 'ok' | 'inverted' | 'lowContrast';

/**
 * Checks whether a colour pair will scan reliably. `inverted` (light modules on a dark background) is
 * valid per the norm but a fair number of scanner apps cannot read it, so the page warns about it.
 */
export function checkQrColors(dark: string, light: string): QrColorCheck {
  if (contrastRatio(dark, light) < QR_MIN_CONTRAST) return 'lowContrast';
  if (relativeLuminance(dark) > relativeLuminance(light)) return 'inverted';
  return 'ok';
}
