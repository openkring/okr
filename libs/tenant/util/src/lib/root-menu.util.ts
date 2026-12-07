import type { MenuItemModel } from '@okr/shared-models';
import type { FeatureBlock } from './feature-catalogue.types';
import type { MenuOp } from './menu-seed.util';

/**
 * THE ROOT MENU PLANNER — what a feature-picker save does to `main_<tenantId>.menuItems`.
 *
 * These three functions are pure and were the Cloud Function's private business until the menu
 * guard needed them: the picker now computes the SAME op client-side before saving, so the
 * confirmation can name the exact rows a save will APPEND at the tail. Nothing here removes a
 * row any more, so there is nothing to warn about disappearing. Reimplementing the append in
 * the client would guarantee the announcement and the write drift apart — the same argument
 * `findStructuralDrift` records for «Struktur übernehmen». There is one implementation and both
 * callers share it.
 *
 * `apps/functions/src/tenant/apply-feature-selection.ts` re-exports all three, so its own test
 * suite (and any existing importer) keeps working unchanged.
 */

/**
 * Every menu key reachable from `rootKey` BELOW the root array — i.e. nested one or more
 * levels deep inside a `sub`/`context` parent — walking `menuItems[]` through `existing`.
 *
 * WHY THIS EXISTS. `planRootMenuOp` used to dedupe `addKeys` against the root array ALONE,
 * so a key the tenant had deliberately nested under a hand-made parent looked "missing" and
 * was appended to the root on every run. Live example (`scs`, 2026-08): `event-menu-scs`
 * already contained `calevent-all`/`task-all`/`task-my`/`invitation-all` and `sport-menu`
 * contained `logbuch`; the first picker save appended all five to the root as well, so each
 * rendered twice — once where the admin put it, once flat at the bottom. Trimming the root
 * by hand did not stick: `addKeys` is the FULL desired set, so the next run re-appended them.
 *
 * Reachability is the right test because the ONLY thing the root attachment guarantees is
 * that an enabled block is reachable from the tenant's navigation at all. A nested key
 * already satisfies that, so appending it adds nothing but a duplicate.
 *
 * `existing` is already the tenant-resolved name→doc index (`indexMenuDocsByName`), so this
 * is a pure in-memory walk — no extra read. `seen` terminates it on the cyclic menu data the
 * renderer also guards against (`isMenuBlocked`, `libs/cms/menu/util/src/lib/
 * menu-cycle.util.ts`); a visited set alone is sufficient for termination, so the renderer's
 * additional depth cap is not duplicated here.
 *
 * KNOWN GAP (accepted, not a defect): a key nested under a parent owned by a DISABLED block
 * counts as reachable here, while `MenuStore.isVisible` hides it at render time — the block
 * would be enabled but invisible. Rare (it needs a cross-block nesting the admin built by
 * hand), and «Struktur übernehmen» plus a root trim recovers it. Tighten this to "ancestor
 * chain's blocks are enabled too" only if it is ever actually observed.
 */
export function nestedMenuKeys(rootKey: string, existing: Map<string, MenuItemModel>): Set<string> {
  const nested = new Set<string>();
  const seen = new Set<string>([rootKey]);

  // Start BELOW the root: the root's own entries are `kept`/`current` in the caller and must
  // stay dedupe-able there (a key listed at root is not "nested", it is already attached).
  const queue = [...(existing.get(rootKey)?.menuItems ?? [])];

  while (queue.length > 0) {
    const name = queue.shift() as string;
    if (seen.has(name)) continue;
    seen.add(name);
    for (const child of existing.get(name)?.menuItems ?? []) {
      nested.add(child);
      queue.push(child);
    }
  }
  return nested;
}

/**
 * Rows that always close the main menu, in this order. The release-notes row (`version`,
 * label `Release @VERSION@`) is the only one: every tenant shows the running version as its
 * last main-menu row (owner ruling 2026-11-21). It is a `browse` row, which `rootNavKeys`
 * would otherwise never attach, so it is listed here explicitly.
 *
 * This is the ONE place `planRootMenuOp` reorders: a tail key already in the root array is
 * moved behind every other row, because rows a later save appends would otherwise land below
 * it. Nothing else in the root array changes position.
 */
export const ROOT_MENU_TAIL_KEYS: readonly string[] = ['version'];

/** A live (not archived) menu row shared with `tenantId`. */
function isTenantRow(row: MenuItemModel | undefined, tenantId: string): boolean {
  return !!row && !row.isArchived && (row.tenants ?? []).includes(tenantId);
}

