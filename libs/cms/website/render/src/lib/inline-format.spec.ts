// The util-core barrel pulls Angular; this parity spec needs the JIT compiler for it (render itself never does).
import '@angular/compiler';
import { formatInline as formatInlineCore } from '@okr/shared-util-core';

import { formatInline } from './inline-format';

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
  ];
  it.each(cases)('%j', (text) => {
    expect(formatInline(text, safe)).toEqual(formatInlineCore(text, safe));
  });
});
