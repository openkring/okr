/**
 * ONE-OFF MIGRATION — «Kommunikation» (owner ruling 2026-12-12).
 *
 * The catalogue moved Versandinformationen (`mailing-all`, now its own block `mailing`, split out of `subject`)
 * and `newsletter` into the bundle `communication`, and nests their rows together with UHU, Marktplatz and
 * Nachrichten under the new shared parent `comm-menu` (`commMenuParent`, feature-blocks.ts). A picker save
 * would create the parent but never remove the rows from where they live today, nor reorder. Two steps:
 *
 *   --step features   BEFORE the release: every tenant whose stored `enabledFeatures` holds `subject` gets
 *                     `mailing` (arrayUnion), so nobody loses the Versand overview and its route with the split.
 *                     Safe early: the old client and functions ignore an unknown block id.
 *   --step menus      AFTER the release (the label `@item.comm-menu` must be live — `assertMenuLabelsLive`):
 *                     1. `menuItems/comm-menu`: created / extended — tenants = every tenant that has at least
 *                        one of the rows, children in COMM_ORDER.
 *                     2. every other live `sub`/`main` doc (tools-menu, subjects-menu and their forks, the roots)
 *                        loses the moved rows.
 *                     3. `main_<tenant>` gets `comm-menu` where the first moved root row was, else before
 *                        `tools-menu`, else before `version`, else at the end.
 *
 * Then a functions deploy (FEATURE_BLOCKS is baked into applyFeatureSelection). Idempotent: a re-run plans nothing.
 *
 * Usage:
 *   node scripts/migrate-comm-menu.mjs --step features            # dry run
 *   node scripts/migrate-comm-menu.mjs --step features --apply
 *   node scripts/migrate-comm-menu.mjs --step menus               # dry run
 *   node scripts/migrate-comm-menu.mjs --step menus --apply
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rootRequire = createRequire(join(ROOT, 'package.json'));

export const PARENT = 'comm-menu';
export const LABEL = '@item.comm-menu';
/** Same list as COMM_MENU_ORDER in libs/tenant/util/src/lib/feature-blocks.ts. */
export const COMM_ORDER = [
  'mailing-all', 'newsletter-all',
  'uhu', 'uhu-requests', 'uhu-library', 'uhu-moderation',
  'marketplace', 'marketplace-mine',
  'news-center',
];

/** Tenants that need `mailing`: stored features hold `subject` but not `mailing`. Legacy (no array) untouched. */
export function planMailingBlock(configs) {
  return configs
    .filter(({ enabledFeatures: f }) => Array.isArray(f) && f.includes('subject') && !f.includes('mailing'))
    .map(({ id }) => id)
    .sort();
}

/**
 * Pure plan over the live, non-archived menu docs: `[{ id, name, action, tenants, menuItems }]`.
 * Returns `{ parent, strip, roots }`:
 *  - parent: `{ create, tenants, menuItems }` for `menuItems/comm-menu` (null when nothing changes)
 *  - strip:  `[{ id, from, to }]` — sub/main docs that lose moved rows (roots included, already with the parent)
 *  - roots:  the root ids touched, for the log
 */
export function planCommMenu(docs) {
  const rowsOf = (tenant) => COMM_ORDER.filter((n) => docs.some((d) => d.name === n && (d.tenants ?? []).includes(tenant)));
  const roots = docs.filter((d) => d.action === 'main' && d.id === `main_${(d.tenants ?? [])[0]}`);
  const tenants = roots.map((r) => r.tenants[0]).filter((t) => rowsOf(t).length > 0).sort();

  // 1. the parent
  const existing = docs.filter((d) => d.name === PARENT);
  if (existing.length > 1) throw new Error(`${existing.length} live docs named ${PARENT} — resolve by hand`);
  const present = COMM_ORDER.filter((n) => docs.some((d) => d.name === n));
  let parent = null;
  if (existing.length === 0) {
    if (tenants.length) parent = { create: true, tenants, menuItems: present };
  } else {
    const cur = existing[0];
    const nextTenants = [...(cur.tenants ?? []), ...tenants.filter((t) => !(cur.tenants ?? []).includes(t))];
    const extra = (cur.menuItems ?? []).filter((n) => !COMM_ORDER.includes(n));   // a hand-made row stays, after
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
    const isRoot = roots.includes(d);
    const wantsParent = isRoot && tenants.includes(d.tenants[0]) && !from.includes(PARENT);
    if (!from.some((n) => COMM_ORDER.includes(n)) && !wantsParent) continue;
    const to = from.filter((n) => !COMM_ORDER.includes(n));
    if (wantsParent) {
      const firstMoved = from.findIndex((n) => COMM_ORDER.includes(n));
      const before = (key) => to.indexOf(key);
      let at = firstMoved >= 0 ? from.slice(0, firstMoved).filter((n) => !COMM_ORDER.includes(n)).length : -1;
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
  const step = process.argv[process.argv.indexOf('--step') + 1];
  if (!['features', 'menus'].includes(step)) throw new Error('usage: --step features|menus [--apply]');
  const { getApps, initializeApp } = rootRequire('firebase-admin/app');
  const { FieldValue, getFirestore } = rootRequire('firebase-admin/firestore');
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const say = (verb, msg) => console.log(`  ${(apply ? verb : 'would ' + verb).padEnd(14)} ${msg}`);
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — step ${step}\n`);

  if (step === 'features') {
    const configs = (await db.collection('app-config').get()).docs.map((d) => ({ id: d.id, enabledFeatures: d.get('enabledFeatures') }));
    const todo = planMailingBlock(configs);
    if (!todo.length) { console.log('  nothing to do'); return; }
    for (const id of todo) {
      if (apply) await db.collection('app-config').doc(id).update({ enabledFeatures: FieldValue.arrayUnion('mailing') });
      say('add', `app-config/${id}.enabledFeatures += 'mailing'`);
    }
    return;
  }

  const docs = (await db.collection('menuItems').get()).docs
    .filter((d) => d.get('isArchived') !== true)
    .map((d) => ({ id: d.id, name: d.get('name'), action: d.get('action'), tenants: d.get('tenants') ?? [], menuItems: d.get('menuItems') ?? [] }));
  const { parent, strip, tenants } = planCommMenu(docs);
  const { assertMenuLabelsLive } = await import('./lib/menu-labels.mjs');
  await assertMenuLabelsLive([LABEL], tenants, { apply });

  if (parent?.create) {
    const data = {
      okey: PARENT, name: PARENT, url: '', action: 'sub', roleNeeded: 'registered',
      icon: 'chatbubbles', label: LABEL, description: '', tags: '', data: [],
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
