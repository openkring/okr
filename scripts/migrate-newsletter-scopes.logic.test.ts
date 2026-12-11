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
