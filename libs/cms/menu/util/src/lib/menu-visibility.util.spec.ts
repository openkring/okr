import { describe, expect, it } from 'vitest';
import type { MenuItemModel } from '@okr/shared-models';
import { canSwitchMenuItem, isMenuNodeVisible } from './menu-visibility.util';

const doc = (name: string, action: string, menuItems: string[] = [], isDisabled?: boolean): MenuItemModel =>
  ({ name, action, menuItems, ...(isDisabled === undefined ? {} : { isDisabled }) } as unknown as MenuItemModel);

function lookup(...docs: MenuItemModel[]) {
  const map = new Map(docs.map(d => [d.name, d]));
  return (name: string) => map.get(name);
}

describe('isMenuNodeVisible', () => {
  const hidden = (...keys: string[]) => (key: string) => !keys.includes(key);

  it('a leaf follows its row gate', () => {
    const byName = lookup(doc('a', 'navigate'));
    expect(isMenuNodeVisible('a', byName, hidden())).toBe(true);
    expect(isMenuNodeVisible('a', byName, hidden('a'))).toBe(false);
  });

  it('hides a sub whose children are all invisible', () => {
    const byName = lookup(doc('finance-menu', 'sub', ['expenses', 'my-cost-centers']), doc('expenses', 'navigate'), doc('my-cost-centers', 'navigate'));
    expect(isMenuNodeVisible('finance-menu', byName, hidden('expenses', 'my-cost-centers'))).toBe(false);
    expect(isMenuNodeVisible('finance-menu', byName, hidden('expenses'))).toBe(true);
  });

  it('hides a sub with no children at all', () => {
    expect(isMenuNodeVisible('s', lookup(doc('s', 'sub')), hidden())).toBe(false);
  });

  it('keeps a sub with an unresolved child (the «Missing:» placeholder renders)', () => {
    const byName = lookup(doc('s', 'sub', ['gone', 'x']), doc('x', 'navigate'));
    expect(isMenuNodeVisible('s', byName, hidden('x'))).toBe(true);
  });

  it('follows nested subs and terminates on a cycle', () => {
    const nested = lookup(doc('a', 'sub', ['b']), doc('b', 'sub', ['c']), doc('c', 'navigate'));
    expect(isMenuNodeVisible('a', nested, hidden('c'))).toBe(false);
    expect(isMenuNodeVisible('a', nested, hidden())).toBe(true);
    const cyclic = lookup(doc('a', 'sub', ['b']), doc('b', 'sub', ['a']));
    expect(isMenuNodeVisible('a', cyclic, hidden())).toBe(true);
  });

  it('a non-sub node with children (context) is not judged by them', () => {
    const byName = lookup(doc('c-x', 'context', ['x']), doc('x', 'call'));
    expect(isMenuNodeVisible('c-x', byName, hidden('x'))).toBe(true);
  });

  it('a node the sub row gate already hides stays hidden', () => {
    const byName = lookup(doc('s', 'sub', ['x']), doc('x', 'navigate'));
    expect(isMenuNodeVisible('s', byName, hidden('s'))).toBe(false);
  });

  describe('isDisabled (1.203)', () => {
    it('hides a disabled navigate row', () => {
      expect(isMenuNodeVisible('a', lookup(doc('a', 'navigate', [], true)), hidden())).toBe(false);
    });

    it('hides a disabled sub and its subtree', () => {
      const byName = lookup(doc('s', 'sub', ['x', 'y'], true), doc('x', 'navigate'), doc('y', 'navigate'));
      expect(isMenuNodeVisible('s', byName, hidden())).toBe(false);
    });

    it('a disabled child does not hide its visible siblings', () => {
      const byName = lookup(doc('s', 'sub', ['x', 'y']), doc('x', 'navigate', [], true), doc('y', 'navigate'));
      expect(isMenuNodeVisible('s', byName, hidden())).toBe(true);
    });

    it('a sub whose only child is disabled is hidden', () => {
      const byName = lookup(doc('s', 'sub', ['x']), doc('x', 'navigate', [], true));
      expect(isMenuNodeVisible('s', byName, hidden())).toBe(false);
    });
  });
});

describe('canSwitchMenuItem', () => {
  it('refuses the main menu root of the tenant only', () => {
    expect(canSwitchMenuItem({ name: 'main_scs' }, 'scs')).toBe(false);
    expect(canSwitchMenuItem({ name: 'main_gss' }, 'scs')).toBe(true);
    expect(canSwitchMenuItem({ name: 'members' }, 'scs')).toBe(true);
  });
});
