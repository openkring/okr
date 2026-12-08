import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { AVAILABILITY, REASON, UPDATED_BY, parseArgs, planRollout } from './seed-crm-rollout.logic.mjs';

const NOW = '2026-12-08T10:00:00.000Z';

test('the catalogue still ships crm as beta (else the doc is not needed)', () => {
  const catalogue = readFileSync(new URL('../libs/tenant/util/src/lib/feature-blocks.ts', import.meta.url), 'utf8');
  assert.match(catalogue, /id: 'crm',[\s\S]{0,200}?defaultAvailability: 'beta'/);
  assert.equal(AVAILABILITY, 'beta');
});

test('parseArgs: dry run by default, --apply writes, both or unknown is an error', () => {
  assert.deepEqual(parseArgs([]), { apply: false });
  assert.deepEqual(parseArgs(['--dry-run']), { apply: false });
  assert.deepEqual(parseArgs(['--apply']), { apply: true });
  assert.ok(parseArgs(['--apply', '--dry-run']).error);
  assert.ok(parseArgs(['--force']).error);
});

test('creates the full doc when none exists', () => {
  const { write, warnings } = planRollout(undefined, NOW);
  assert.deepEqual(write, {
    availability: 'beta', allowTenants: ['kring'], denyTenants: [], reason: REASON, updatedAt: NOW, updatedBy: UPDATED_BY,
  });
  assert.deepEqual(warnings, []);
});

test('keeps existing allowTenants and appends kring', () => {
  const { write } = planRollout({ availability: 'beta', allowTenants: ['scs'], denyTenants: ['x'], reason: 'pilot' }, NOW);
  assert.deepEqual(write.allowTenants, ['scs', 'kring']);
  assert.deepEqual(write.denyTenants, ['x']);
  assert.equal(write.reason, 'pilot');
  assert.equal(write.availability, 'beta');
});

test('is idempotent: nothing to write when kring is already allowed', () => {
  assert.equal(planRollout({ availability: 'beta', allowTenants: ['kring', 'scs'], denyTenants: [] }, NOW).write, null);
});

test('warns, never removes, when kring is denied or availability differs', () => {
  const { warnings } = planRollout({ availability: 'internal', allowTenants: [], denyTenants: ['kring'] }, NOW);
  assert.equal(warnings.length, 2);
});
