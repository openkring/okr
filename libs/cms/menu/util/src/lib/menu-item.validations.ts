
import { enforce, omitWhen, staticSuite, test } from 'vest';

// Vest messages are BARE keys, never '@'-prefixed: okr-error-note resolves a message
// without '@' as `validation.<key>` from the app's main bundle, which is where these
// strings live. An '@'-prefixed message is instead looked up as a TOP-LEVEL bundle key
// and silently misses — that is what rendered these four as empty error notes.

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, MAX_MENU_BAR_ITEMS, MAX_STATIC_BULLET_SIZE, MAX_STATIC_MENU_ITEMS, MAX_STATIC_SUB_ITEMS, MAX_SUBMENU_OFFSET, MIN_STATIC_BULLET_SIZE, NAME_LENGTH } from '@okr/shared-constants';
import { MenuItemModel } from '@okr/shared-models';
import { booleanValidations, isArrayOfBaseProperties, isArrayOfStrings, numberValidations, stringValidations, urlValidations } from '@okr/shared-util-core';

import { countBarItems } from './menu-bar.util';
import { isStaticBulletColor } from './menu-static.util';

/**
 * `childActions` maps the `name` of each child row of a root menu to its `action`. The suite cannot
 * look the documents up, so the form passes them in; a child that is missing from it is not checked
 * for a submenu and counts as a row. `childMenus` maps the `name` of a submenu to its own `menuItems`;
 * the static menu checks need it to look one level down.
 */
export const menuItemValidations = staticSuite((
  model: MenuItemModel, tenants: string, tags: string,
  childActions: Record<string, string> = {}, childMenus: Record<string, string[]> = {},
) => {
  stringValidations('okey', model.okey);
  stringValidations('name', model.name, LONG_NAME_LENGTH);
//  tenantValidations(model.tenants);
  stringValidations('action', model.action, undefined, 0, true);
  // url needs to be validated as string, because it can contain a function name
  stringValidations('url', model.url, LONG_NAME_LENGTH);
  // `index` is generated (get<Model>Index) and the service overwrites it at save time, AFTER
  // this suite runs — a cap here can only reject a value the user cannot see or edit, so the
  // form would just never offer its save bar. Left uncapped on purpose; see vest.util.
  stringValidations('index', model.index);
  booleanValidations('isArchived', model.isArchived, false);

  //tagValidations(_tags, 'tags', model.tags);
  stringValidations('description', model.description, DESCRIPTION_LENGTH);
  // NAME_LENGTH, not SHORT_NAME_LENGTH: a label is often an i18n key, and live keys are up to 49 characters long
  stringValidations('label', model.label, NAME_LENGTH);
  stringValidations('icon', model.icon);
  // free-text search words, absent on every legacy row — only checked once set
  omitWhen(model.nickName === undefined, () => {
    stringValidations('nickName', model.nickName, LONG_NAME_LENGTH);
  });
  // optional, and absent on every existing row — only checked once it is set
  omitWhen(model.info === undefined, () => {
    stringValidations('info', model.info, DESCRIPTION_LENGTH);
  });
  stringValidations('roleNeeded', model.roleNeeded, undefined, 0, true);

  omitWhen(model.data === undefined, () => {
    test('data', 'menuDataProperty', () => {
      enforce(isArrayOfBaseProperties(model.data)).isTruthy();
    });
  });

  omitWhen(model.action !== 'sub', () => {
    test('menuItems', 'menuSubMenuItemsMissing', () => {
      enforce(model.menuItems).isNotUndefined();
    });
  });

  omitWhen(model.menuItems === undefined, () => {
    test('menuItems', 'menuItemsType', () => {
      enforce(isArrayOfStrings(model.menuItems)).isTruthy();
    });
  });

  // if MenuAction.Navigate|Browse -> url must be defined
  omitWhen(model.action !== 'browse' && model.action !== 'navigate', () => {
    test('menuItems', 'menuItemsEmptySubMenu', () => {
      enforce(model.menuItems).isEmpty();
    });
  });  

  // `menuType` is a selector value, so it carries no length cap (see the building-forms skill).
  // A non-array `menuItems` is reported by 'menuItemsType' above; here it counts as no rows.
  const children = Array.isArray(model.menuItems) ? model.menuItems : [];
  // The limit applies to the bar layouts only; a vertical or absent menuType never reaches these.
  omitWhen(model.action !== 'main' || model.menuType !== 'top', () => {
    test('menuItems', 'menuTopTooManyItems', () => {
      enforce(countBarItems(children, childActions)).lessThanOrEquals(MAX_MENU_BAR_ITEMS);
    });
  });

  omitWhen(model.action !== 'main' || model.menuType !== 'segmented', () => {
    test('menuItems', 'menuSegmentedTooManyItems', () => {
      enforce(countBarItems(children, childActions)).lessThanOrEquals(MAX_MENU_BAR_ITEMS);
    });
    // a segment says «one of these peers is selected»; it has no dropdown for a `sub` row
    test('menuItems', 'menuSegmentedNoSubmenus', () => {
      enforce(children.some(name => childActions[name] === 'sub')).isFalsy();
    });
  });

  // the static menu: one level of submenus, at most 8 rows and 2 children per submenu
  omitWhen(model.action !== 'main' || model.menuType !== 'static', () => {
    const submenus = children.filter(name => childActions[name] === 'sub');
    const grandchildren = (name: string): string[] => (Array.isArray(childMenus[name]) ? childMenus[name] : []);
    test('menuItems', 'menuStaticTooManyItems', () => {
      enforce(countBarItems(children, childActions)).lessThanOrEquals(MAX_STATIC_MENU_ITEMS);
    });
    // every child counts except dividers and account keys; a child missing from childActions counts
    // too (same rule as the root). A nested `sub` counts as well, besides raising the nested error.
    test('menuItems', 'menuStaticTooManyChildren', () => {
      enforce(submenus.every(name => countBarItems(grandchildren(name), childActions) <= MAX_STATIC_SUB_ITEMS)).isTruthy();
    });
    test('menuItems', 'menuStaticNestedSubmenu', () => {
      enforce(submenus.some(name => grandchildren(name).some(c => childActions[c] === 'sub'))).isFalsy();
    });
  });

  // optional, and absent on every existing doc — only checked once it is set. The enum fields are
  // selector values and take no length cap (see the building-forms skill).
  omitWhen(model.staticMenu?.bulletSize === undefined, () => {
    numberValidations('staticMenu.bulletSize', model.staticMenu?.bulletSize, true, MIN_STATIC_BULLET_SIZE, MAX_STATIC_BULLET_SIZE);
  });
  omitWhen(model.staticMenu?.bulletColor === undefined, () => {
    test('staticMenu.bulletColor', 'menuStaticBulletColor', () => {
      enforce(typeof model.staticMenu?.bulletColor === 'string' && isStaticBulletColor(model.staticMenu.bulletColor)).isTruthy();
    });
  });

  // optional, and absent on every existing doc — only checked once it is set
  omitWhen(model.submenuOffset === undefined, () => {
    numberValidations('submenuOffset', model.submenuOffset, true, 0, MAX_SUBMENU_OFFSET);
  });
});
