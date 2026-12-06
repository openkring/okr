import { describe, expect, it } from 'vitest';

import { MenuItemModel } from '@okr/shared-models';

import { appParentOptions } from './menu-placement.util';

function item(name: string, action: string, menuItems: string[] = [], patch: Partial<MenuItemModel> = {}): MenuItemModel {
  return { ...new MenuItemModel('scs'), name, action, label: name.toUpperCase(), menuItems, ...patch } as MenuItemModel;
}

const label = (i: MenuItemModel): string => i.name === 'main_scs' ? 'Hauptmenü' : i.label;

describe('appParentOptions', () => {
  it('lists the root and nested subs with their paths', () => {
    const items = [
      item('main_scs', 'main', ['club', 'home']),
      item('club', 'sub', ['board', 'members']),
      item('board', 'sub', []),
      item('members', 'navigate'),
      item('home', 'navigate'),
    ];
    expect(appParentOptions(items[0], items, label)).toEqual([
      { id: 'main_scs', path: 'Hauptmenü' },
      { id: 'club', path: 'Hauptmenü › CLUB' },
      { id: 'board', path: 'Hauptmenü › CLUB › BOARD' },
    ]);
  });

  it('skips entries that are not a sub, archived subs and unknown names', () => {
    const items = [
      item('main_scs', 'main', ['ctx', 'old', 'missing', 'sub1']),
      item('ctx', 'context', ['inner']),
      item('inner', 'sub'),
      item('old', 'sub', [], { isArchived: true }),
      item('sub1', 'sub'),
    ];
    expect(appParentOptions(items[0], items, label).map(o => o.id)).toEqual(['main_scs', 'sub1']);
  });

  it('stops at a cycle', () => {
    const items = [
      item('main_scs', 'main', ['a']),
      item('a', 'sub', ['b']),
      item('b', 'sub', ['a']),
    ];
    expect(appParentOptions(items[0], items, label).map(o => o.id)).toEqual(['main_scs', 'a', 'b']);
  });
});
