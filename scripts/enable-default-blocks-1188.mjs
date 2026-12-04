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

import { parseArgs, planTenant, summarize } from './enable-default-blocks-1188.logic.mjs';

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
const results = [];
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
  // one tenant failing must not stop the others; every failure is listed at the end and sets the exit code
  for (const p of plans) {
    if (p.action !== 'enable') { results.push({ id: p.id, status: 'skipped' }); continue; }
    try {
      const { withheld } = await applySelection(db, FEATURE_BLOCKS, p.id, 'script:enable-default-blocks-1188', { enable: p.enable, disable: [] });
      console.log(`enabled ${p.enable.join(', ')} on ${p.id}${withheld.length ? ` (withheld by rollout: ${withheld.join(', ')})` : ''}`);
      results.push({ id: p.id, status: 'done' });
    } catch (err) {
      console.error(`FAILED ${p.id}: ${err instanceof Error ? err.message : err}`);
      results.push({ id: p.id, status: 'failed' });
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
const summary = summarize(results);
console.log(`\nSummary: ${summary.done.length} done, ${summary.failed.length} failed, ${summary.skipped.length} skipped.`);
if (summary.failed.length) console.error(`Failed tenants (fix and re-run; done ones are skipped): ${summary.failed.join(', ')}`);
console.log('Re-run without --apply to check: tenants withheld by a rollout stay listed as ENABLE until the rollout includes them.');
process.exitCode = summary.exitCode;
