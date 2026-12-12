// The util-core barrel pulls Angular; this parity spec needs the JIT compiler for it (render itself never does).
import '@angular/compiler';
import { formatInline as formatInlineCore } from '@okr/shared-util-core';

import { formatInline } from './inline-format';

describe('formatInline code syntax', () => {
  const safe = (u: string): string => (u.startsWith('https://') ? u : '');
  it('renders inline code', () => expect(formatInline('`apps/`', safe)).toBe('<p><code>apps/</code></p>'));
  it('keeps a blank line inside a fence in one pre', () =>
    expect(formatInline('```\na\n\nb\n```', safe)).toBe('<pre><code>a\n\nb</code></pre>'));
  it('escapes html inside a fence', () =>
    expect(formatInline('```\n<script>\n```', safe)).toBe('<pre><code>&lt;script&gt;</code></pre>'));
});

describe('formatInline parity with shared-util-core', () => {
  const safe = (u: string): string => (u.startsWith('https://') ? u : '');
  const cases = [
    '- **a** b',
    '1. eins\n2. zwei',
    'Zeile\nzwei',
    'A\n\nB',
    '[ok](https://x.ch) [bad](javascript:alert(1)) <script>',
    '',
    '  \r\n ',
    '`apps/` und `**x**`',
    'a ` b',
    '```\na\n\nb\n```',
    '```\n<script>x</script> **b** [x](javascript:alert(1))\n```',
    '```\n<b>x',
    '```\nx\n```\nnach',
    'vor\n\n```\ncode\n```\n\n- a',
  ];
  it.each(cases)('%j', (text) => {
    expect(formatInline(text, safe)).toEqual(formatInlineCore(text, safe));
  });
});
