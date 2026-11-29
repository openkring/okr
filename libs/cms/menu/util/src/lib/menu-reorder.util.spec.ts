import { describe, expect, it } from 'vitest';
import { reorderMenuChildren } from './menu-reorder.util';

describe('reorderMenuChildren', () => {
  it('reorders a plain list', () => {
    expect(reorderMenuChildren(['a', 'b', 'c'], ['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  });
  it('keeps hidden siblings in their slots', () => {
    expect(reorderMenuChildren(['a', 'x', 'b', 'y', 'c'], ['a', 'b', 'c'], 2, 0)).toEqual(['c', 'x', 'a', 'y', 'b']);
  });
  it('returns stored contents for out-of-range or equal indices', () => {
    const stored = ['a', 'b', 'c'];
    expect(reorderMenuChildren(stored, stored, 5, 0)).toEqual(stored);
    expect(reorderMenuChildren(stored, stored, -1, 0)).toEqual(stored);
    expect(reorderMenuChildren(stored, stored, 1, 1)).toEqual(stored);
  });
  it('returns stored when a visible name is missing from stored', () => {
    expect(reorderMenuChildren(['a', 'b'], ['a', 'zzz'], 1, 0)).toEqual(['a', 'b']);
  });
  it('does not mutate stored', () => {
    const stored = ['a', 'b', 'c'];
    reorderMenuChildren(stored, ['a', 'b', 'c'], 2, 0);
    expect(stored).toEqual(['a', 'b', 'c']);
  });
});
