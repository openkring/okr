import { describe, expect, it } from 'vitest';

import { checkQrColors, contrastRatio, isHexColor, relativeLuminance } from './qr-code-color';

describe('isHexColor', () => {
  it('accepts #rrggbb in either case', () => {
    expect(isHexColor('#000000')).toBe(true);
    expect(isHexColor('#A1b2C3')).toBe(true);
  });
  it('rejects anything else', () => {
    for (const v of ['#fff', '000000', '#00000g', 'red', '', null, 3]) expect(isHexColor(v)).toBe(false);
  });
});

describe('contrastRatio', () => {
  it('is 21 for black on white, in either order', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
  });
  it('is 1 for equal colours', () => {
    expect(contrastRatio('#336699', '#336699')).toBe(1);
  });
  it('orders luminance', () => {
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 5);
  });
});

describe('checkQrColors', () => {
  it('accepts dark on light', () => {
    expect(checkQrColors('#000000', '#ffffff')).toBe('ok');
    expect(checkQrColors('#003366', '#ffffff')).toBe('ok');
  });
  it('flags light modules on a dark background', () => {
    expect(checkQrColors('#ffffff', '#000000')).toBe('inverted');
  });
  it('flags low contrast before inversion', () => {
    expect(checkQrColors('#888888', '#999999')).toBe('lowContrast');
    expect(checkQrColors('#999999', '#888888')).toBe('lowContrast');
  });
});
