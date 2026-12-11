// Run: node --test scripts/lib/avatar-tenancy-migration.test.mjs
// Spec: planning/specs/2026-12-11-avatar-tenancy-spec.md §7 (M1–M7).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyAvatarPlan, parseAvatarId, planAvatarMigration } from './avatar-tenancy-migration.mjs';

const path = (tid, type, okey, file) => `tenant/${tid}/${type}/${okey}/avatar/${file}`;

function fixture() {
  const avatars = [
    // M1: bare person with system
    { id: 'person.a', tenants: ['bka', 'scs', 'system'], storagePath: path('scs', 'person', 'a', '1000.jpg') },
    // M2: single override without bare doc
    { id: 'bka.person.x', tenants: ['bka'], storagePath: path('bka', 'person', 'x', '1500.jpg'), seedBatch: 'uzh' },
    // M2 Review Focus 5: two overrides, newest wins
    { id: 'scs.person.y', tenants: ['scs'], storagePath: path('scs', 'person', 'y', '1700.jpg') },
    { id: 'p13.person.y', tenants: ['p13'], storagePath: path('p13', 'person', 'y', '1800.jpg') },
    // M3: override with a second tenant next to an existing bare doc
    { id: 'person.z', tenants: ['scs', 'bka'], storagePath: path('scs', 'person', 'z', '1100.jpg') },
    { id: 'scs.person.z', tenants: ['scs', 'bka'], storagePath: path('scs', 'person', 'z', '1200.jpg') },
    // M4: bare org without system
    { id: 'org.o', tenants: ['bka', 'scs'], storagePath: path('bka', 'org', 'o', '1300.png') },
    // M5: org override without a bare doc
    { id: 'bka.org.q', tenants: ['bka'], storagePath: path('la21staefa', 'org', 'q', '1400.png') },
    // M6: override in another tenant's folder
    { id: 'org.r', tenants: ['system'], storagePath: path('bka', 'org', 'r', '1000.png') },
    { id: 'bka.org.r', tenants: ['bka'], storagePath: path('la21staefa', 'org', 'r', '1900.png') },
    // consistent, untouched
    { id: 'location.l', tenants: ['system'], storagePath: path('bka', 'location', 'l', '1.png') },
    { id: 'scs.group.g', tenants: ['scs'], storagePath: path('scs', 'group', 'g', '1.png') },
    // okey with a dot
    { id: 'scs.group.g.2', tenants: ['scs', 'bka'], storagePath: path('scs', 'group', 'g.2', '1.png') },
    // unknown shape / no storagePath: reported, never touched
    { id: 'scs.section.s', tenants: ['bka'], storagePath: 'x' },
    { id: 'bka.person.nopath', tenants: ['bka', 'scs'] },
    // M7: bare person without a person doc
    { id: 'person.ghost', tenants: ['bka', 'system'], storagePath: path('bka', 'person', 'ghost', '1.jpg') },
  ];
  const persons = new Map([
    ['a', ['bka', 'scs', 'system']],
    ['x', ['bka', 'scs']],
    ['y', ['scs', 'p13']],
    ['z', ['scs', 'bka']],
    ['nopath', ['bka']],
  ]);
  return { avatars, persons };
}

const ids = (ops) => ops.map((o) => `${o.kind}:${o.id}`);

test('parseAvatarId: bare, tenant-prefixed, dotted okey, unknown', () => {
  assert.deepEqual(parseAvatarId('person.a.b'), { shape: 'bare', type: 'person', okey: 'a.b' });
  assert.deepEqual(parseAvatarId('scs.org.o.1'), { shape: 'tenant', tid: 'scs', type: 'org', okey: 'o.1' });
  assert.deepEqual(parseAvatarId('scs.section.s'), { shape: 'unknown' });
  assert.deepEqual(parseAvatarId('person'), { shape: 'unknown' });
});

test('M1: bare person gets the person tenants, system dropped and reported', () => {
  const { steps, report } = planAvatarMigration(fixture());
  assert.deepEqual(steps.M1, [{ kind: 'set', id: 'person.a', data: { tenants: ['bka', 'scs'] } }]);
  assert.ok(report.personSystemFiltered.includes('a'));
});

test('M2: single override becomes the portrait, old id deleted', () => {
  const { steps } = planAvatarMigration(fixture());
  const create = steps.M2.find((o) => o.id === 'person.x');
  assert.deepEqual(create, {
    kind: 'create', id: 'person.x', from: 'bka.person.x',
    data: { tenants: ['bka', 'scs'], storagePath: path('bka', 'person', 'x', '1500.jpg'), seedBatch: 'uzh' },
  });
  assert.ok(ids(steps.M2).includes('delete:bka.person.x'));
});

test('M2: several overrides, the newest becomes the portrait, the others stay', () => {
  const { steps } = planAvatarMigration(fixture());
  const create = steps.M2.find((o) => o.id === 'person.y');
  assert.equal(create.from, 'p13.person.y');
  assert.equal(create.data.storagePath, path('p13', 'person', 'y', '1800.jpg'));
  assert.deepEqual(create.data.tenants, ['scs', 'p13']);
  assert.ok(ids(steps.M2).includes('delete:p13.person.y'));
  const all = Object.values(steps).flat().filter((o) => typeof o === 'object');
  assert.ok(!all.some((o) => o.id === 'scs.person.y'), 'scs.person.y stays untouched with [scs]');
});

