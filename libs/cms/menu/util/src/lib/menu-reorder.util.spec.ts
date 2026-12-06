import { describe, expect, it } from 'vitest';
import type { MenuItemModel } from '@okr/shared-models';
import { planMenuMove, planMenuReorder, reorderMenuChildren } from './menu-reorder.util';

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

describe('planMenuMove', () => {
  const parent = (name: string, menuItems?: string[]) => ({ name, menuItems }) as unknown as MenuItemModel;
  it('moves only from the given parent', () => {
    const from = parent('f', ['a', 'x']);
    const third = parent('t', ['x']);
    const plan = planMenuMove('x', from, parent('to', ['c']), ['c'], 1);
    expect(plan).toEqual({ from: ['a'], to: ['c', 'x'] });
    expect(third.menuItems).toEqual(['x']);
  });
  it('keeps hidden names in place in both parents', () => {
    const plan = planMenuMove('x', parent('f', ['a', 'h1', 'x', 'b']), parent('to', ['c', 'h2', 'd']), ['c', 'd'], 1);
    expect(plan).toEqual({ from: ['a', 'h1', 'b'], to: ['c', 'h2', 'x', 'd'] });
  });
  it('appends to an empty parent', () => {
    expect(planMenuMove('x', parent('f', ['x']), parent('to'), [], 0)).toEqual({ from: [], to: ['x'] });
  });
  it('appends to a parent that only has hidden children', () => {
    expect(planMenuMove('x', parent('f', ['x']), parent('to', ['h']), [], 0)).toEqual({ from: [], to: ['h', 'x'] });
  });
  it('index at end inserts after the last visible', () => {
    const plan = planMenuMove('x', parent('f', ['x']), parent('to', ['c', 'd', 'h']), ['c', 'd'], 2);
    expect(plan).toEqual({ from: [], to: ['c', 'd', 'x', 'h'] });
  });
  it('appends when the last visible name is no longer stored (stale or concurrent edit)', () => {
    const plan = planMenuMove('x', parent('f', ['x']), parent('to', ['c', 'd']), ['c', 'gone'], 2);
    expect(plan).toEqual({ from: [], to: ['c', 'd', 'x'] });
  });
  it('appends when the visible name at the index is no longer stored', () => {
    const plan = planMenuMove('x', parent('f', ['x']), parent('to', ['c', 'd']), ['gone', 'c'], 0);
    expect(plan).toEqual({ from: [], to: ['c', 'd', 'x'] });
  });
  it('inserts at the front', () => {
    expect(planMenuMove('x', parent('f', ['x']), parent('to', ['c', 'd']), ['c', 'd'], 0)?.to).toEqual(['x', 'c', 'd']);
  });
  it('returns undefined for the same parent', () => {
    const p = parent('p', ['a', 'x']);
    expect(planMenuMove('x', p, p, ['a'], 0)).toBeUndefined();
    expect(planMenuMove('x', p, parent('p', ['a']), ['a'], 0)).toBeUndefined();
  });
  it('returns undefined when the name is not in fromParent', () => {
    expect(planMenuMove('x', parent('f', ['a']), parent('to', ['c']), ['c'], 0)).toBeUndefined();
  });
  it('returns undefined when the name already exists in toParent', () => {
    expect(planMenuMove('x', parent('f', ['x']), parent('to', ['c', 'x']), ['c'], 1)).toBeUndefined();
  });
  it('does not mutate the parents', () => {
    const from = parent('f', ['a', 'x']);
    const to = parent('to', ['c']);
    planMenuMove('x', from, to, ['c'], 0);
    expect(from.menuItems).toEqual(['a', 'x']);
    expect(to.menuItems).toEqual(['c']);
  });
});
