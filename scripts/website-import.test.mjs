import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { planWrites } from './website-import.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/website-seed.fixture.json', import.meta.url), 'utf8'));

test('a seed without locations plans no location writes', () => {
  const writes = planWrites(fixture(), '/c');
  assert.ok(!writes.some((w) => w.collection === 'locations'));
});

test('locations are planned after the sections with the site tenants forced', () => {
  const s = fixture();
  s.locations = { loc_a: { name: 'Clubhaus', latitude: 47.2, longitude: 8.6, tenants: ['evil'], okey: 'x' } };
  const writes = planWrites(s, '/c');
  const loc = writes.find((w) => w.collection === 'locations');
  assert.equal(loc.id, 'loc_a');
  assert.deepEqual(loc.data, { isArchived: false, index: 'n:Clubhaus w:', name: 'Clubhaus', latitude: 47.2, longitude: 8.6, tenants: writes[0].data.tenants });
  assert.ok(writes.indexOf(loc) > writes.map((w) => w.collection).lastIndexOf('sections'));
});
