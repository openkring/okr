// Run: node --test scripts/migrate-weather-menu.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CONTEXT_DOCS, DIVIDER_NAME, ROW, pageIdOf, planWeatherMenu } from './migrate-weather-menu.mjs';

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
  assert.deepEqual(plan.parents, [{ id: 'travel-menu', tenants: ['bka', 'bkg'], menuItems: ['diary', 'journal', 'trip-tracker', 'flighttracker', 'weather'] }]);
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
  assert.deepEqual(plan.parents, [{ id: 'travel-menu', tenants: ['bka', 'x'], menuItems: ['diary', 'weather'] }]);
  assert.deepEqual(plan.rows, []);
});

test('idempotent: the migrated state plans nothing', () => {
  const plan = planWeatherMenu(LIVE, ['zwi4']);
  const after = LIVE.map((d) => {
    const m = plan.menus.find((x) => x.id === d.id);
    if (m) return { ...d, menuItems: m.to };
    const parent = plan.parents.find((x) => x.id === d.id);
    if (parent) return { ...d, ...parent };
    if (plan.renames.some((r) => r.id === d.id)) return { ...d, name: DIVIDER_NAME };
    const row = plan.rows.find((r) => r.id === d.id);
    return row ? { ...d, ...row.patch } : d;
  });
  const again = planWeatherMenu(after, ['zwi4', 'weather_bka']);
  assert.deepEqual([again.renames, again.rows, again.pages, again.menus, again.parents], [[], [], [], [], []]);
});

test('weather page: the row reaches the weather tenants of Reisen, the context menu every weather tenant', () => {
  const plan = planWeatherMenu(LIVE, ['zwi4'], ['bka', 'bkg', 'scs']);
  assert.deepEqual(plan.rows[0].patch.tenants, ['bka', 'bkg']); // scs has no travel-menu
  assert.equal(plan.rows[0].patch.url, '/weather/c-weather');
  assert.deepEqual(plan.contexts.map((c) => [c.id, c.create, c.tenants]),
    CONTEXT_DOCS.map((c) => [c.name, true, ['bka', 'bkg', 'scs']]));
  const ctx = plan.contexts.find((c) => c.id === 'c-weather');
  assert.deepEqual(ctx.fields.menuItems, ['weather-locations', 'weather-sections']);
  assert.equal(ctx.fields.isArchived, false);
});

test('weather page: an existing context doc is only extended, and nothing is planned without weather tenants', () => {
  const docs = [...LIVE, doc('cw', 'c-weather', 'context', ['bka'], ['weather-locations', 'weather-sections'])];
  const plan = planWeatherMenu(docs, ['zwi4'], ['bka', 'bkg']);
  assert.deepEqual(plan.contexts.find((c) => c.id === 'cw'), { id: 'cw', create: false, tenants: ['bka', 'bkg'] });
  assert.deepEqual(planWeatherMenu(LIVE, ['zwi4']).contexts, []);
});

test('weather page: the migrated state plans nothing, context menus included', () => {
  const plan = planWeatherMenu(LIVE, ['zwi4'], ['bka', 'bkg']);
  const after = LIVE.map((d) => {
    const m = plan.menus.find((x) => x.id === d.id);
    if (m) return { ...d, menuItems: m.to };
    const parent = plan.parents.find((x) => x.id === d.id);
    if (parent) return { ...d, ...parent };
    if (plan.renames.some((r) => r.id === d.id)) return { ...d, name: DIVIDER_NAME };
    const row = plan.rows.find((r) => r.id === d.id);
    return row ? { ...d, ...row.patch } : d;
  }).concat(plan.contexts.map((c) => ({ id: c.id, ...c.fields, tenants: c.tenants })));
  const again = planWeatherMenu(after, ['zwi4', 'weather_bka'], ['bka', 'bkg']);
  assert.deepEqual([again.renames, again.rows, again.pages, again.menus, again.parents, again.contexts], [[], [], [], [], [], []]);
});

test('a tenant fork of Reisen gets the row too, a fork without weather tenants does not', () => {
  // Live shape on 2026-12-23: bkg edited «Reisen» and has its own doc.
  const docs = [
    ...LIVE.filter((d) => d.id !== 'travel-menu'),
    doc('travel-menu_bkg', 'travel-menu', 'sub', ['bkg'], ['diary']),
    doc('travel-menu_okr', 'travel-menu', 'sub', ['okr'], ['diary']),
    doc('travel-menu', 'travel-menu', 'sub', ['bka'], ['journal']),
  ];
  const plan = planWeatherMenu(docs, ['zwi4'], ['bka', 'bkg']);
  assert.deepEqual(plan.parents, [
    { id: 'travel-menu_bkg', tenants: ['bkg'], menuItems: ['diary', 'weather'] },
    { id: 'travel-menu', tenants: ['bka'], menuItems: ['journal', 'weather'] },
  ]);
  assert.deepEqual(plan.rows[0].patch.tenants, ['bka', 'bkg']);
});
