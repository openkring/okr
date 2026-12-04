/**
 * ONE-TIME BACKFILL (spec 1.188, UHU on by default): switch on every `defaultOn` block (UHU) and its
 * dependencies (`chat`) for EXISTING tenants. New tenants get them on their first feature save
 * (`coreBootstrapBlocks`); this brings the established ones level.
 *
 * Which blocks: `defaultOnBlockIds` (the picker's own pure util). Which tenants: every `app-config` whose
 * stored `enabledFeatures` is an array; a tenant WITHOUT the field already has every feature on and is skipped.
 *
 * HOW THE WRITES HAPPEN (controller ruling R3 — the real picker path, not a replica): `--apply` bundles
 * `applySelection` from `apps/functions/src/tenant/apply-feature-selection.ts` with esbuild (tsconfig paths
 * resolved) and calls it per tenant with `{ enable: [<default-on block>] }`. That is exactly the code the picker's
 * `enableBlock` verb runs: it adds the block plus its dependency closure to `enabledFeatures`, honours rollout,
 * seeds the catalogue menu rows and the root menu, writes the feature events and the block's seed docs. The
 * `app-config` write also wakes the `ensureUhuAdminHelpersOnConfig` trigger in Cloud Functions, so no direct
 * call is needed here. The bundle goes to a temp dir under node_modules/.cache and is deleted afterwards.
 *
 * A tenant admin may switch UHU off again. Re-running this script would switch it back on for that tenant, so
 * run it once, at the go-live of 1.188.
 *
 * Usage:
 *   node scripts/enable-default-blocks-1188.mjs                  # dry run, all tenants (default)
 *   node scripts/enable-default-blocks-1188.mjs --tenant=scs     # dry run, one tenant
 *   node scripts/enable-default-blocks-1188.mjs --apply          # perform the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createJiti } from 'jiti';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseArgs, planTenant } from './enable-default-blocks-1188.logic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = parseArgs(process.argv.slice(2));
if (cli.error) {
  console.error(cli.error);
  process.exit(1);
}
const { apply, tenant } = cli;

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { FEATURE_BLOCKS } = await jiti.import(path.join(ROOT, 'libs/tenant/util/src/lib/feature-blocks.ts'));

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

const snaps = tenant
  ? [await db.collection('app-config').doc(tenant).get()].filter((s) => s.exists)
  : (await db.collection('app-config').get()).docs;
const plans = snaps.map((s) => planTenant(FEATURE_BLOCKS, { id: s.id, ...s.data() }));
for (const p of plans) console.log(`[${p.action.toUpperCase()}] app-config/${p.id} — ${p.reason}`);
if (snaps.length === 0) console.log('WARN no app-config found');
if (!apply) process.exit(0);

const { build } = await import('esbuild');
// Inside the repo (git-ignored node_modules), so the bundle's external imports resolve to the root node_modules.
const cache = path.join(ROOT, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const dir = mkdtempSync(path.join(cache, 'enable-default-blocks-'));
try {
  const outfile = path.join(dir, 'apply-selection.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'apps/functions/src/tenant/apply-feature-selection.ts')],
    bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error',
    tsconfig: path.join(ROOT, 'apps/functions/tsconfig.json'),
    external: ['firebase-admin', 'firebase-admin/*', 'firebase-functions', 'firebase-functions/*'],
  });
  const { applySelection } = await import(pathToFileURL(outfile).href);
  for (const p of plans.filter((x) => x.action === 'enable')) {
    const { withheld } = await applySelection(db, FEATURE_BLOCKS, p.id, 'script:enable-default-blocks-1188', { enable: p.enable, disable: [] });
    console.log(`enabled ${p.enable.join(', ')} on ${p.id}${withheld.length ? ` (withheld by rollout: ${withheld.join(', ')})` : ''}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log('\nDone. Re-run without --apply: every line must read SKIP.');
