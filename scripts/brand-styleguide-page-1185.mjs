/**
 * ONE-TIME DATA FIX (spec 1.185 §4.5, §8 steps 5–6) — the brand styleguide becomes an ordinary, public CMS page.
 *
 * 1. pages: `pages/brand-styleguide` (`tenants: ['system']`, public) with ONE published article — the sentence a tenant
 *           without its own styleguide sees. Per tenant with a data file `scripts/brand-styleguide-data/<tid>.json`
 *           (transcribed from its static `apps/<tid>-website/assets/brand-styleguide.html`): the fork
 *           `pages/brand-styleguide_<tid>` with four DRAFT articles «Logo», «Farben», «Schrift», «Regeln». A content
 *           admin reviews and publishes them. Docs that exist are never overwritten; only missing ones are created.
 * 2. menu:  ONLY once the tenant's fork lists a published section (ruling R14; until then SKIP «publish the styleguide
 *           first, then re-run» and the old link stays), the tenant's `brand-styleguide_<tid>` browse doc is archived
 *           AND the tenant joins the catalogued
 *           `brand-styleguide` row — one transaction per browse doc, so a tenant never ends up with neither row.
 *           The row is created by cms-menu-1185.mjs; while it is missing, the browse doc is kept (WARN).
 *
 * Every write is a compare-and-set: a created doc must not exist yet, an updated doc must still carry the values the plan
 * read, else the plan is reported CHANGED and the run stops — re-run the dry run. Re-running after an apply reports only
 * SKIP (and the WARN lines that need a decision by hand).
 *
 * Labels: the script creates no menu row. It adds tenants to the existing `brand-styleguide` row, so the row's label
 * must be live for them — checked with `assertMenuLabelsLive` (`--allow-unreleased-labels` overrides).
 *
 * RUN AFTER cms-menu-1185.mjs --apply — see RELEASE_FIRST.
 *
 * Usage:
 *   node scripts/brand-styleguide-page-1185.mjs                       # dry run (default)
 *   node scripts/brand-styleguide-page-1185.mjs --apply --released    # perform the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertMenuLabelsLive, menuLabelsOf } from './lib/menu-labels.mjs';
import { matchesExpect } from './cms-menu-1185.logic.mjs';
import {
  APPLY_ORDER, BASE_PAGE_ID, BASE_SECTION_ID, RELEASE_FIRST, ROW_ID, forkPageId, parseArgs, planAll, sectionCandidates, sectionIds,
} from './brand-styleguide-page-1185.logic.mjs';

let cli;
try {
  cli = parseArgs(process.argv.slice(2));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
const { apply } = cli;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'scripts/brand-styleguide-data');
const dataByTenant = new Map(readdirSync(DATA_DIR).filter((f) => f.endsWith('.json')).sort()
  .map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(path.join(DATA_DIR, f), 'utf8'))]));

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
console.log(apply ? `APPLY MODE — ${RELEASE_FIRST}\n` : `DRY RUN (no writes) — pass --apply --released to write.\n${RELEASE_FIRST}\n`);

// ── read ──
const [configSnap, menuSnap] = await Promise.all([
  db.collection('app-config').get(),
  db.collection('menuItems').where('name', '==', ROW_ID).get(),
]);
const tenants = configSnap.docs.map((d) => d.id).sort();
const menuDocs = menuSnap.docs.map((s) => ({ id: s.id, ...s.data() }));
const browseTenants = menuDocs.filter((d) => d.action === 'browse').flatMap((d) => d.tenants ?? []);
const candidates = [...new Set([...dataByTenant.keys(), ...browseTenants])].sort();
const pageIds = [BASE_PAGE_ID, ...candidates.map(forkPageId)];
const sectionKeys = [BASE_SECTION_ID, ...candidates.flatMap(sectionIds)];
const readAll = async (col, ids) => {
  if (!ids.length) return new Map();
  const snaps = await db.getAll(...ids.map((id) => db.collection(col).doc(id)));
  return new Map(snaps.filter((s) => s.exists).map((s) => [s.id, { id: s.id, ...s.data() }]));
};
const pages = await readAll('pages', pageIds);
// R14: the menu step needs the state of every section a live fork lists (as SectionService.read resolves it), read only
const listed = candidates.flatMap((t) => (pages.get(forkPageId(t))?.sections ?? []).flatMap((id) => sectionCandidates(id, t)));
const sections = await readAll('sections', [...new Set([...sectionKeys, ...listed])]);
const now = new Date();
const date = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;

// ── plan + print ──
const plan = planAll({ pages, sections, menuDocs, tenants, dataByTenant, date });
const counts = {};
for (const step of APPLY_ORDER) {
  console.log(`\n── ${step} ──`);
  for (const p of plan[step]) {
    console.log(`[${p.write.toUpperCase()}] ${step === 'menu' ? 'menuItems' : 'pages'}/${p.id} — ${p.reason}`);
    counts[p.write] = (counts[p.write] ?? 0) + 1;
    for (const n of p.notes ?? []) { console.log(`[WARN] ${p.id} — ${n}`); counts.warn = (counts.warn ?? 0) + 1; }
    for (const w of p.writes ?? []) {
      if (w.create && w.col === 'sections') {
        const blocks = w.create.properties.blocks.map((b) => (b.type === 'gallery' ? `gallery(${b.images.length} images)` : `${b.type}(${b.html.length} chars)`));
        console.log(`    + sections/${w.id}  «${w.create.title}» ${w.create.state}, tenants ${JSON.stringify(w.create.tenants)}, ${blocks.join(', ') || 'no blocks'}`);
      } else if (w.create) {
        console.log(`    + ${w.col}/${w.id}  tenants ${JSON.stringify(w.create.tenants)}, isPrivate ${w.create.isPrivate}, sections ${JSON.stringify(w.create.sections)}`);
      } else if (!w.set) {
        console.log(`    = ${w.col}/${w.id}  checked ${JSON.stringify(w.expect)}, not written`);
      } else {
        console.log(`    ~ ${w.col}/${w.id}  ${JSON.stringify(w.set)}`);
      }
    }
  }
}
console.log(`\n── summary ── ${Object.entries(counts).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(', ')}\n`);

// ── labels: the row's label renders for every tenant that joins it ──
const row = menuDocs.find((d) => d.id === ROW_ID);
const joining = [...new Set(plan.menu.flatMap((p) => (p.writes ?? []).filter((w) => w.id === ROW_ID && w.set).flatMap((w) => w.set.tenants.filter((t) => !(w.expect.tenants ?? []).includes(t)))))];
if (row && joining.length) await assertMenuLabelsLive(menuLabelsOf([row]), joining, { apply });

if (!apply) process.exit(0);

// ── apply: one transaction per plan, every write a compare-and-set ──
async function run(p) {
  return db.runTransaction(async (tx) => {
    const refs = p.writes.map((w) => db.collection(w.col).doc(w.id));
    const snaps = [];
    for (const r of refs) snaps.push(await tx.get(r));
    for (const [i, w] of p.writes.entries()) {
      const s = snaps[i];
      const ok = w.create ? !s.exists : s.exists && matchesExpect(s.data(), w.expect);
      if (!ok) {
        console.log(`[CHANGED] ${w.col}/${w.id} — ${p.step}: live doc no longer matches the plan; nothing written, re-run the dry run`);
        return false;
      }
    }
    p.writes.forEach((w, i) => {
      if (w.create) tx.create(refs[i], w.create);
      else if (w.set) tx.update(refs[i], w.set); // an expect without set is checked above, never written
    });
    return true;
  });
}
for (const step of APPLY_ORDER) {
  for (const p of plan[step]) {
    if (!p.writes?.length) continue;
    if (!(await run(p))) {
      // The menu plans chain their expects on the row; never go on after a CHANGED.
      console.error('Stopped: re-run the dry run (the compare-and-set makes the re-run safe).');
      process.exit(2);
    }
    console.log(`wrote ${p.writes.filter((w) => w.create || w.set).map((w) => `${w.col}/${w.id}`).join(' + ')} (${p.step})`);
  }
}
console.log('\nDone. Re-run without --apply: every line must read SKIP (WARN lines stay for a decision by hand).');
console.log('Then a content admin of each tenant reviews and publishes the four «Brand Styleguide» sections.');