/** `keys` with every `ROOT_MENU_TAIL_KEYS` entry moved to the end, in tail order. */
export function withTailKeysLast(keys: string[]): string[] {
  const body = keys.filter(k => !ROOT_MENU_TAIL_KEYS.includes(k));
  const tail = ROOT_MENU_TAIL_KEYS.filter(k => keys.includes(k));
  return [...body, ...tail];
}

export function planRootMenuOp(
  tenantId: string,
  existing: Map<string, MenuItemModel>,
  addKeys: string[],
): MenuOp | undefined {
  const key = `main_${tenantId}`;
  const doc = existing.get(key);
  const wantedAdds = [...new Set(addKeys)];

  if (!doc) {
    // Nothing enabled yet for a brand-new tenant with no root doc at all — nothing to
    // seed a root with (there is no menu to show), so don't create an empty shell.
    if (wantedAdds.length === 0) return undefined;
    // Field shape mirrors the real `main_bko`/`main_test` docs fetched from Firestore
    // (fields present on both: action, data, description, icon, isArchived, label,
    // menuItems, name, roleNeeded, tags, tenants, url) rather than inventing a shape.
    // `index` matches `getMenuIndex` (`libs/cms/menu/util/src/lib/menu.util.ts:32-34`:
    // `'n:' + name + ' a:' + action + ' k:' + okey`), which every UI create/update path
    // (`MenuService.create`/`update`) sets on write — without it this doc is
    // shape-inconsistent with every other menu doc and invisible to the admin menu-list
    // search (index is a searchable field, not load-bearing for rendering).
    return {
      key,
      docId: key, // the root doc's Firestore id always equals its name (main_<tenantId>)
      op: 'create',
      fields: {
        okey: key, name: key, action: 'main', url: '', label: 'main', icon: '',
        description: '', tags: '', data: [], isArchived: false,
        index: `n:${key} a:main k:${key}`,
        roleNeeded: 'public', tenants: [tenantId], menuItems: withTailKeysLast(wantedAdds),
      },
    };
  }

  // NEVER REMOVES, NEVER REPAIRS (D-BB-17/18). Switching a block off no longer touches this
  // document at all — gate 2 (`MenuStore.isVisible`) already hides every row of a disabled
  // block, so the old `removeKeys` rewrite was cosmetic, and it was what turned an
  // accidentally unticked checkbox into a menu change.
  //
  // NO `tenants[]` SELF-HEAL EITHER. An earlier revision replaced a root doc's `tenants[]`
  // with `[tenantId]` whenever it was not exactly that. It was the ONE write in the whole
  // picker that removed something, and `buildPreview` never announced it (it reads only
  // `fields.menuItems`), so an enable could silently detach another tenant from a document
  // the admin was never shown. A root doc whose `tenants[]` has drifted is a data problem to
  // look at, not something an enable gets to rewrite behind the admin's back — the picker
  // extends, it does not repair. The `create` branch above is unaffected: a root doc this run
  // brings into existence is correctly written with `tenants: [tenantId]`.
  const current = doc.menuItems ?? [];
  // Already reachable one level down under a hand-made parent → attaching it at the root
  // too would only duplicate the row. See `nestedMenuKeys`.
  const nested = nestedMenuKeys(key, existing);
  const missing = wantedAdds.filter(k => !current.includes(k) && !nested.has(k));
  // A tail row the tenant already holds but its root never listed is attached on ANY save,
  // not only when its block is planned: `cms` (which owns `version`) is a core block seeded
  // once, so a root created before the tail rule (sc7, 2026-11-17) would otherwise never
  // get the release row. Only a live row shared with this tenant qualifies — attaching a
  // name the tenant cannot read would render as a dangling «Missing: version».
  const tailAdds = ROOT_MENU_TAIL_KEYS.filter(k =>
    !current.includes(k) && !missing.includes(k) && !nested.has(k) && isTenantRow(existing.get(k), tenantId));

  const next = withTailKeysLast([...current, ...missing, ...tailAdds]);
  if (next.length === current.length && next.every((k, i) => k === current[i])) return undefined; // nothing to write

  const fields: Partial<MenuItemModel> = { menuItems: next };
  return { key, docId: key, op: 'update-structure', fields };
}

// ────────────────────────────────────────────────────────────────────────────────────
export function rootNavKeys(blocks: FeatureBlock[]): string[] {
  return blocks.flatMap(b => b.menu
    .filter(s => s.action === 'navigate' || s.action === 'sub' || ROOT_MENU_TAIL_KEYS.includes(s.key))
    .map(s => s.key));
}