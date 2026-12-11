/**
 * MIGRATION (spec 1.213) — the newsletter becomes its own feature with scopes. Every newsletter group (`kind: 'newsletter'`)
 * that has no `newsletterScope` yet becomes a PUBLIC newsletter of its tenant's org: `parentModelType: 'org'`,
 * `parentKey` = `tenants[0]`, `parentName` = that org's name, `newsletterScope: 'public'`. Each such tenant gets the
 * `newsletter` block through the feature picker's own path (`applySelection` -> `planEnableBlock`: `enabledFeatures`, the
 * menu row, the feature event), and — the block is `beta` — is added to `allowTenants` of `feature-rollout/newsletter`
 * (the doc is created with availability `beta` when missing). Without that the block stays off and the website sign-up
 * is refused. Every newsletter group also gets `adminKeys = adminKeys ∪ admins[].key` (legacy documents carry only
 * `admins[]`; the rules and the manager rule read `adminKeys`).
 *
 *   (default)   dry run, READ ONLY: one line per change.
 *   --write     applies: rollout doc first (applySelection reads it), then the block per tenant, the groups (scope and
 *               adminKeys) LAST.
 *
 * Idempotent: a second run finds nothing to do. NOT TO BE RUN with --write without the owner's go-ahead.
 * Prints keys, tenant ids, org and newsletter names only — never persons.
 *
 * Usage:
 *   pnpm exec esbuild scripts/migrate-newsletter-scopes.ts --bundle --platform=node --packages=external \
 *     --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/migrate-newsletter-scopes.cjs
 *   node dist/scripts/migrate-newsletter-scopes.cjs            # dry run
 *   node dist/scripts/migrate-newsletter-scopes.cjs --write
 *
 * Tests: scripts/migrate-newsletter-scopes.logic.test.ts
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { AppConfigCollection, FeatureRolloutCollection, GroupCollection, OrgCollection } from '@okr/shared-models';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';
import { FEATURE_BLOCKS } from '@okr/tenant-util';
import { applySelection } from '../apps/functions/src/tenant/apply-feature-selection';
import { NEWSLETTER_BLOCK } from '../apps/functions/src/newsletter/access';
import { describeChange, planNewsletterMigration, type GroupInput, type MigrationChange } from './migrate-newsletter-scopes.logic';

const PROJECT_ID = 'bkaiser-org';
const ACTOR = 'script:migrate-newsletter-scopes';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknown = args.filter(a => a !== '--write' && a !== '--dry-run');
  if (unknown.length > 0) throw new Error(`Unknown argument: ${unknown.join(' ')}`);
  const write = args.includes('--write');

  if (!getApps().length) initializeApp({ projectId: PROJECT_ID });
  const db = getFirestore();
  console.log(write ? 'WRITE MODE\n' : 'DRY RUN (no writes) — pass --write to apply.\n');

  const groups = (await db.collection(GroupCollection).where('kind', '==', 'newsletter').get())
    .docs.map(d => ({ okey: d.id, ...d.data() }) as GroupInput);
  const tenantIds = [...new Set(groups.flatMap(g => ([g.tenants?.[0]])))]
    .filter((t): t is string => !!t);
  const orgNames: Record<string, string> = {};
  const apps = [];
  for (const t of tenantIds) {
    const [org, app] = await Promise.all([db.collection(OrgCollection).doc(t).get(), db.collection(AppConfigCollection).doc(t).get()]);
    if (org.exists) orgNames[t] = String(org.get('name') ?? '');
    if (app.exists) apps.push({ id: t, enabledFeatures: app.get('enabledFeatures') as string[] | undefined });
  }
  const rolloutSnap = await db.collection(FeatureRolloutCollection).doc(NEWSLETTER_BLOCK).get();
  const rollout = rolloutSnap.exists ? { allowTenants: (rolloutSnap.get('allowTenants') as string[] | undefined) ?? [] } : undefined;

  const plan = planNewsletterMigration({ groups, orgNames, apps, rollout });
  if (plan.length === 0) console.log('Nothing to migrate.');
  for (const c of plan) console.log(describeChange(c));
  if (!write || plan.length === 0) return;

  const at = getTodayStr(DateFormat.StoreDateTime);
  // 1. rollout doc first: applySelection reads it, and a beta block is withheld from tenants not on the allow-list.
  const allow = plan.find((c): c is Extract<MigrationChange, { type: 'rollout-allow' }> => c.type === 'rollout-allow');
  if (allow) {
    const ref = db.collection(FeatureRolloutCollection).doc(NEWSLETTER_BLOCK);
    if (allow.createDoc) {
      await ref.set({ availability: 'beta', allowTenants: allow.tenantIds, denyTenants: [], reason: '', updatedAt: at, updatedBy: ACTOR });
    } else {
      await ref.update({ allowTenants: FieldValue.arrayUnion(...allow.tenantIds), updatedAt: at, updatedBy: ACTOR });
    }
    console.log(`written feature-rollout/${NEWSLETTER_BLOCK}`);
  }
  // 2. the block, per tenant, through the picker's path; one tenant failing must not stop the others
  let failed = 0;
  for (const c of plan) {
    if (c.type !== 'enable-block') continue;
    try {
      const { withheld } = await applySelection(db, FEATURE_BLOCKS, c.tenantId, ACTOR, { enable: [NEWSLETTER_BLOCK], disable: [] });
      if (withheld.length > 0) {
        failed++;
        console.error(`FAILED ${c.tenantId}: withheld by rollout: ${withheld.join(', ')}`);
      } else {
        console.log(`enabled ${NEWSLETTER_BLOCK} on ${c.tenantId}`);
      }
    } catch (err) {
      failed++;
      console.error(`FAILED ${c.tenantId}: ${err instanceof Error ? err.message : err}`);
    }
  }
  if (failed > 0) {
    process.exitCode = 1;
    console.error('Groups NOT stamped because a block failed; fix and re-run.');
    return;
  }
  // 3. the groups LAST, and only when every block is on: a re-run then still sees unscoped groups and any tenant
  // lacking the block (the tenant set is derived from all newsletter groups).
  for (const c of plan) {
    if (c.type === 'group') {
      await db.collection(GroupCollection).doc(c.groupKey).update({ ...c.patch });
      console.log(`written groups/${c.groupKey}`);
    } else if (c.type === 'admin-keys') {
      await db.collection(GroupCollection).doc(c.groupKey).update({ adminKeys: c.adminKeys });
      console.log(`written groups/${c.groupKey} adminKeys`);
    }
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
