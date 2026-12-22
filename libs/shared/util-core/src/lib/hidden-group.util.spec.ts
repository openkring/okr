import { describe, it, expect } from 'vitest';
import { hiddenGroupKey, isHiddenGroupKey, visibleGroups } from './hidden-group.util';

describe('hiddenGroupKey', () => {
  it('derives the reserved keys from the tenant', () => {
    expect(hiddenGroupKey('scs', 'all')).toBe('scs_all');
    expect(hiddenGroupKey('p13', 'support')).toBe('p13_support');
  });
});

describe('isHiddenGroupKey', () => {
  it('recognises the reserved keys of the tenant', () => {
    expect(isHiddenGroupKey('scs_all', 'scs')).toBe(true);
    expect(isHiddenGroupKey('scs_support', 'scs')).toBe(true);
  });
  it('rejects other tenants, look-alikes and undefined', () => {
    expect(isHiddenGroupKey('scs_all', 'p13')).toBe(false);
    expect(isHiddenGroupKey('scs_ball', 'scs')).toBe(false);
    expect(isHiddenGroupKey(undefined, 'scs')).toBe(false);
  });
});

describe('visibleGroups', () => {
  it('drops the hidden groups of the tenant', () => {
    const groups = [{ okey: 'scs_all' }, { okey: 'scs_support' }, { okey: 'scs_vorstand' }];
    expect(visibleGroups(groups, 'scs')).toEqual([{ okey: 'scs_vorstand' }]);
  });
});