test('M2 skips docs without storagePath and reports them', () => {
  const { steps, report } = planAvatarMigration(fixture());
  assert.ok(!steps.M2.some((o) => o.id === 'person.nopath'));
  assert.ok(report.noStoragePath.includes('bka.person.nopath'));
});

test('M3: remaining tenant docs get [tid] only', () => {
  const { steps } = planAvatarMigration(fixture());
  assert.deepEqual(steps.M3, [
    { kind: 'set', id: 'scs.person.z', data: { tenants: ['scs'] } },
    { kind: 'set', id: 'scs.group.g.2', data: { tenants: ['scs'] } },
  ]);
});

test('M4: bare org gets system', () => {
  const { steps } = planAvatarMigration(fixture());
  assert.deepEqual(steps.M4, [{ kind: 'set', id: 'org.o', data: { tenants: ['system'] } }]);
});

test('M5: org override without a bare doc is promoted to system, path kept', () => {
  const { steps } = planAvatarMigration(fixture());
  assert.deepEqual(steps.M5, [
    { kind: 'create', id: 'org.q', from: 'bka.org.q', data: { tenants: ['system'], storagePath: path('la21staefa', 'org', 'q', '1400.png') } },
    { kind: 'delete', id: 'bka.org.q' },
  ]);
});

test('M6: override in another tenant folder is copied into its own folder', () => {
  const { steps } = planAvatarMigration(fixture());
  assert.deepEqual(steps.M6, [{
    kind: 'copyObject', id: 'bka.org.r',
    from: path('la21staefa', 'org', 'r', '1900.png'), to: path('bka', 'org', 'r', '1900.png'),
  }]);
});

test('M7 and unknown shapes: reported only', () => {
  const { steps, report } = planAvatarMigration(fixture());
  assert.deepEqual(steps.M7, ['person.ghost']);
  assert.deepEqual(report.unknownShape, ['scs.section.s']);
  const touched = new Set(Object.values(steps).flat().filter((o) => typeof o === 'object').map((o) => o.id));
  for (const id of ['person.ghost', 'scs.section.s', 'bka.person.nopath', 'location.l', 'scs.group.g']) assert.ok(!touched.has(id), id);
});

test('idempotent: planning on the planner output plans nothing', () => {
  const input = fixture();
  const first = planAvatarMigration(input);
  const after = applyAvatarPlan(input.avatars, first.steps);
  const second = planAvatarMigration({ avatars: after, persons: input.persons });
  for (const s of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6']) assert.deepEqual(second.steps[s], [], s);
  assert.deepEqual(second.steps.M7, first.steps.M7);
  // spot check the applied state
  const byId = new Map(after.map((a) => [a.id, a]));
  assert.deepEqual(byId.get('person.y').tenants, ['scs', 'p13']);
  assert.deepEqual(byId.get('scs.person.y').tenants, ['scs']);
  assert.ok(!byId.has('p13.person.y'));
  assert.equal(byId.get('bka.org.r').storagePath, path('bka', 'org', 'r', '1900.png'));
});

test('M2/M5: an archived override is never promoted; the newest non-archived one is', () => {
  const avatars = [
    { id: 'scs.person.v', tenants: ['scs'], storagePath: path('scs', 'person', 'v', '1700.jpg'), isArchived: false },
    { id: 'p13.person.v', tenants: ['p13'], storagePath: path('p13', 'person', 'v', '1800.jpg'), isArchived: true },
    { id: 'bka.org.w', tenants: ['bka'], storagePath: path('bka', 'org', 'w', '1900.png'), isArchived: true },
    { id: 'scs.org.w', tenants: ['scs'], storagePath: path('scs', 'org', 'w', '1100.png') },
  ];
  const persons = new Map([['v', ['scs', 'p13']]]);
  const { steps, report } = planAvatarMigration({ avatars, persons });
  assert.deepEqual(steps.M2.map((o) => [o.kind, o.id, o.from]), [['create', 'person.v', 'scs.person.v'], ['delete', 'scs.person.v', undefined]]);
  assert.equal(steps.M2[0].data.isArchived, false);
  assert.deepEqual(steps.M5.map((o) => [o.kind, o.id, o.from]), [['create', 'org.w', 'scs.org.w'], ['delete', 'scs.org.w', undefined]]);
  assert.deepEqual(report.allArchived, []);
});

test('M2/M5: when every override is archived nothing is promoted and the okey is reported', () => {
  const avatars = [
    { id: 'scs.person.v', tenants: ['scs'], storagePath: path('scs', 'person', 'v', '1700.jpg'), isArchived: true },
    { id: 'bka.org.w', tenants: ['bka'], storagePath: path('bka', 'org', 'w', '1900.png'), isArchived: true },
  ];
  const persons = new Map([['v', ['scs']]]);
  const { steps, report } = planAvatarMigration({ avatars, persons });
  assert.deepEqual(steps.M2, []);
  assert.deepEqual(steps.M5, []);
  assert.deepEqual(report.allArchived, ['person.v', 'org.w']);
  // idempotent: the archived overrides stay, a second plan promotes nothing either
  const again = planAvatarMigration({ avatars: applyAvatarPlan(avatars, steps), persons });
  for (const k of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6']) assert.deepEqual(again.steps[k], [], k);
});
