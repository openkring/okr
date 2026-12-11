// Run: node --test scripts/lib/avatar-doc.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { avatarDoc } from './avatar-doc.mjs';

test('person: person.<okey> with the person tenants, never system', () => {
  assert.deepEqual(avatarDoc('person', 'p1', 'okr', ['okr', 'bka']), { id: 'person.p1', tenants: ['okr', 'bka'] });
  assert.deepEqual(avatarDoc('person', 'p1', 'okr'), { id: 'person.p1', tenants: ['okr'] });
});

test('org and location: bare id, system', () => {
  assert.deepEqual(avatarDoc('org', 'o1', 'okr'), { id: 'org.o1', tenants: ['system'] });
  assert.deepEqual(avatarDoc('location', 'l1', 'okr'), { id: 'location.l1', tenants: ['system'] });
});

test('group, responsibility, resource: tenant-prefixed id, own tenant', () => {
  for (const t of ['group', 'responsibility', 'resource']) {
    assert.deepEqual(avatarDoc(t, 'k1', 'okr'), { id: `okr.${t}.k1`, tenants: ['okr'] });
  }
});

test('unknown subject type throws', () => {
  assert.throws(() => avatarDoc('widget', 'x', 'okr'));
});
