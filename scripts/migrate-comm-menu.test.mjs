// Run: node --test scripts/migrate-comm-menu.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { planCommMenu, planMailingBlock } from './migrate-comm-menu.mjs';

test('mailing goes to every tenant with subject, legacy and already-migrated untouched', () => {
  assert.deepEqual(planMailingBlock([
    { id: 'scs', enabledFeatures: ['subject'] },
    { id: 'p13', enabledFeatures: ['subject', 'mailing'] },
    { id: 'elab', enabledFeatures: ['calevent'] },
    { id: 'old', enabledFeatures: undefined },
  ]), ['scs']);
});

const doc = (id, name, action, tenants, menuItems = []) => ({ id, name, action, tenants, menuItems });

const live = [
  doc('main_la', 'main_la', 'main', ['la'], ['home', 'newsletter-all', 'subjects-menu', 'tools-menu', 'version']),
  doc('main_bka', 'main_bka', 'main', ['bka'], ['home', 'tools-menu', 'version']),
  doc('main_kwa', 'main_kwa', 'main', ['kwa'], ['home', 'version']),
  doc('subjects-menu_la', 'subjects-menu', 'sub', ['la'], ['person-contacts', 'mailing-all', 'group-all']),
  doc('tools-menu', 'tools-menu', 'sub', ['la', 'bka'], ['calculator', 'news-center', 'uhu', 'uhu-moderation']),
  doc('newsletter-all', 'newsletter-all', 'navigate', ['la']),
  doc('mailing-all', 'mailing-all', 'navigate', ['la', 'bka']),
  doc('news-center', 'news-center', 'navigate', ['bka']),
  doc('uhu', 'uhu', 'navigate', ['bka']),
  doc('uhu-moderation', 'uhu-moderation', 'navigate', ['bka']),
  doc('c-uhu', 'c-uhu', 'context', ['bka'], ['uhu-profile']),
];

test('creates the shared parent in COMM order for every tenant with a row', () => {
  const { parent } = planCommMenu(live);
  assert.deepEqual(parent, {
    create: true, tenants: ['bka', 'la'],
    menuItems: ['mailing-all', 'newsletter-all', 'uhu', 'uhu-moderation', 'news-center'],
  });
});

test('strips moved rows and places the parent in each root', () => {
  const byId = Object.fromEntries(planCommMenu(live).strip.map((s) => [s.id, s.to]));
  assert.deepEqual(byId['main_la'], ['home', 'comm-menu', 'subjects-menu', 'tools-menu', 'version']); // where newsletter was
  assert.deepEqual(byId['main_bka'], ['home', 'comm-menu', 'tools-menu', 'version']);                 // before tools
  assert.equal(byId['main_kwa'], undefined);                                                            // no rows, untouched
  assert.deepEqual(byId['subjects-menu_la'], ['person-contacts', 'group-all']);
  assert.deepEqual(byId['tools-menu'], ['calculator']);
  assert.equal(byId['c-uhu'], undefined);                                                               // context menus untouched
});

test('a re-run after apply plans nothing', () => {
  const { parent, strip } = planCommMenu(live);
  const after = live.map((d) => {
    const s = strip.find((x) => x.id === d.id);
    return s ? { ...d, menuItems: s.to } : d;
  });
  after.push(doc('comm-menu', 'comm-menu', 'sub', parent.tenants, parent.menuItems));
  const again = planCommMenu(after);
  assert.equal(again.parent, null);
  assert.deepEqual(again.strip, []);
});
