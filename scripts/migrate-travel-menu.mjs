/**
 * ONE-OFF MIGRATION — «Reisen» (owner ruling 2026-12-18).
 *
 * The catalogue nests Tagebuch (`diary`), Reisetagebuch (`journal`), Strecke aufzeichnen (`trip-tracker`) and
 * Flight Tracker (`flighttracker`) under the new shared parent `travel-menu` (`travelMenuParent`,
 * feature-blocks.ts). Each row keeps its own block, so each stays separately switchable. A picker save would
 * create the parent but never remove the rows from where they live today (the root, or `sport-menu` for the
 * tracker), nor reorder. AFTER the release (the label `@item.travel-menu` must be live — `assertMenuLabelsLive`):
 *   1. `menuItems/travel-menu`: created / extended — tenants = every tenant whose own menus list at least
 *      MIN_ROWS (2) of the rows, children in TRAVEL_ORDER. A tenant with one row keeps it where it is.
 *      A row in GOES_WITH stays next to its companion when the tenant's menus list it («Strecke aufzeichnen»
 *      goes with the Logbuch) and does not count.
 *   2. every other live `sub`/`main` doc of those tenants loses the moved rows.
 *   3. `main_<tenant>` gets `travel-menu` where the first moved root row was, else before `tools-menu`, else
 *      before `version`, else at the end.
 *
 * Then a functions deploy (FEATURE_BLOCKS is baked into applyFeatureSelection). Idempotent: a re-run plans nothing.
 *
 * Usage:
 *   node scripts/migrate-travel-menu.mjs           # dry run
 *   node scripts/migrate-travel-menu.mjs --apply
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rootRequire = createRequire(join(ROOT, 'package.json'));

export const PARENT = 'travel-menu';
export const LABEL = '@item.travel-menu';
/** Same list as TRAVEL_MENU_ORDER in libs/tenant/util/src/lib/feature-blocks.ts. */
export const TRAVEL_ORDER = ['diary', 'journal', 'trip-tracker', 'flighttracker'];
/**
 * Hand-made rows that duplicate a travel row: bkg's `tracker` («Strecken») opens `/tracker`, the same page as
 * `trip-tracker`. Stripped from the menus like the moved rows, but NOT added to the parent (the doc stays).
 */
export const DUPLICATES = ['tracker'];
/**
 * A tenant whose menus hold fewer travel rows than this is left as it is: a submenu with one entry makes no
 * sense (scs keeps «Strecke aufzeichnen» in its `sport-menu`, owner ruling 2026-12-18).
 */
export const MIN_ROWS = 2;
/** Same as `goesWith` in the catalogue: a row whose companion the tenant's menus list stays next to it. */
export const GOES_WITH = { 'trip-tracker': 'logbuch' };

/**
 * Pure plan over the live, non-archived menu docs: `[{ id, name, action, tenants, menuItems }]`.
 * Returns `{ parent, strip, roots }`:
 *  - parent: `{ create, tenants, menuItems }` for `menuItems/travel-menu` (null when nothing changes)
 *  - strip:  `[{ id, from, to }]` — sub/main docs that lose moved rows (roots included, already with the parent)
 *  - roots:  the root ids touched, for the log
 */
