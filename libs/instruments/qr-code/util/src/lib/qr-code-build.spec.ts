import { describe, expect, it } from 'vitest';

import { buildQrSvg, qrFileName } from './qr-code-build';

const base = { ecc: 'M' as const, dark: '#112233', light: '#fefefe' };

describe('buildQrSvg', () => {
  it('reports an empty text', () => {
    expect(buildQrSvg({ ...base, text: '' })).toEqual({ status: 'empty' });
  });
  it('renders an SVG in the chosen colours', () => {
    const r = buildQrSvg({ ...base, text: 'https://example.org' });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.svg.startsWith('<svg')).toBe(true);
    expect(r.svg).toContain('fill="#112233"');
    expect(r.svg).toContain('fill="#fefefe"');
  });
  it('reports a text too long for the largest symbol instead of throwing', () => {
    expect(buildQrSvg({ ...base, ecc: 'H', text: 'x'.repeat(3000) })).toEqual({ status: 'tooLong' });
  });
  it('fits more at a lower error correction', () => {
    const text = 'x'.repeat(2000);
    expect(buildQrSvg({ ...base, ecc: 'H', text }).status).toBe('tooLong');
    expect(buildQrSvg({ ...base, ecc: 'L', text }).status).toBe('ok');
  });
});

describe('qrFileName', () => {
  it('drops scheme and www of a link', () => {
    expect(qrFileName('https://www.seeclub.org/events/123')).toBe('qr-seeclub-org-events-123');
  });
  it('folds accents and punctuation', () => {
    expect(qrFileName('  Grüezi Zürich!  ')).toBe('qr-gruezi-zurich');
  });
  it('caps the length without a trailing dash', () => {
    const name = qrFileName('a'.repeat(39) + ' b');
    expect(name).toBe('qr-' + 'a'.repeat(39));
  });
  it('falls back when nothing usable is left', () => {
    expect(qrFileName('')).toBe('qr-code');
    expect(qrFileName('🙂 ¡!')).toBe('qr-code');
  });
});
