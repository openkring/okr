import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { GROUPS_FOLDER_NAME, groupsFolderKey, groupTenants, parseArgs, planAll, planGroupFolder, planGroupsFolder } from './migrate-group-folders-1189.logic.mjs';

const G = (id, name, tenant, extra = {}) => ({ id, name, tenants: [tenant], isArchived: false, ...extra });
const F = (id, name, tenants, parents = [], extra = {}) => ({ id, name, tenants, parents, title: '', description: '', isArchived: false, ...extra });

test('the key and name equal the app util', () => {
  const util = readFileSync(new URL('../libs/content/folder/util/src/lib/folder.util.ts', import.meta.url), 'utf8');
  assert.match(util, /return `\$\{tenantId\}-groups`;/);
  assert.match(util, new RegExp(`GROUPS_FOLDER_NAME = '${GROUPS_FOLDER_NAME}'`));
  assert.equal(groupsFolderKey('scs'), 'scs-groups');
});

test('groupsFolder: create, skip, warn', () => {
  const c = planGroupsFolder('scs', undefined);
  assert.equal(c.action, 'create');
  assert.equal(c.id, 'scs-groups');
  assert.deepEqual(c.doc.tenants, ['scs']);
  assert.deepEqual(c.doc.parents, []);
  assert.equal(c.doc.membersMayUpload, false);
  assert.equal(c.doc.ownerKey, '');
  assert.equal(c.doc.index, 'n:Gruppen');
  assert.equal(planGroupsFolder('scs', F('scs-groups', 'Gruppen', ['scs'])).action, 'skip');
  assert.equal(planGroupsFolder('scs', F('scs-groups', 'Gruppen', ['scs'], [], { isArchived: true })).action, 'warn');
  assert.equal(planGroupsFolder('scs', F('scs-groups', 'Gruppen', ['p13'])).action, 'warn');
});

test('groupsFolder: a squatted «Gruppen» folder (owned, or open for uploads) is never adopted', () => {
  const owned = planGroupsFolder('scs', F('scs-groups', 'Gruppen', ['scs'], [], { ownerKey: 'p1' }));
  assert.equal(owned.action, 'warn');
  assert.match(owned.reason, /owned by p1/);
  assert.equal(planGroupsFolder('scs', F('scs-groups', 'Gruppen', ['scs'], [], { membersMayUpload: true })).action, 'warn');
  assert.equal(planGroupsFolder('scs', F('scs-groups', 'Gruppen', ['scs'], [], { ownerKey: '' })).action, 'skip');
});

test('the folders create rule reserves *-groups for content managers', () => {
  const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /!id\.matches\('\.\*-groups\$'\) \|\| isContentManager\(\)/);
});

test('groupFolder: moves below «Gruppen» and takes the group name', () => {
  const p = planGroupFolder(F('vorstand', 'vorstand', ['scs']), G('vorstand', 'Vorstand', 'scs'));
  assert.equal(p.action, 'update');
  assert.deepEqual(p.set, { parents: ['scs-groups'], name: 'Vorstand', index: 'n:Vorstand' });
  const moveOnly = planGroupFolder(F('masters', 'Masters', ['scs']), G('masters', 'Masters', 'scs'));
  assert.deepEqual(moveOnly.set, { parents: ['scs-groups'] });
  const keepOther = planGroupFolder(F('x', 'X', ['scs'], ['old']), G('x', 'X', 'scs'));
  assert.deepEqual(keepOther.set.parents, ['scs-groups', 'old']);
});

test('groupFolder: title follows only where it repeated the name; trims the group name', () => {
  const same = planGroupFolder(F('horr', 'HoRR', ['scs'], [], { title: 'HoRR' }), G('horr', 'Head of the River Race (HoRR)', 'scs'));
  assert.equal(same.set.title, 'Head of the River Race (HoRR)');
  const own = planGroupFolder(F('horr', 'HoRR', ['scs'], [], { title: 'Regatta' }), G('horr', 'Head of the River Race', 'scs'));
  assert.equal(own.set.title, undefined);
  const trimmed = planGroupFolder(F('k', 'Kandidat:innen & Instrukt. ', ['scs']), G('k', 'Kandidat:innen & Instrukt. ', 'scs'));
  assert.equal(trimmed.set.name, 'Kandidat:innen & Instrukt.');
});

test('groupFolder: idempotent, archived skipped, foreign tenant warned', () => {
  const done = F('vorstand', 'Vorstand', ['scs'], ['scs-groups']);
  assert.equal(planGroupFolder(done, G('vorstand', 'Vorstand', 'scs')).action, 'skip');
  assert.equal(planGroupFolder({ ...done, isArchived: true }, G('vorstand', 'X', 'scs')).action, 'skip');
  assert.equal(planGroupFolder(F('v', 'V', ['p13']), G('v', 'V', 'scs')).action, 'warn');
});

test('planAll: per tenant with groups, folders of groups only, the rest listed', () => {
  const groups = [G('vorstand', 'Vorstand', 'scs'), G('masters', 'Masters', 'scs'), G('la_v', 'Vorstand', 'la21staefa'), G('old', 'Old', 'scs', { isArchived: true })];
  const folders = [F('vorstand', 'vorstand', ['scs']), F('la_v', 'Vorstand', ['la21staefa']), F('ezs', 'EZS', ['scs']), F('old', 'Old', ['scs'])];
  const plan = planAll({ groups, folders });
  assert.deepEqual(plan.groupsFolders.map((p) => [p.id, p.action]), [['la21staefa-groups', 'create'], ['scs-groups', 'create']]);
  assert.deepEqual(plan.groupFolders.map((p) => [p.id, p.action]), [['vorstand', 'update'], ['la_v', 'update']]);
  assert.deepEqual(plan.withoutFolder, ['masters']);
  assert.deepEqual(planAll({ groups, folders, tenant: 'scs' }).groupsFolders.map((p) => p.id), ['scs-groups']);
  assert.deepEqual(groupTenants(groups), ['la21staefa', 'scs']);
});

test('args', () => {
  assert.deepEqual(parseArgs([]), { apply: false, tenant: '' });
  assert.deepEqual(parseArgs(['--apply', '--tenant', 'scs']), { apply: true, tenant: 'scs' });
  assert.ok(parseArgs(['--tenant', 'S C S']).error);
  assert.ok(parseArgs(['--apply', '--dry-run']).error);
  assert.ok(parseArgs(['--x']).error);
});
