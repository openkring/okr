// Run: node --test scripts/migrate-travel-menu.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { planTravelMenu } from './migrate-travel-menu.mjs';

const doc = (id, name, action, tenants, menuItems = []) => ({ id, name, action, tenants, menuItems });

const live = [
  doc('main_bka', 'main_bka', 'main', ['bka'], ['home', 'diary', 'journal', 'trip-tracker', 'flighttracker', 'tools-menu', 'version']),
  doc('main_scs', 'main_scs', 'main', ['scs'], ['home', 'sport-menu', 'tools-menu', 'version']),
  doc('main_kwa', 'main_kwa', 'main', ['kwa'], ['home', 'version']),
  doc('main_bkg', 'main_bkg', 'main', ['bkg'], ['home', 'tracker', 'version']),
  doc('sport-menu', 'sport-menu', 'sub', ['scs'], ['logbuch', 'trip-tracker']),
  doc('diary', 'diary', 'navigate', ['bka']),
  doc('journal', 'journal', 'navigate', ['bka']),
  doc('trip-tracker', 'trip-tracker', 'navigate', ['bka', 'scs']),
  doc('flighttracker', 'flighttracker', 'navigate', ['bka', 'kwa']), // kwa: listed on the doc, not in its menu
  doc('tracker', 'tracker', 'navigate', ['bkg']),
  doc('c-diary', 'c-diary', 'context', ['bka'], ['diary-add']),
];

test('creates the shared parent in TRAVEL order for every tenant with a row', () => {
  assert.deepEqual(planTravelMenu(live).parent, {
    create: true, tenants: ['bka'],
    menuItems: ['diary', 'journal', 'trip-tracker', 'flighttracker'],
  });
});

test('strips moved rows and places the parent in each root', () => {
  const byId = Object.fromEntries(planTravelMenu(live).strip.map((s) => [s.id, s.to]));
  assert.deepEqual(byId['main_bka'], ['home', 'travel-menu', 'tools-menu', 'version']); // where diary was
  assert.equal(byId['main_scs'], undefined);   // one row only: stays in sport-menu, no «Reisen»
  assert.equal(byId['main_kwa'], undefined);
  assert.equal(byId['sport-menu'], undefined);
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

test('a tenant whose menus do not list a row gets no parent', () => {
  const { parent, strip } = planTravelMenu(live);
  assert.ok(!parent.tenants.includes('kwa'));
  assert.ok(!strip.some((s) => s.id === 'main_kwa'));
});

test('the duplicate tracker row is stripped, not moved', () => {
  const { parent, strip } = planTravelMenu(live);
  assert.ok(!parent.menuItems.includes('tracker'));
  assert.ok(!parent.tenants.includes('bkg'));
  assert.equal(strip.find((s) => s.id === 'main_bkg'), undefined);   // bkg here has no travel row besides it
});

test('a menu shared by a migrating and a staying tenant is refused', () => {
  const mixed = [...live, doc('shared-sub', 'shared-sub', 'sub', ['bka', 'kwa'], ['diary'])];
  assert.throws(() => planTravelMenu(mixed), /resolve by hand/);
});

test('Strecke aufzeichnen stays with the Logbuch and does not count towards «Reisen»', () => {
  const docs = [
    doc('main_okr', 'main_okr', 'main', ['okr'], ['home', 'logbuch', 'flighttracker', 'trip-tracker', 'diary', 'version']),
    doc('logbuch', 'logbuch', 'navigate', ['okr']),
    doc('flighttracker', 'flighttracker', 'navigate', ['okr']),
    doc('trip-tracker', 'trip-tracker', 'navigate', ['okr']),
    doc('diary', 'diary', 'navigate', ['okr']),
  ];
  const { parent, strip } = planTravelMenu(docs);
  assert.deepEqual(parent.menuItems, ['diary', 'journal', 'trip-tracker', 'flighttracker'].filter((n) => docs.some((d) => d.name === n)));
  assert.deepEqual(parent.tenants, ['okr']);
  assert.deepEqual(strip.find((s) => s.id === 'main_okr').to, ['home', 'logbuch', 'travel-menu', 'trip-tracker', 'version']);
  // with only the flight tracker left besides it, nothing happens
  const one = planTravelMenu(docs.map((d) => d.id === 'main_okr' ? { ...d, menuItems: ['home', 'logbuch', 'flighttracker', 'trip-tracker'] } : d));
  assert.equal(one.parent, null);
  assert.deepEqual(one.strip, []);
});
