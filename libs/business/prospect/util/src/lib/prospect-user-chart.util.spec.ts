import { describe, expect, it } from 'vitest';
import { escapeHtml, liveMarks, liveSymbol, liveTooltip } from './prospect-user-chart.util';

const history = {
  months: ['202610', '202611'],
  totals: [3, 5],
  live: [
    { tenantId: 'a', month: '202611', name: 'Same', logoUrl: '' },
    { tenantId: 'b', month: '202601', name: 'Gone', logoUrl: '' },
    { tenantId: 'c', month: '202610', name: 'Same', logoUrl: '' },
  ],
};

describe('escapeHtml', () => {
  it('escapes markup', () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe('&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  });
});

describe('liveSymbol', () => {
  it('accepts http(s) urls only', () => {
    expect(liveSymbol('https://cdn.example/l.png')).toBe('image://https://cdn.example/l.png');
    expect(liveSymbol('javascript:alert(1)')).toBe('pin');
    expect(liveSymbol('data:image/svg+xml,<svg/>')).toBe('pin');
    expect(liveSymbol('https://x/"onerror=')).toBe('pin');
    expect(liveSymbol('')).toBe('pin');
  });
});

describe('liveTooltip', () => {
  it('escapes the tenant name', () => {
    const marks = [{ live: { tenantId: 'x', month: '202611', name: '<b>X</b>', logoUrl: '' } }];
    expect(liveTooltip(marks, 0, 'Live')).toBe('&lt;b&gt;X&lt;/b&gt;<br/>Live: 11.2026');
  });
  it('resolves by data index, not by name, and skips months outside the history', () => {
    const marks = liveMarks(history);
    expect(marks.map(m => m.live.tenantId)).toEqual(['a', 'c']);
    expect(liveTooltip(marks, 1, 'Live')).toBe('Same<br/>Live: 10.2026');
    expect(liveTooltip(marks, 0, 'Live')).toBe('Same<br/>Live: 11.2026');
    expect(liveTooltip(marks, 9, 'Live')).toBe('');
  });
});
