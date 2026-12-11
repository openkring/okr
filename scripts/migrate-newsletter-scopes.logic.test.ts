// pnpm exec esbuild scripts/migrate-newsletter-scopes.logic.test.ts --bundle --platform=node --packages=external \
//   --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/migrate-newsletter-scopes.logic.test.cjs
// node --test dist/scripts/migrate-newsletter-scopes.logic.test.cjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeChange, planNewsletterMigration, type MigrationInput } from './migrate-newsletter-scopes.logic';

const base = (over: Partial<MigrationInput> = {}): MigrationInput => ({
  groups: [
    { okey: 'g1', kind: 'newsletter', name: 'Rundbrief', tenants: ['la21staefa'] },
    { okey: 'g2', kind: 'group', tenants: ['la21staefa'] },
    { okey: 'g3', kind: 'newsletter', name: 'Done', tenants: ['scs'], newsletterScope: 'tenant' },
  ],
  orgNames: { la21staefa: 'LA21 Stäfa', scs: 'SCS' },
  apps: [{ id: 'la21staefa', enabledFeatures: ['subject'] }, { id: 'scs', enabledFeatures: ['newsletter'] }],
  rollout: undefined,
  ...over,
});

test('migrates only newsletter groups without a scope', () => {
  const groups = planNewsletterMigration(base()).filter(c => c.type === 'group');
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0], {
    type: 'group', groupKey: 'g1', groupName: 'Rundbrief', tenantId: 'la21staefa',
    patch: { parentModelType: 'org', parentKey: 'la21staefa', parentName: 'LA21 Stäfa', newsletterScope: 'public' },
  });
});

test('enables the block once per tenant and creates the rollout doc', () => {
  const plan = planNewsletterMigration(base());
  assert.deepEqual(plan.filter(c => c.type === 'enable-block'), [{ type: 'enable-block', tenantId: 'la21staefa' }]);
  assert.deepEqual(plan.filter(c => c.type === 'rollout-allow'), [{ type: 'rollout-allow', tenantIds: ['la21staefa', 'scs'], createDoc: true }]);
});

test('is idempotent: nothing left to do once migrated', () => {
  const migrated = base({
    groups: [{ okey: 'g1', kind: 'newsletter', tenants: ['la21staefa'], newsletterScope: 'public' }],
    apps: [{ id: 'la21staefa', enabledFeatures: ['newsletter'] }],
    rollout: { allowTenants: ['la21staefa'] },
  });
  assert.deepEqual(planNewsletterMigration(migrated), []);
});

test('block already stored and tenant already allowed: only the group changes', () => {
  const plan = planNewsletterMigration(base({
    apps: [{ id: 'la21staefa', enabledFeatures: ['newsletter'] }, { id: 'scs', enabledFeatures: ['newsletter'] }],
    rollout: { allowTenants: ['la21staefa', 'scs'] },
  }));
  assert.deepEqual(plan.map(c => c.type), ['group']);
});

test('legacy app-config without enabledFeatures needs no enable, but still the allow-list', () => {
  const plan = planNewsletterMigration(base({ apps: [{ id: 'la21staefa' }, { id: 'scs' }], rollout: { allowTenants: [] } }));
  assert.deepEqual(plan.map(c => c.type), ['group', 'rollout-allow']);
});

test('warns and skips a group without tenant or org', () => {
  const plan = planNewsletterMigration(base({
    groups: [{ okey: 'a', kind: 'newsletter' }, { okey: 'b', kind: 'newsletter', tenants: ['zzz'] }],
  }));
  assert.deepEqual(plan.filter(c => c.type === 'group'), []);
  assert.equal(plan.filter(c => c.type === 'warn').length, 3);
});

test('describeChange prints one line per change', () => {
  for (const c of planNewsletterMigration(base())) assert.ok(!describeChange(c).includes('\n'));
});

test('recovers a half-applied run: groups already scoped, block missing and tenant not allowed', () => {
  const plan = planNewsletterMigration(base({
    groups: [{ okey: 'g1', kind: 'newsletter', tenants: ['la21staefa'], newsletterScope: 'public' }],
    rollout: { allowTenants: [] },
  }));
  assert.deepEqual(plan, [
    { type: 'enable-block', tenantId: 'la21staefa' },
    { type: 'rollout-allow', tenantIds: ['la21staefa'], createDoc: false },
  ]);
});

const scoped = (over: Record<string, unknown>) => base({
  groups: [{ okey: 'g1', kind: 'newsletter', tenants: ['la21staefa'], newsletterScope: 'public', ...over }],
  apps: [{ id: 'la21staefa', enabledFeatures: ['newsletter'] }],
  rollout: { allowTenants: ['la21staefa'] },
});

test('backfills adminKeys from admins[] (legacy newsletter, empty keys dropped, sorted)', () => {
  const plan = planNewsletterMigration(scoped({ admins: [{ key: 'p2' }, { key: '' }, { key: 'p1' }, {}] }));
  assert.deepEqual(plan, [{ type: 'admin-keys', groupKey: 'g1', adminKeys: ['p1', 'p2'] }]);
  assert.ok(describeChange(plan[0]).includes('adminKeys'));
  assert.ok(!describeChange(plan[0]).includes('\n'));
});

test('adminKeys keeps a stored key and adds the missing ones from admins[]', () => {
  const plan = planNewsletterMigration(scoped({ admins: [{ key: 'p1' }], adminKeys: ['p3'] }));
  assert.deepEqual(plan, [{ type: 'admin-keys', groupKey: 'g1', adminKeys: ['p1', 'p3'] }]);
});

test('matching adminKeys: nothing to do, and a second run is idempotent', () => {
  assert.deepEqual(planNewsletterMigration(scoped({ admins: [{ key: 'p1' }, { key: 'p2' }], adminKeys: ['p2', 'p1'] })), []);
  const [first] = planNewsletterMigration(scoped({ admins: [{ key: 'p1' }] }));
  assert.equal(first.type, 'admin-keys');
  const adminKeys = first.type === 'admin-keys' ? first.adminKeys : [];
  assert.deepEqual(planNewsletterMigration(scoped({ admins: [{ key: 'p1' }], adminKeys })), []);
});

test('an unscoped legacy newsletter gets both the group patch and the adminKeys backfill', () => {
  const plan = planNewsletterMigration(base({
    groups: [{ okey: 'g1', kind: 'newsletter', name: 'Rundbrief', tenants: ['la21staefa'], admins: [{ key: 'p1' }] }],
  }));
  assert.deepEqual(plan.filter(c => c.type === 'admin-keys'), [{ type: 'admin-keys', groupKey: 'g1', adminKeys: ['p1'] }]);
  assert.equal(plan.filter(c => c.type === 'group').length, 1);
});

test('warns about adminKeys without admins[], and leaves them', () => {
  const plan = planNewsletterMigration(scoped({ adminKeys: ['p1'] }));
  assert.deepEqual(plan.map(c => c.type), ['warn']);
});
