import { describe, expect, it } from 'vitest';
import { appFacts, formatAppInline, safeAppUrl } from './section-inline-text.util';

describe('safeAppUrl', () => {
  it.each(['https://a.ch/x', 'mailto:a@b.ch', 'tel:+4144', '#kontakt', '/private/x', 'seite.html', 'seite.html?k=1#a'])('allows %s', (u) => {
    expect(safeAppUrl(` ${u} `)).toBe(u);
  });
  it.each(['javascript:alert(1)', 'data:text/html,x', 'http://a.ch', '//evil.ch', '/\\evil.ch', '#', '', 'x\ty.html', '../a.html', 'JAVASCRIPT:1'])('rejects %s', (u) => {
    expect(safeAppUrl(u)).toBe('');
  });
  it('rejects non-strings', () => {
    expect(safeAppUrl(undefined as unknown as string)).toBe('');
  });
});

describe('formatAppInline', () => {
  it('formats bold and safe links', () => {
    expect(formatAppInline('**a** [b](https://x.ch)')).toBe('<p><strong>a</strong> <a href="https://x.ch">b</a></p>');
  });
  it('keeps an unsafe link as text and escapes html', () => {
    const html = formatAppInline('[b](javascript:alert(1)) <script>');
    expect(html).not.toContain('<a');
    expect(html).not.toContain('<script>');
  });
  it('returns empty for empty text', () => {
    expect(formatAppInline(undefined)).toBe('');
    expect(formatAppInline('  ')).toBe('');
  });
});

describe('appFacts', () => {
  it('drops incomplete facts, formats values and caps at 12', () => {
    const facts = [{ label: 'Sitz', value: '**Stäfa**', emphasis: true }, { label: '', value: 'x' }, { label: 'y', value: '' }];
    expect(appFacts(facts)).toEqual([{ label: 'Sitz', valueHtml: '<p><strong>Stäfa</strong></p>', emphasis: true }]);
    expect(appFacts(Array.from({ length: 20 }, (_, i) => ({ label: `l${i}`, value: 'v' })))).toHaveLength(12);
    expect(appFacts(undefined)).toEqual([]);
  });
});
