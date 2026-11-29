/**
 * ONE-TIME DATA FIX (spec 1.185 §8) — the live `menuItems` to the new CMS tree.
 *
 * 1. rows:      the leaves of the new tree (`sitemap`, `brand-styleguide`, the Stammdaten / Dokumente / c-sitemap
 *               children, `test-sections`) cover EVERY tenant of every post-plan parent listing them (ruling R9:
 *               gate 1 never yields «Missing:», gate 2 hides a row whose block is off): created (id = name,
 *               catalogue fields) or extended (tenants only grow). A tenant already covered by a fork is left
 *               alone — the brand-styleguide browse forks are Task 7's (rulings R3, R10) and are only noted.
 * 2. parents:   the shared `cms-masterdata`, `docs-menu` and `c-sitemap` docs are created / extended with their full
 *               catalogue lists.
 * 3. cms-menu:  every `cms-menu` doc (shared + forks) becomes the full §4.1 list, in CMS_MENU_ORDER; a hand-made row
 *               is kept after it, never dropped.
 * 4. root:      `docs-menu` goes into `main_<tid>` right after `cms-menu` when document/pdf-template/esign runs.
 * 5. c-sections: `test-sections` is appended.
 * 6. merge-forks: a fork whose new list equals the shared doc's merges back (D1): its tenants join `cms-menu`, the
 *               fork is archived — one transaction, guarded by both lists. A fork that still differs (a hand-made
 *               row) stays a fork; the WARN lists the row.
 * 7. archive:   `cms-graph`, `cms-website-sitemap`, `c-graphpage` (every doc of that name), unless another live
 *               menu still lists the name (WARN).
 *
 * Effective blocks per tenant: `effectiveFeatures` from the catalogue, loaded with jiti exactly as
 * check-feature-catalogue.mjs does (app-config enabledFeatures closed over dependsOn, legacy fallback, core blocks,
 * feature-rollout).
 *
 * Every write is a compare-and-set: the doc must still carry the values the plan read, else the plan is reported
 * CHANGED and skipped — re-run the dry run. Re-running after an apply reports only SKIP (and the WARN lines that
 * need a decision by hand).
 *
 * RELEASE FIRST — see RELEASE_FIRST. --apply is refused without --released and while a new label is not in a live
 * menu bundle (`assertMenuLabelsLive`; --allow-unreleased-labels overrides).
 *
 * THEN run `node scripts/brand-styleguide-page-1185.mjs` (Task 7): it archives the brand-styleguide browse forks
 * and adds their tenants to the new `brand-styleguide` row (R10).
 *
 * Usage:
 *   node scripts/cms-menu-1185.mjs                       # dry run (default)
 *   node scripts/cms-menu-1185.mjs --apply --released    # perform the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createJiti } from 'jiti';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertMenuLabelsLive, menuLabelsOf } from './lib/menu-labels.mjs';
import {
  APPLY_ORDER, RELEASE_FIRST, applyInMemory, matchesExpect, parseArgs, planAll, tenantTable,
} from './cms-menu-1185.logic.mjs';

let cli;
try {
  cli = parseArgs(process.argv.slice(2));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
const { apply } = cli;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url, { interopDefault: true });
const { FEATURE_BLOCKS } = await jiti.import(path.join(ROOT, 'libs/tenant/util/src/lib/feature-blocks.ts'));
const { effectiveFeatures } = await jiti.import(path.join(ROOT, 'libs/tenant/util/src/lib/feature-rollout.util.ts'));

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
const col = db.collection('menuItems');
console.log(apply ? `APPLY MODE — ${RELEASE_FIRST}\n` : `DRY RUN (no writes) — pass --apply --released to write.\n${RELEASE_FIRST}\n`);

// ── read ──
const [configSnap, rolloutSnap, menuSnap] = await Promise.all([
  db.collection('app-config').get(),
  db.collection('feature-rollout').get(),
  col.get(), // unscoped, like applyFeatureSelection: shared docs are found through tenants[]
]);
const rollouts = rolloutSnap.docs.map((d) => ({ okey: d.id, ...d.data() }));
const tenants = configSnap.docs.map((d) => d.id).sort();
const effByTenant = new Map(configSnap.docs.map((d) => [d.id, effectiveFeatures({
  catalogue: FEATURE_BLOCKS, rollouts, enabled: d.data().enabledFeatures, tenantId: d.id,
})]));
const docs = menuSnap.docs.map((s) => ({ id: s.id, ...s.data() }));
const specs = {};
const visit = (list) => list.forEach((s) => { specs[s.name] ??= s; if (s.children) visit(s.children); });
FEATURE_BLOCKS.forEach((b) => visit(b.menu));

// ── plan + print ──
const plan = planAll({ docs, tenants, effByTenant, specs });
const line = (p) => console.log(`[${p.write.toUpperCase()}] menuItems/${p.id} — ${p.step}: ${p.reason}`);
const counts = {};
const count = (w) => { counts[w] = (counts[w] ?? 0) + 1; };
for (const step of APPLY_ORDER) {
  console.log(`\n── ${step} ──`);
  for (const p of plan[step]) {
    line(p);
    count(p.write);
    for (const n of p.notes ?? []) { console.log(`[WARN] menuItems/${p.id} — ${p.step}: ${n}`); count('warn'); }
    if (p.write === 'create') console.log(JSON.stringify(p.doc, null, 2).replace(/^/gm, '    '));
  }
  if (step === 'merge-forks') for (const l of plan.mergeLines) { line(l); count(l.write === 'archive' ? 'archive (merge)' : l.write); }
}
console.log(`\n── summary ── ${Object.entries(counts).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(', ')}`);
console.log('\nPer tenant (cms-menu before → after):\n');
console.log(tenantTable(tenants, docs, applyInMemory(docs, plan)).join('\n'));
console.log('\nNEXT: run brand-styleguide-page-1185.mjs after this script (it archives the brand-styleguide browse docs and adds their tenants to the new row).\n');

// ── labels: every label a created doc or a newly covered tenant will render ──
const labelSources = Object.values(plan).flat().filter((p) => p && (p.write === 'create' || p.write === 'extend' || p.write === 'update'))
  .flatMap((p) => (p.write === 'create' ? [p.doc] : specs[p.name ?? p.id] ? [specs[p.name ?? p.id]] : []));
await assertMenuLabelsLive(menuLabelsOf(labelSources), tenants, { apply });

if (!apply) process.exit(0);

// ── apply: one transaction per plan, every write a compare-and-set ──
async function run(p) {
  return db.runTransaction(async (tx) => {
    const refs = p.writes.map((w) => col.doc(w.id));
    const snaps = [];
    for (const r of refs) snaps.push(await tx.get(r));
    for (const [i, w] of p.writes.entries()) {
      const s = snaps[i];
      const ok = w.create ? !s.exists : s.exists && matchesExpect(s.data(), w.expect);
      if (!ok) {
        console.log(`[CHANGED] menuItems/${w.id} — ${p.step}: live doc no longer matches the plan; nothing written, re-run the dry run`);
        return false;
      }
    }
    p.writes.forEach((w, i) => (w.create ? tx.create(refs[i], w.create) : tx.update(refs[i], w.set)));
    return true;
  });
}
for (const step of APPLY_ORDER) {
  for (const p of plan[step]) {
    if (!p.writes?.length) continue;
    if (!(await run(p))) {
      // Later steps rely on earlier ones (the archive step's referrer guard was computed in memory): never go on.
      console.error('Stopped: re-run the dry run (the compare-and-set makes the re-run safe).');
      process.exit(2);
    }
    console.log(`wrote ${p.writes.map((w) => `menuItems/${w.id}`).join(' + ')} (${p.step})`);
  }
}
console.log('\nDone. Re-run without --apply: every line must read SKIP (WARN lines stay for a decision by hand).');
