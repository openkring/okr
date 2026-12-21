// Run: node --test scripts/migrate-weather-menu.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DIVIDER_NAME, ROW, pageIdOf, planWeatherMenu } from './migrate-weather-menu.mjs';

const doc = (id, name, action, tenants, menuItems = [], extra = {}) => ({ id, name, action, tenants, menuItems, ...extra });

// Live shape on 2026-12-21.
const LIVE = [
  doc('main_bka', 'main_bka', 'main', ['bka'], ['dashboard', 'album', 'travel-menu', 'weather', 'tools-menu', 'version']),
  doc('main_scs', 'main_scs', 'main', ['scs'], ['dashboard', 'sport-menu', 'version']),
  doc('sport-menu', 'sport-menu', 'sub', ['scs'], ['logbuch', 'trip-tracker', 'weather', 'srv-license']),
  doc('travel-menu', 'travel-menu', 'sub', ['bka', 'bkg'], ['diary', 'journal', 'trip-tracker', 'flighttracker']),
  doc('k37', 'weather', 'navigate', ['bka'], [], { url: '/private/zwi4/c-contentpage', label: 'Wetter', icon: 'sunny', roleNeeded: 'registered' }),
  doc('gulg', 'weather', 'divider', ['scs'], [], { url: '', label: '', icon: 'help-circle', roleNeeded: 'admin' }),
];

test('pageIdOf reads the page segment of a CMS url', () => {
  assert.equal(pageIdOf('/private/zwi4/c-contentpage'), 'zwi4');
  assert.equal(pageIdOf('/public/help/c-contentpage'), 'help');
  assert.equal(pageIdOf('/tracker'), undefined);
});

test('live data: bka row moves into Reisen with its page, scs divider steps aside', () => {
  const plan = planWeatherMenu(LIVE, ['zwi4']);
  assert.deepEqual(plan.renames, [{ id: 'gulg' }]);
  assert.deepEqual(plan.pages, [{ from: 'zwi4', to: 'weather_bka', tenant: 'bka' }]);
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0].patch.url, ROW.url);
  assert.equal(plan.rows[0].patch.label, '@item.weather');
  assert.equal(plan.rows[0].patch.icon, undefined); // already sunny
  assert.deepEqual(plan.parent, { id: 'travel-menu', tenants: ['bka', 'bkg'], menuItems: ['diary', 'journal', 'trip-tracker', 'flighttracker', 'weather'] });
  const byId = Object.fromEntries(plan.menus.map((m) => [m.id, m.to]));
  assert.deepEqual(byId['main_bka'], ['dashboard', 'album', 'travel-menu', 'tools-menu', 'version']);
  assert.deepEqual(byId['sport-menu'], ['logbuch', 'trip-tracker', DIVIDER_NAME, 'srv-license']);
  assert.equal(byId['main_scs'], undefined);
  assert.deepEqual(plan.tenants, ['bka']);
});

test('an existing weather_<tenant> page is not copied again', () => {
  assert.deepEqual(planWeatherMenu(LIVE, ['zwi4', 'weather_bka']).pages, []);
});

test('a root without travel-menu gets it where weather was', () => {
  const docs = [
    doc('main_x', 'main_x', 'main', ['x'], ['home', 'weather', 'version']),
    doc('travel-menu', 'travel-menu', 'sub', ['bka'], ['diary']),
    doc('w', 'weather', 'navigate', ['x'], [], { url: ROW.url, ...ROW }),
  ];
  const plan = planWeatherMenu(docs, []);
  assert.deepEqual(plan.menus, [{ id: 'main_x', from: ['home', 'weather', 'version'], to: ['home', 'travel-menu', 'version'] }]);
  assert.deepEqual(plan.parent, { id: 'travel-menu', tenants: ['bka', 'x'], menuItems: ['diary', 'weather'] });
  assert.deepEqual(plan.rows, []);
});

test('idempotent: the migrated state plans nothing', () => {
  const plan = planWeatherMenu(LIVE, ['zwi4']);
  const after = LIVE.map((d) => {
    const m = plan.menus.find((x) => x.id === d.id);
    if (m) return { ...d, menuItems: m.to };
    if (plan.parent && d.id === plan.parent.id) return { ...d, tenants: plan.parent.tenants, menuItems: plan.parent.menuItems };
    if (plan.renames.some((r) => r.id === d.id)) return { ...d, name: DIVIDER_NAME };
    const row = plan.rows.find((r) => r.id === d.id);
    return row ? { ...d, ...row.patch } : d;
  });
  const again = planWeatherMenu(after, ['zwi4', 'weather_bka']);
  assert.deepEqual([again.renames, again.rows, again.pages, again.menus, again.parent], [[], [], [], [], null]);
});
