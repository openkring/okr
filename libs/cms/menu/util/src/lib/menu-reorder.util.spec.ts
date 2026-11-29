import { describe, expect, it } from 'vitest';
import type { MenuItemModel } from '@okr/shared-models';
import { planMenuReorder, reorderMenuChildren } from './menu-reorder.util';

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

describe('planMenuReorder', () => {
  const parent = (menuItems: string[]) => ({ name: 'p', menuItems }) as unknown as MenuItemModel;
  it('returns the new child list for a real move', () => {
    expect(planMenuReorder(parent(['a', 'x', 'b']), ['a', 'b'], 1, 0)).toEqual(['b', 'x', 'a']);
  });
  it('returns undefined when from equals to', () => {
    expect(planMenuReorder(parent(['a', 'b']), ['a', 'b'], 1, 1)).toBeUndefined();
  });
  it('returns undefined when from is out of range', () => {
    expect(planMenuReorder(parent(['a', 'b']), ['a', 'b'], 5, 0)).toBeUndefined();
  });
  it('returns undefined when the result equals the stored list', () => {
    expect(planMenuReorder(parent(['a', 'b']), ['a', 'zzz'], 1, 0)).toBeUndefined();
  });
  it('treats a parent without menuItems as empty', () => {
    expect(planMenuReorder({ name: 'p' } as unknown as MenuItemModel, [], 0, 1)).toBeUndefined();
  });
});
