/**
 * ONE-OFF MIGRATION — «Wetter» under «Reisen» (owner ruling 2026-12-21).
 *
 * The catalogue now gives the `weather` block its own row `weather` (`/private/weather/c-contentpage`,
 * label `@item.weather`) inside the shared parent `travel-menu` (`travelMenuParent`, feature-blocks.ts), so the
 * row comes and goes with the block. A picker save neither moves a hand-made row nor renames one. AFTER the
 * release (the label `@item.weather` must be live — `assertMenuLabelsLive`):
 *   1. A live doc named `weather` that is NOT a `navigate` row (scs: an admin divider «Wetter» in `sport-menu`)
 *      is renamed to `weather-divider`, and every menu of its tenants that lists it follows. Otherwise the
 *      catalogue key would claim it (drift report, `travel-menu` extension on the next picker save).
 *   2. A hand-made `navigate` row `weather` (bka: a root row to the CMS page `zwi4ukmrg50n7phthpr3`) takes the
 *      catalogue values. Its page is copied to `pages/weather_<tenant>` — the id `PageService.read` prefers over
 *      the shared shell `pages/weather` — unless that copy exists already. The old page stays (not archived).
 *   3. Its tenants' other `main`/`sub` docs lose `weather`; `menuItems/travel-menu` gets it (appended) and the
 *      tenant. A tenant without `travel-menu` in its root gets it where `weather` was.
 *   4. The weather page (same day) moved the row to `/weather/c-weather`: the row takes the tenants of
 *      `travel-menu` that have the `weather` block on (else they would read «Missing: weather»), and the page's
 *      «…» menu `c-weather` (+ `weather-locations`, `weather-sections`) is created for every weather tenant, or
 *      extended by the missing ones. Weather tenants whose root lacks `travel-menu` get it on their next picker save.
 *   5. A tenant that edited «Reisen» has its own fork of it (bkg: `travel-menu_bkg`): every live doc named
 *      `travel-menu` that serves a weather tenant gets the row, not only the shared one.
 *
 * Then a functions deploy (FEATURE_BLOCKS is baked into applyFeatureSelection). Idempotent: a re-run plans nothing.
 *
 * Usage:
 *   node scripts/migrate-weather-menu.mjs           # dry run
 *   node scripts/migrate-weather-menu.mjs --apply
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rootRequire = createRequire(join(ROOT, 'package.json'));

export const KEY = 'weather';
export const PARENT = 'travel-menu';
export const DIVIDER_NAME = 'weather-divider';
export const LABEL = '@item.weather';
/** Same values as the catalogue row in the `weather` block (feature-blocks.ts). */
export const ROW = { url: '/weather/c-weather', action: 'navigate', roleNeeded: 'registered', icon: 'sunny', label: LABEL };
/** The weather page's «…» menu and its rows (feature-blocks.ts, `c-weather`), created where no doc of that name lives. */
export const CONTEXT_DOCS = [
  { name: 'c-weather', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', menuItems: ['weather-locations', 'weather-sections'] },
  { name: 'weather-locations', url: 'editLocations', action: 'call', roleNeeded: 'registered', icon: 'location', label: '@item.weather-locations', menuItems: [] },
  { name: 'weather-sections', url: '/private/weather/c-contentpage', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'edit', label: '@item.weather-sections', menuItems: [] },
];
export const LABELS = [LABEL, '@item.weather-locations', '@item.weather-sections'];

/** `/private/<pageId>/...` or `/public/<pageId>/...` → pageId, else undefined. */
export function pageIdOf(url) {
  return /^\/(?:private|public)\/([^/?#]+)/.exec(url ?? '')?.[1];
}

const isMenu = (d) => d.action === 'main' || d.action === 'sub';
const shares = (d, tenants) => (d.tenants ?? []).some((t) => tenants.includes(t));
const replaceName = (list, from, to) => list.map((n) => (n === from ? to : n));

/**
 * Pure plan over the live, non-archived menu docs `[{ id, name, action, url, label, icon, roleNeeded, tenants,
 * menuItems }]` and the ids of the existing pages. Returns `{ renames, rows, pages, menus, parents, tenants, contexts }`:
 *  - renames: `[{ id }]` — non-navigate docs named `weather`, to be renamed to `weather-divider`
 *  - rows:    `[{ id, patch }]` — hand-made navigate rows that take the catalogue values
 *  - pages:   `[{ from, to, tenant }]` — page copies to create
 *  - menus:   `[{ id, from, to }]` — main/sub docs whose `menuItems` change (parents excluded)
 *  - parents: `[{ id, tenants, menuItems }]` — the `travel-menu` docs (shared one and tenant forks) that change
 *  - tenants: the tenants whose row moves (for the label check)
 *  - contexts: `[{ id, create, tenants, fields? }]` — context-menu docs to create (`fields`) or to extend (`tenants`)
 * `weatherTenants`: the tenants with the `weather` block on (app-config `enabledFeatures`).
 */
export function planWeatherMenu(docs, pageIds, weatherTenants = []) {
  const named = docs.filter((d) => d.name === KEY);
  const others = named.filter((d) => d.action !== 'navigate');
  const navs = named.filter((d) => d.action === 'navigate');
  const changed = new Map();   // id → { from, to } for main/sub docs
  const itemsOf = (d) => changed.get(d.id)?.to ?? d.menuItems ?? [];
  const setItems = (d, to) => {
    if (JSON.stringify(to) === JSON.stringify(d.menuItems ?? [])) changed.delete(d.id);
    else changed.set(d.id, { from: d.menuItems ?? [], to });
  };

  // 1. a same-named divider (or anything else) steps aside
  const renames = others.map((d) => ({ id: d.id }));
  for (const o of others) {
    for (const m of docs.filter((d) => isMenu(d) && shares(d, o.tenants ?? []))) {
      if (itemsOf(m).includes(KEY)) setItems(m, replaceName(itemsOf(m), KEY, DIVIDER_NAME));
    }
  }

  // 2. the hand-made row takes the catalogue values, its page moves to the id the shell route reads
  const rows = [];
  const pages = [];
  const tenants = [...new Set(navs.flatMap((d) => d.tenants ?? []))].sort();
  for (const d of navs) {
    const patch = {};
    for (const [field, value] of Object.entries(ROW)) if (d[field] !== value) patch[field] = value;
    if (Object.keys(patch).length) rows.push({ id: d.id, patch: { ...patch, index: `n:${KEY} a:navigate k:${KEY}` } });
    const from = pageIdOf(d.url);
    if (from && from !== KEY) {
      for (const t of d.tenants ?? []) {
        const to = `${KEY}_${t}`;
        if (from !== to && !pageIds.includes(to) && pageIds.includes(from)) pages.push({ from, to, tenant: t });
      }
    }
  }

  // 3. off every other menu of those tenants, into «Reisen»
  const parentDocs = docs.filter((d) => d.name === PARENT);
  const sharedParent = parentDocs.find((d) => d.id === PARENT) ?? parentDocs[0];
  if (tenants.length && !sharedParent) throw new Error(`no live ${PARENT} doc — run migrate-travel-menu.mjs first`);
  for (const t of tenants) {
    const root = docs.find((d) => d.action === 'main' && d.id === `main_${t}`);
    for (const m of docs.filter((d) => isMenu(d) && d.name !== PARENT && (d.tenants ?? []).includes(t))) {
      const cur = itemsOf(m);
      if (!cur.includes(KEY)) continue;
      const needsParent = m === root && !cur.includes(PARENT);
      setItems(m, needsParent ? replaceName(cur, KEY, PARENT) : cur.filter((n) => n !== KEY));
    }
  }
  // a tenant is served by its own fork of «Reisen» when it has one, else it joins the shared doc
  const parents = [];
  const homeless = tenants.filter((t) => !parentDocs.some((d) => (d.tenants ?? []).includes(t)));
  const parentTenants = [...new Set([...parentDocs.flatMap((d) => d.tenants ?? []), ...homeless])];
  for (const d of tenants.length ? parentDocs : []) {
    const nextTenants = d === sharedParent ? [...(d.tenants ?? []), ...homeless] : d.tenants ?? [];
    if (!nextTenants.some((t) => tenants.includes(t) || weatherTenants.includes(t))) continue;
    const items = d.menuItems ?? [];
    const nextItems = items.includes(KEY) ? items : [...items, KEY];
    if (nextTenants.length !== (d.tenants ?? []).length || nextItems !== items) {
      parents.push({ id: d.id, tenants: nextTenants, menuItems: nextItems });
    }
  }

  // 4. the row reaches every weather tenant of «Reisen»; the page's context menu every weather tenant
  for (const d of navs) {
    const extra = weatherTenants.filter((t) => parentTenants.includes(t) && !(d.tenants ?? []).includes(t));
    if (!extra.length) continue;
    const row = rows.find((r) => r.id === d.id);
    const patch = { tenants: [...(d.tenants ?? []), ...extra] };
    if (row) Object.assign(row.patch, patch);
    else rows.push({ id: d.id, patch });
  }
  const contexts = [];
  for (const spec of weatherTenants.length ? CONTEXT_DOCS : []) {
    const live = docs.find((d) => d.name === spec.name);
    if (!live) {
      const { name, ...rest } = spec;
      contexts.push({ id: name, create: true, tenants: [...weatherTenants], fields: { okey: name, name, ...rest, description: '', tags: '', data: [], isArchived: false, index: `n:${name} a:${spec.action} k:${name}` } });
      continue;
    }
    const missing = weatherTenants.filter((t) => !(live.tenants ?? []).includes(t));
    if (missing.length) contexts.push({ id: live.id, create: false, tenants: [...(live.tenants ?? []), ...missing] });
  }

  const menus = [...changed.entries()].map(([id, c]) => ({ id, ...c }));
  return { renames, rows, pages, menus, parents, tenants, contexts };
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
    .map((d) => ({
      id: d.id, name: d.get('name'), action: d.get('action'), url: d.get('url'), label: d.get('label'),
      icon: d.get('icon'), roleNeeded: d.get('roleNeeded'), tenants: d.get('tenants') ?? [], menuItems: d.get('menuItems') ?? [],
    }));
  const navUrls = docs.filter((d) => d.name === KEY && d.action === 'navigate').map((d) => pageIdOf(d.url)).filter(Boolean);
  const candidates = [...new Set([...navUrls, ...docs.flatMap((d) => (d.name === KEY ? d.tenants : [])).map((t) => `${KEY}_${t}`)])];
  const pageIds = [];
  for (const id of candidates) if ((await db.collection('pages').doc(id).get()).exists) pageIds.push(id);

  const weatherTenants = (await db.collection('app-config').get()).docs
    .filter((d) => (d.get('enabledFeatures') ?? []).includes(KEY)).map((d) => d.id).sort();
  const { renames, rows, pages, menus, parents, tenants, contexts } = planWeatherMenu(docs, pageIds, weatherTenants);
  const { assertMenuLabelsLive } = await import('./lib/menu-labels.mjs');
  await assertMenuLabelsLive(LABELS, [...new Set([...tenants, ...weatherTenants])], { apply });

  for (const { id } of renames) {
    if (apply) await db.collection('menuItems').doc(id).update({ name: DIVIDER_NAME, index: `n:${DIVIDER_NAME} a:divider k:` });
    say('rename', `menuItems/${id} ${KEY} → ${DIVIDER_NAME}`);
  }
  for (const { from, to, tenant } of pages) {
    if (apply) {
      const src = (await db.collection('pages').doc(from).get()).data();
      await db.collection('pages').doc(to).create({ ...src, tenants: [tenant] });
    }
    say('copy', `pages/${from} → pages/${to} (tenants [${tenant}])`);
  }
  for (const { id, patch } of rows) {
    if (apply) await db.collection('menuItems').doc(id).update(patch);
    say('update', `menuItems/${id} ${JSON.stringify(patch)}`);
  }
  for (const parent of parents) {
    if (apply) await db.collection('menuItems').doc(parent.id).update({ tenants: parent.tenants, menuItems: parent.menuItems });
    say('update', `menuItems/${parent.id} tenants ${JSON.stringify(parent.tenants)} [${parent.menuItems.join(', ')}]`);
  }
  if (!parents.length) console.log(`  ok             ${PARENT}`);
  for (const { id, from, to } of menus) {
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
  for (const { id, create, tenants: ts, fields } of contexts) {
    if (apply) {
      const ref = db.collection('menuItems').doc(id);
      if (create) await ref.create({ ...fields, tenants: ts });
      else await ref.update({ tenants: ts });
    }
    say(create ? 'create' : 'update', `menuItems/${id} tenants ${JSON.stringify(ts)}`);
  }
  if (!renames.length && !rows.length && !pages.length && !menus.length && !parents.length && !contexts.length) console.log('  nothing to do');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((e) => { console.error(e.stack ?? String(e)); process.exit(1); });
}
