// Run: node --test scripts/migrate-travel-menu.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { planTravelMenu } from './migrate-travel-menu.mjs';

const doc = (id, name, action, tenants, menuItems = []) => ({ id, name, action, tenants, menuItems });

const live = [
  doc('main_bka', 'main_bka', 'main', ['bka'], ['home', 'diary', 'journal', 'trip-tracker', 'flighttracker', 'tools-menu', 'version']),
  doc('main_scs', 'main_scs', 'main', ['scs'], ['home', 'sport-menu', 'tools-menu', 'version']),
  doc('main_kwa', 'main_kwa', 'main', ['kwa'], ['home', 'version']),
  doc('sport-menu', 'sport-menu', 'sub', ['scs'], ['logbuch', 'trip-tracker']),
  doc('diary', 'diary', 'navigate', ['bka']),
  doc('journal', 'journal', 'navigate', ['bka']),
  doc('trip-tracker', 'trip-tracker', 'navigate', ['bka', 'scs']),
  doc('flighttracker', 'flighttracker', 'navigate', ['bka']),
  doc('c-diary', 'c-diary', 'context', ['bka'], ['diary-add']),
];

test('creates the shared parent in TRAVEL order for every tenant with a row', () => {
  assert.deepEqual(planTravelMenu(live).parent, {
    create: true, tenants: ['bka', 'scs'],
    menuItems: ['diary', 'journal', 'trip-tracker', 'flighttracker'],
  });
});

test('strips moved rows and places the parent in each root', () => {
  const byId = Object.fromEntries(planTravelMenu(live).strip.map((s) => [s.id, s.to]));
  assert.deepEqual(byId['main_bka'], ['home', 'travel-menu', 'tools-menu', 'version']); // where diary was
  assert.deepEqual(byId['main_scs'], ['home', 'sport-menu', 'travel-menu', 'tools-menu', 'version']); // before tools
  assert.equal(byId['main_kwa'], undefined);
  assert.deepEqual(byId['sport-menu'], ['logbuch']);
  assert.equal(byId['c-diary'], undefined);
});

test('a re-run after apply plans nothing', () => {
  const { parent, strip } = planTravelMenu(live);
  const after = live.map((d) => {
    const s = strip.find((x) => x.id === d.id);
    return s ? { ...d, menuItems: s.to } : d;
  });
  after.push(doc('travel-menu', 'travel-menu', 'sub', parent.tenants, parent.menuItems));
  const again = planTravelMenu(after);
  assert.equal(again.parent, null);
  assert.deepEqual(again.strip, []);
});
