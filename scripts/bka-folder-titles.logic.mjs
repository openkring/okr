/**
 * Pure planner of scripts/bka-folder-titles.mjs (spec bka-website-cms 1.221 §8): which bka album folders get
 * which `title` and `sortOrder`. No Firestore here, so node --test can cover it.
 */

/**
 * The wanted title and sortOrder per folder `name` (matched case-insensitively: the live Europe folder is
 * called «London»). Themes first, then the galleries of each theme in the order of the hand-written
 * site's TOPICS list (apps/bka-website/assets/site.js); live galleries that list did not know follow in
 * alphabetical order. The sub-galleries site.js listed for Schweiz, USA, Asien and Afrika do not exist as
 * folders today (those themes hold their images directly); they are mapped anyway, so a folder created
 * later under one of those names gets its title on the next run.
 */
export const FOLDER_TITLES = {
  // themes (parent bka-album)
  natur: { title: 'Natur', sortOrder: 10 },
  jahreszeiten: { title: 'Jahreszeiten', sortOrder: 20 },
  schweiz: { title: 'Schweiz', sortOrder: 30 },
  europa: { title: 'Europa', sortOrder: 40 },
  usa: { title: 'USA', sortOrder: 50 },
  asien: { title: 'Asien', sortOrder: 60 },
  afrika: { title: 'Afrika', sortOrder: 70 },
  // natur
  flora: { title: 'Flora', sortOrder: 10 },
  fauna: { title: 'Fauna', sortOrder: 20 },
  muster: { title: 'Muster', sortOrder: 30 },
  // jahreszeiten
  fruehling: { title: 'Frühling', sortOrder: 10 },
  sommer: { title: 'Sommer', sortOrder: 20 },
  herbst: { title: 'Herbst', sortOrder: 30 },
  winter: { title: 'Winter', sortOrder: 40 },
  // schweiz (no such folders yet)
  'berner-oberland': { title: 'Berner Oberland', sortOrder: 10 },
  graubuenden: { title: 'Graubünden', sortOrder: 20 },
  tessin: { title: 'Tessin', sortOrder: 30 },
  wallis: { title: 'Wallis', sortOrder: 40 },
  zuerichsee: { title: 'Zürichsee', sortOrder: 50 },
  // europa: site.js order (paris, london, venedig, griechenland = the live «hellas»), then the others A–Z
  paris: { title: 'Paris', sortOrder: 10 },
  london: { title: 'London', sortOrder: 20 },
  venedig: { title: 'Venedig', sortOrder: 30 },
  hellas: { title: 'Griechenland', sortOrder: 40 },
  istanbul: { title: 'Istanbul', sortOrder: 50 },
  lissabon: { title: 'Lissabon', sortOrder: 60 },
  moskau: { title: 'Moskau', sortOrder: 70 },
  spanien: { title: 'Spanien', sortOrder: 80 },
  // usa (no such folders yet)
  chicago: { title: 'Chicago', sortOrder: 10 },
  florida: { title: 'Florida', sortOrder: 20 },
  'new-york': { title: 'New York', sortOrder: 30 },
  'new-orleans': { title: 'New Orleans', sortOrder: 40 },
  // asien (no such folders yet)
  vietnam: { title: 'Vietnam', sortOrder: 10 },
  korea: { title: 'Korea', sortOrder: 20 },
  china: { title: 'China', sortOrder: 30 },
  japan: { title: 'Japan', sortOrder: 40 },
  indonesien: { title: 'Indonesien', sortOrder: 50 },
  'sri-lanka': { title: 'Sri Lanka', sortOrder: 60 },
  // afrika (no such folders yet)
  tansania: { title: 'Tansania', sortOrder: 10 },
  sambia: { title: 'Sambia', sortOrder: 20 },
  suedafrika: { title: 'Südafrika', sortOrder: 30 },
  algerien: { title: 'Algerien', sortOrder: 40 },
};

const keyOf = (name) => String(name ?? '').trim().toLowerCase();

/**
 * Plans the updates for `folders` ([{ okey, name, title?, sortOrder?, isArchived? }]) against `map`
 * (name → { title, sortOrder }). Returns:
 *   updates:   [{ okey, name, from: { title, sortOrder }, to: { title, sortOrder } }] — only what differs
 *   unchanged: [{ okey, name }] — already as wanted (idempotent re-run)
 *   unknown:   [{ okey, name }] — not in the map; left alone
 *   archived:  [{ okey, name }] — archived; left alone
 *   ambiguous: [{ okey, name }] — two or more live folders share the name; left alone
 *   missing:   [name] — in the map, but no live folder has that name
 */
export function planFolderTitleUpdates(folders, map = FOLDER_TITLES) {
  const wanted = new Map(Object.entries(map).map(([name, v]) => [keyOf(name), v]));
  const live = folders.filter((f) => !f.isArchived);
  const countByName = new Map();
  for (const f of live) countByName.set(keyOf(f.name), (countByName.get(keyOf(f.name)) ?? 0) + 1);

  const plan = { updates: [], unchanged: [], unknown: [], archived: [], ambiguous: [], missing: [] };
  for (const f of folders) {
    const ref = { okey: f.okey, name: f.name };
    const key = keyOf(f.name);
    if (f.isArchived) plan.archived.push(ref);
    else if (!wanted.has(key)) plan.unknown.push(ref);
    else if (countByName.get(key) > 1) plan.ambiguous.push(ref);
    else {
      const to = wanted.get(key);
      const from = { title: f.title ?? '', sortOrder: f.sortOrder };
      if (from.title === to.title && from.sortOrder === to.sortOrder) plan.unchanged.push(ref);
      else plan.updates.push({ ...ref, from, to: { title: to.title, sortOrder: to.sortOrder } });
    }
  }
  const liveNames = new Set(live.map((f) => keyOf(f.name)));
  plan.missing = Object.keys(map).filter((name) => !liveNames.has(keyOf(name)));
  return plan;
}

/** One printable line per update: «natur  title 'natur' → 'Natur', sortOrder – → 10». */
export function describeUpdate(u) {
  const show = (v) => (v === undefined ? '–' : typeof v === 'string' ? `'${v}'` : String(v));
  const parts = [];
  if (u.from.title !== u.to.title) parts.push(`title ${show(u.from.title)} → ${show(u.to.title)}`);
  if (u.from.sortOrder !== u.to.sortOrder) parts.push(`sortOrder ${show(u.from.sortOrder)} → ${show(u.to.sortOrder)}`);
  return `${u.name.padEnd(14)} ${parts.join(', ')}  (folders/${u.okey})`;
}