export function planTravelMenu(docs) {
  // A tenant has a row only when one of ITS menus lists it: a shared row doc's tenants[] is not enough
  // (flighttracker lists tenants whose menus never showed it).
  const listed = (tenant) => docs
    .filter((d) => (d.action === 'main' || d.action === 'sub') && (d.tenants ?? []).includes(tenant))
    .flatMap((d) => d.menuItems ?? []);
  const staysWithCompanion = (tenant, n) => !!GOES_WITH[n] && listed(tenant).includes(GOES_WITH[n]);
  const rowsOf = (tenant) => TRAVEL_ORDER.filter((n) => listed(tenant).includes(n) && !staysWithCompanion(tenant, n));
  const moved = (n) => TRAVEL_ORDER.includes(n) || DUPLICATES.includes(n);
  const roots = docs.filter((d) => d.action === 'main' && d.id === `main_${(d.tenants ?? [])[0]}`);
  const tenants = roots.map((r) => r.tenants[0]).filter((t) => rowsOf(t).length >= MIN_ROWS).sort();

  // 1. the parent
  const existing = docs.filter((d) => d.name === PARENT);
  if (existing.length > 1) throw new Error(`${existing.length} live docs named ${PARENT} — resolve by hand`);
  const present = TRAVEL_ORDER.filter((n) => docs.some((d) => d.name === n));
  let parent = null;
  if (existing.length === 0) {
    if (tenants.length) parent = { create: true, tenants, menuItems: present };
  } else {
    const cur = existing[0];
    const nextTenants = [...(cur.tenants ?? []), ...tenants.filter((t) => !(cur.tenants ?? []).includes(t))];
    const extra = (cur.menuItems ?? []).filter((n) => !TRAVEL_ORDER.includes(n));   // a hand-made row stays, after
    const nextItems = [...present, ...extra];
    if (JSON.stringify(nextTenants) !== JSON.stringify(cur.tenants ?? []) || JSON.stringify(nextItems) !== JSON.stringify(cur.menuItems ?? [])) {
      parent = { create: false, id: cur.id, tenants: nextTenants, menuItems: nextItems };
    }
  }

  // 2. + 3. strip moved rows; put the parent into each root that has rows
  const strip = [];
  for (const d of docs) {
    if (d.name === PARENT || (d.action !== 'sub' && d.action !== 'main')) continue;
    const from = d.menuItems ?? [];
    // only menus of migrating tenants change; a shared menu with a tenant that stays as it is stays too
    if (!(d.tenants ?? []).length || !(d.tenants ?? []).every((t) => tenants.includes(t))) {
      if (from.some((n) => moved(n)) && (d.tenants ?? []).some((t) => tenants.includes(t))) {
        throw new Error(`menuItems/${d.id} is shared by migrating and staying tenants ${JSON.stringify(d.tenants)} — resolve by hand`);
      }
      continue;
    }
    const isRoot = roots.includes(d);
    const wantsParent = isRoot && tenants.includes(d.tenants[0]) && !from.includes(PARENT);
    if (!from.some((n) => moved(n) && !(d.tenants ?? []).every((t) => staysWithCompanion(t, n))) && !wantsParent) continue;
    const keeps = (n) => (d.tenants ?? []).every((t) => staysWithCompanion(t, n));
    const to = from.filter((n) => !moved(n) || keeps(n));
    if (wantsParent) {
      const firstMoved = from.findIndex((n) => moved(n) && !keeps(n));
      const before = (key) => to.indexOf(key);
      let at = firstMoved >= 0 ? from.slice(0, firstMoved).filter((n) => !moved(n) || keeps(n)).length : -1;
      if (at < 0) at = before('tools-menu');
      if (at < 0) at = before('version');
      if (at < 0) at = to.length;
      to.splice(at, 0, PARENT);
    }
    strip.push({ id: d.id, from, to });
  }
  return { parent, strip, tenants };
}

async function main() {
  const apply = process.argv.includes('--apply');
  const { getApps, initializeApp } = rootRequire('firebase-admin/app');
  const { getFirestore } = rootRequire('firebase-admin/firestore');
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const say = (verb, msg) => console.log(`  ${(apply ? verb : 'would ' + verb).padEnd(14)} ${msg}`);
  console.log(`${apply ? 'APPLY' : 'DRY RUN'}\n`);

  const docs = (await db.collection('menuItems').get()).docs
    .filter((d) => d.get('isArchived') !== true)
    .map((d) => ({ id: d.id, name: d.get('name'), action: d.get('action'), tenants: d.get('tenants') ?? [], menuItems: d.get('menuItems') ?? [] }));
  const { parent, strip, tenants } = planTravelMenu(docs);
  const { assertMenuLabelsLive } = await import('./lib/menu-labels.mjs');
  await assertMenuLabelsLive([LABEL], tenants, { apply });

  if (parent?.create) {
    const data = {
      okey: PARENT, name: PARENT, url: '', action: 'sub', roleNeeded: 'registered',
      icon: 'airplane', label: LABEL, description: '', tags: '', data: [],
      tenants: parent.tenants, menuItems: parent.menuItems, isArchived: false,
      index: `n:${PARENT} a:sub k:${PARENT}`,
    };
    if (apply) await db.collection('menuItems').doc(PARENT).create(data);
    say('create', `menuItems/${PARENT} tenants ${JSON.stringify(parent.tenants)} [${parent.menuItems.join(', ')}]`);
  } else if (parent) {
    if (apply) await db.collection('menuItems').doc(parent.id).update({ tenants: parent.tenants, menuItems: parent.menuItems });
    say('update', `menuItems/${parent.id} tenants ${JSON.stringify(parent.tenants)} [${parent.menuItems.join(', ')}]`);
  } else console.log(`  ok             menuItems/${PARENT}`);

  for (const { id, from, to } of strip) {
    if (apply) {
      await db.runTransaction(async (tx) => {
        const ref = db.collection('menuItems').doc(id);
        const cur = (await tx.get(ref)).get('menuItems') ?? [];
        if (JSON.stringify(cur) !== JSON.stringify(from)) throw new Error(`menuItems/${id} changed since the plan — re-run`);
        tx.update(ref, { menuItems: to });
      });
    }
    say('update', `menuItems/${id}\n      from ${JSON.stringify(from)}\n      to   ${JSON.stringify(to)}`);
  }
  if (!strip.length) console.log('  nothing to strip');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((e) => { console.error(e.stack ?? String(e)); process.exit(1); });
}
