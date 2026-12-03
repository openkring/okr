import { describe, expect, it } from 'vitest';
import { UhuHelperModel } from '@okr/shared-models';
import { defaultDisplayName, getRatingSummary, helperDocId, isUhuEnabled, normalizeHelper, sortHelpers } from './uhu-helper.util';

const h = (patch: Partial<UhuHelperModel> = {}): UhuHelperModel => normalizeHelper({ displayName: 'A', ...patch });

describe('uhu-helper.util', () => {
  it('isUhuEnabled', () => {
    expect(isUhuEnabled(undefined)).toBe(true);
    expect(isUhuEnabled(['cms'])).toBe(false);
    expect(isUhuEnabled(['uhu'])).toBe(true);
  });
  it('helperDocId', () => {
    expect(helperDocId('2ls', 'p1', 'scs')).toBe('scs.p1');
    expect(helperDocId('1ls', 'p1', 'scs')).toBe('p1');
  });
  it('defaultDisplayName', () => {
    expect(defaultDisplayName('Bruno', 'Kaiser')).toBe('Bruno K.');
    expect(defaultDisplayName('Bruno', '')).toBe('Bruno');
    expect(defaultDisplayName(' Bruno ', ' kaiser')).toBe('Bruno K.');
  });
  it('normalizeHelper fills defaults and keeps tenants as given', () => {
    const n = normalizeHelper({});
    expect(n.channels).toEqual(['chat']);
    expect(n.thanksCount).toBe(0);
    expect(normalizeHelper({ tenants: ['scs'], level: '2ls' }).tenants).toEqual(['scs']);
  });
  it('normalizeHelper drops compensation for 2ls only', () => {
    const compensation = { kind: 'hour' as const, amount: 3000, currency: 'CHF' as const };
    expect(normalizeHelper({ level: '2ls', compensation }).compensation).toBeUndefined();
    expect(normalizeHelper({ level: '1ls', compensation }).compensation).toEqual(compensation);
  });
  it('sortHelpers', () => {
    const match = h({ displayName: 'M', topicKeys: ['t1'], languages: ['de'], thanksCount: 1 });
    const other = h({ displayName: 'O', topicKeys: ['t2'], languages: ['de'], thanksCount: 9 });
    const paused = h({ displayName: 'P', topicKeys: ['t1'], isPaused: true, thanksCount: 99 });
    expect(sortHelpers([other, paused, match], 't1', 'de').map((x) => x.displayName)).toEqual(['M', 'O']);
  });
  it('sortHelpers: thanks desc, then name, never compensation', () => {
    const comp = { kind: 'flat' as const, amount: 1, currency: 'CHF' as const };
    const a = h({ displayName: 'B', thanksCount: 2, compensation: comp });
    const b = h({ displayName: 'A', thanksCount: 2 });
    const c = h({ displayName: 'C', thanksCount: 5 });
    expect(sortHelpers([a, b, c], '', 'de').map((x) => x.displayName)).toEqual(['C', 'A', 'B']);
  });
  it('getRatingSummary', () => {
    expect(getRatingSummary(h({ ratingCount: 2, ratingSum: 10 })).visible).toBe(false);
    expect(getRatingSummary(h({ ratingCount: 3, ratingSum: 14 }))).toEqual({ visible: true, average: 4.7, count: 3 });
    expect(getRatingSummary(h()).average).toBe(0);
  });
});
