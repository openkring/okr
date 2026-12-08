import { describe, expect, it } from 'vitest';
import { choicePriceSuffix } from './choice-price.util';

describe('choicePriceSuffix', () => {
  it('writes a whole amount with a dash', () => {
    expect(choicePriceSuffix(15, 'CHF')).toBe(' – CHF 15.–');
  });
  it('writes a fraction with two decimals', () => {
    expect(choicePriceSuffix(12.5, 'CHF')).toBe(' – CHF 12.50');
  });
  it('falls back to CHF without a currency', () => {
    expect(choicePriceSuffix(20)).toBe(' – CHF 20.–');
  });
  it('is empty without a usable price', () => {
    expect(choicePriceSuffix(undefined)).toBe('');
    expect(choicePriceSuffix(0, 'CHF')).toBe('');
    expect(choicePriceSuffix(Number.NaN)).toBe('');
  });
});
