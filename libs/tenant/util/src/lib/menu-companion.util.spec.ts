import { describe, expect, it } from 'vitest';
import type { MenuItemModel } from '@okr/shared-models';
import type { MenuSpec } from './feature-catalogue.types';
import { companionHost, insertAfterCompanion, isListedInMenus, planCompanionPlacement } from './menu-companion.util';

const doc = (name: string, action: string, tenants: string[], menuItems: string[] = []): MenuItemModel =>
  ({ okey: name, name, action, tenants, menuItems, isArchived: false } as unknown as MenuItemModel);
const index = (...docs: MenuItemModel[]): Map<string, MenuItemModel> => new Map(docs.map((d) => [d.name, d]));

const tracker: MenuSpec = {
  key: 'trip-tracker', name: 'trip-tracker', url: '/tracker', action: 'navigate', roleNeeded: 'registered',
  icon: 'track', label: '@item.trip-tracker', goesWith: 'logbuch',
};
const travel = (children: MenuSpec[]): MenuSpec => ({
  key: 'travel-menu', name: 'travel-menu', url: '', action: 'sub', roleNeeded: 'registered',
  icon: 'airplane', label: '@item.travel-menu', children,
});
const diary: MenuSpec = { ...tracker, key: 'diary', name: 'diary', url: '/diary', goesWith: undefined };

const scs = index(
  doc('main_scs', 'main', ['scs'], ['dashboard', 'sport-menu', 'version']),
  doc('sport-menu', 'sub', ['scs'], ['logbuch', 'weather']),
  doc('logbuch', 'navigate', ['scs']),
);

describe('companionHost', () => {
  it('finds the tenant menu that lists the companion', () => {
    expect(companionHost('logbuch', 'scs', scs)?.name).toBe('sport-menu');
  });
  it('is undefined for another tenant or without the companion row', () => {
    expect(companionHost('logbuch', 'bka', scs)).toBeUndefined();
    expect(companionHost('logbuch', 'scs', index(doc('sport-menu', 'sub', ['scs'], ['logbuch'])))).toBeUndefined();
  });
});

describe('planCompanionPlacement', () => {
  it('cuts the row out and drops the carrier sub when the companion is shown', () => {
    const { specs, placed } = planCompanionPlacement([travel([tracker])], 'scs', scs);
    expect(specs).toEqual([]);
    expect(placed.map((p) => [p.spec.key, p.host.name])).toEqual([['trip-tracker', 'sport-menu']]);
  });
  it('keeps the sub with its other children', () => {
    const { specs } = planCompanionPlacement([travel([diary, tracker])], 'scs', scs);
    expect(specs).toEqual([expect.objectContaining({ key: 'travel-menu', children: [diary] })]);
  });
  it('leaves everything at its declared place without the companion', () => {
    const bka = index(doc('main_bka', 'main', ['bka'], ['dashboard']));
    const { specs, placed } = planCompanionPlacement([travel([tracker])], 'bka', bka);
    expect(placed).toEqual([]);
    expect(specs).toEqual([travel([tracker])]);
  });
});

describe('insertAfterCompanion / isListedInMenus', () => {
  it('inserts right after the companion, appends without it, keeps an existing entry', () => {
    expect(insertAfterCompanion(['logbuch', 'weather'], 'trip-tracker', 'logbuch')).toEqual(['logbuch', 'trip-tracker', 'weather']);
    expect(insertAfterCompanion(['weather'], 'trip-tracker', 'logbuch')).toEqual(['weather', 'trip-tracker']);
    const same = ['logbuch', 'trip-tracker'];
    expect(insertAfterCompanion(same, 'trip-tracker', 'logbuch')).toBe(same);
  });
  it('sees a row listed in any of the tenant menus', () => {
    expect(isListedInMenus('logbuch', 'scs', scs)).toBe(true);
    expect(isListedInMenus('trip-tracker', 'scs', scs)).toBe(false);
  });
});
