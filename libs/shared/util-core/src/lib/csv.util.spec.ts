import { describe, expect, it } from 'vitest';

import { neutralizeCsvFormula } from './csv.util';

describe('neutralizeCsvFormula', () => {
  it('prefixes cells a spreadsheet would evaluate', () => {
    for (const v of ['=HYPERLINK("http://x")', '+1', '-2+3', '@SUM(A1)', '\tx', '\rx']) {
      expect(neutralizeCsvFormula(v)).toBe(`'${v}`);
    }
  });
  it('leaves ordinary values alone', () => {
    for (const v of ['', 'Anna', 'Müller-Meier', 'a=b', '8712']) expect(neutralizeCsvFormula(v)).toBe(v);
  });
});
