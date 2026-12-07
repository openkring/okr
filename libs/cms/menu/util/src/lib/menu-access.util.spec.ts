import { describe, expect, it } from 'vitest';
import { MenuItemModel, Roles, UserModel } from '@okr/shared-models';
import { canOpenMenu } from './menu-access.util';

const user = (roles: Partial<Roles>): UserModel => ({
  roles: { registered: true, privileged: false, contentAdmin: false, resourceAdmin: false, eventAdmin: false,
    memberAdmin: false, treasurer: false, admin: false, groupAdmin: false, ...roles },
} as unknown as UserModel);

const menu = (name: string, roleNeeded?: string): MenuItemModel =>
  ({ name, roleNeeded, action: 'context', menuItems: [] } as unknown as MenuItemModel);

const items = [menu('c-resources', 'resourceAdmin'), menu('c-diary', 'registered'), menu('c-open')];

describe('canOpenMenu', () => {
  it('opens when the user has the role the menu document needs', () => {
    expect(canOpenMenu(items, 'c-resources', user({ resourceAdmin: true }))).toBe(true);
  });

  it('stays closed for a role the button gate allowed but the menu does not (privileged vs resourceAdmin)', () => {
    expect(canOpenMenu(items, 'c-resources', user({ privileged: true }))).toBe(false);
  });

  it('opens for an admin on any menu', () => {
    expect(canOpenMenu(items, 'c-resources', user({ admin: true }))).toBe(true);
  });

  it('opens a menu without roleNeeded for everyone', () => {
    expect(canOpenMenu(items, 'c-open', user({}))).toBe(true);
  });

  it('stays closed for an unknown menu name, an empty name and while the list is still loading', () => {
    expect(canOpenMenu(items, 'c-missing', user({ admin: true }))).toBe(false);
    expect(canOpenMenu(items, '', user({ admin: true }))).toBe(false);
    expect(canOpenMenu(undefined, 'c-diary', user({ admin: true }))).toBe(false);
  });

  describe('deactivated entries (spec 1.203)', () => {
    const entry = (name: string, isDisabled?: boolean): MenuItemModel =>
      ({ name, isDisabled, action: 'navigate', roleNeeded: 'registered' } as unknown as MenuItemModel);
    const ctx = (name: string, children: string[], isDisabled?: boolean): MenuItemModel =>
      ({ name, isDisabled, action: 'context', roleNeeded: 'registered', menuItems: children } as unknown as MenuItemModel);
    const list = [
      ctx('c-off', ['a'], true), ctx('c-all-off', ['x', 'y']), ctx('c-one-on', ['x', 'a']), ctx('c-missing', ['x', 'gone']),
      entry('a'), entry('x', true), entry('y', true),
    ];

    it('stays closed when the menu itself is deactivated', () => {
      expect(canOpenMenu(list, 'c-off', user({ admin: true }))).toBe(false);
    });

    it('stays closed when every entry is deactivated', () => {
      expect(canOpenMenu(list, 'c-all-off', user({ admin: true }))).toBe(false);
    });

    it('opens when at least one entry is active', () => {
      expect(canOpenMenu(list, 'c-one-on', user({}))).toBe(true);
    });

    it('opens when an entry has no document (the «Missing:» placeholder shows)', () => {
      expect(canOpenMenu(list, 'c-missing', user({}))).toBe(true);
    });
  });
});
