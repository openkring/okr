import { describe, expect, it } from 'vitest';
import { AvatarInfo, GroupModel, ListConfig, ListItemModel } from '@okr/shared-models';

import { canUseList, LIST_ITEM_NAME_LENGTH, nextListIndex, sortListItems, toggleListItemPatch } from './list-section.util';

const item = (name: string, index: number, completedAt = ''): ListItemModel => {
  const i = new ListItemModel('scs');
  i.name = name;
  i.index = String(index);
  i.completedAt = completedAt;
  return i;
};
const by = { key: 'p1', name1: 'Anna', name2: 'Muster' } as AvatarInfo;
const config = (groupKey: string): ListConfig => ({ groupKey, showCompleted: true, allowClear: true });
type Members = Pick<GroupModel, 'memberKeys' | 'adminKeys'>;

describe('list-section util', () => {
  it('has the entry length cap of the rules', () => {
    expect(LIST_ITEM_NAME_LENGTH).toBe(200);
  });

  describe('sortListItems', () => {
    it('orders open by index then name and done by completedAt descending', () => {
      const { open, done } = sortListItems([
        item('c', 2), item('b', 1), item('a', 1),
        item('d1', 0, '2026-12-01T10:00:00Z'), item('d2', 0, '2026-12-02T10:00:00Z'),
      ]);
      expect(open.map(i => i.name)).toEqual(['a', 'b', 'c']);
      expect(done.map(i => i.name)).toEqual(['d2', 'd1']);
    });
  });

  describe('nextListIndex', () => {
    it('compares indexes numerically, not as strings', () => {
      expect(nextListIndex([item('a', 2), item('b', 10)])).toBe(11);
    });
    it('is 0 for an empty list', () => expect(nextListIndex([])).toBe(0));
    it('is max open index + 1 and ignores done entries', () => {
      expect(nextListIndex([item('a', 3), item('b', 1), item('x', 99, '2026-12-01T10:00:00Z')])).toBe(4);
    });
  });

  describe('toggleListItemPatch', () => {
    it('ticks an open entry', () => {
      expect(toggleListItemPatch(item('a', 0), by, 'NOW')).toEqual({ completedAt: 'NOW', completedBy: by });
    });
    it('unticks a done entry', () => {
      expect(toggleListItemPatch(item('a', 0, 'T'), by, 'NOW')).toEqual({ completedAt: '', completedBy: undefined });
    });
  });

  describe('canUseList', () => {
    const group: Members = { memberKeys: ['m1'], adminKeys: ['a1'] };
    it('lets a member in', () => expect(canUseList(config('g'), group, 'm1', false)).toBe(true));
    it('lets an admin-only person in', () => expect(canUseList(config('g'), group, 'a1', false)).toBe(true));
    it('lets a privileged user in', () => expect(canUseList(config('g'), group, 'x', true)).toBe(true));
    it('lets everyone in when groupKey is empty', () => expect(canUseList(config(''), undefined, '', false)).toBe(true));
    it('keeps a non-member out', () => expect(canUseList(config('g'), group, 'x', false)).toBe(false));
    it('keeps an empty personKey out', () => expect(canUseList(config('g'), { memberKeys: [''], adminKeys: [] }, '', false)).toBe(false));
    it('keeps everyone out of an unknown group', () => expect(canUseList(config('g'), undefined, 'm1', false)).toBe(false));
    it('copes with a legacy group without memberKeys', () => {
      expect(canUseList(config('g'), {} as Members, 'm1', false)).toBe(false);
    });
  });
});
