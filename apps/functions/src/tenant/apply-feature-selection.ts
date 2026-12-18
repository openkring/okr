import { HttpsError } from 'firebase-functions/v2/https';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import type { Firestore, WriteBatch } from 'firebase-admin/firestore';

import {
  AppConfigCollection, FeatureEventCollection, FeatureRolloutCollection,
  MenuItemCollection, SubscriptionCollection, UserCollection,
  type FeatureEvent, type MenuItemModel,
} from '@okr/shared-models';
import {
  blockOwnersOfMenuKey, coreBootstrapBlocks, holdersOf, indexMenuDocsByName, insertAfterCompanion, isFieldPinned,
  isListedInMenus, menuSpecNames, planCompanionPlacement, planMenuOps,
  planRootMenuOp, resolveAvailability, resolveWithDeps, STRUCTURAL_FIELDS, withoutPin, withPin,
  type ApplyFeatureResponse, type ApplyPlanPreview, type FeatureBlock, type FeatureIntent,
  type CompanionPlacement, type FeatureRollout,
  type MenuNameCollision, type MenuOp, type MenuSpec, type PlanEntry, type StructuralField,
} from '@okr/tenant-util';
import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';
import { planSetupBooks } from './setup-books';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';

import { ADD_ON_BLOCKS } from '@okr/business-metering-util';
import { paidOptionChanges } from '../billing/paid-options.logic';
import { onSecureCall } from '../_shared/secure-call';

const REGION = 'europe-west6';
const CF_NAME = 'applyFeatureSelection';

/**
 * Firestore caps a WriteBatch at 500 operations (verified: firebase-admin 13.6.0,
 * `firestore.WriteBatch` — `MAX_TRANSACTION_WRITES`/batch limit is unchanged from the
 * documented 500). 400 leaves headroom, same margin the erasure pipeline uses
 * (`apps/functions/src/privacy/erasure-execute.ts`).
 */
const BATCH_SIZE = 400;

export interface SelectionPlan {
  enabled: string[];
  withheld: { id: string; reason: string }[];
}

// ────────────────────────────────────────────────────────────────────────────────────
// Pure half: expand dependencies, then drop anything rollout withholds.
// ────────────────────────────────────────────────────────────────────────────────────

/**
 * Pure half: expand dependencies, then drop anything rollout withholds. Withheld blocks
 * are REPORTED, not thrown — a tenant asking for a killed block should be told why, not
 * given an error for the whole call.
 */
export function planSelection(
  catalogue: FeatureBlock[],
  rollouts: FeatureRollout[],
  requested: string[],
  tenantId: string,
): SelectionPlan {
  const byId = new Map(catalogue.map(b => [b.id, b]));
  const rolloutById = new Map(rollouts.map(r => [r.okey, r]));

  const enabled: string[] = [];
  const withheld: { id: string; reason: string }[] = [];

  for (const id of resolveWithDeps(catalogue, requested)) {
    const block = byId.get(id);
    if (!block) continue;
    const verdict = resolveAvailability(block, rolloutById.get(id), tenantId);
    if (verdict.offered) enabled.push(id);
    else withheld.push({ id, reason: verdict.reason });
  }
  return { enabled, withheld };
}

// ────────────────────────────────────────────────────────────────────────────────────
// BUG 2 FIX — Firestore batch limits.
//
// A `WriteBatch` caps at 500 operations. With ~29 blocks (Tasks 12-18), each contributing
// several menu ops, seed docs, and a `featureEvents` entry per transition, a full
// selection can exceed that comfortably. Chunking necessarily breaks atomicity across the
// WHOLE call — a crash between chunk N and N+1 leaves a partially-applied selection.
//
// WHAT IS ACTUALLY GUARANTEED. The writes are handed over as ONE flat list and sliced into
// 400-op batches in order, so there is no "config chunk first, alone" ordering any more —
// with a typical verb producing far fewer than 400 ops, the config write, the events and the
// menu ops usually land in the SAME batch, and on a large enable the split falls wherever
// the 400th op happens to be. The guarantee this relies on instead is convergence:
//  - every verb's writes are idempotent. Menu ops are recomputed from live Firestore state
//    on each call, seed docs are only written when absent, `enabledFeatures` converges
//    (an enable adds, a disable removes one id), and pin/unpin write a value, not a delta.
//    So re-running the same intent after a partial commit lands on the same end state
//    instead of duplicating or corrupting it.
//  - the audit trail is the accepted cost: `featureEvents` is append-only, so a retry after
//    a partial commit can record a second `enable`/`menu-add` for a transition that already
//    happened. A duplicate audit line is strictly better than a partially-applied selection,
//    and the events carry `at`/`by` so the duplicate is recognisable.
// ────────────────────────────────────────────────────────────────────────────────────
export function chunk<T>(items: readonly T[], size = BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface PendingWrite {
  ref: FirebaseFirestore.DocumentReference;
  data: Record<string, unknown>;
  merge: boolean;
}

export async function commitChunked(db: Firestore, writes: PendingWrite[]): Promise<void> {
  for (const part of chunk(writes)) {
    if (part.length === 0) continue;
    const batch: WriteBatch = db.batch();
    for (const w of part) batch.set(w.ref, w.data, { merge: w.merge });
    await batch.commit();
  }
}

// ────────────────────────────────────────────────────────────────────────────────────
// ROOT MENU ATTACHMENT (task-8 review round 2, repo-owner ruling) — a ticked top-level menu
// key must appear in the tenant's own root doc, `menuItems/main_<tenantId>` (doc id ==
// `name`), or the row renders nowhere. The load-bearing resolution rule is a plain equality
// lookup by `name` with NO fallback to a shared `'main'` doc: `okr-root.ts`'s `mainMenuName`
// computes `main_` + the current tenant id → `<okr-menu [menuName]>` → `MenuStore.setMenuName`
// → `MenuService.read(name)` → `findByKey(this.list(), name, 'name')`. Nothing walks up from
// the root to discover a subtree, and nothing falls back, so this is the one document that is
// genuinely per-tenant and never shared (verified live: `main_bko`/`main_test` each carry
// exactly their own tenant id, while child keys like `misc-menu`/`cms`/`help` recur across
// all of them).
//
// APPEND-ONLY (D-BB-17/18). A tenant's root `menuItems[]` is their own hand-curated order, so
// `planRootMenuOp` only ever appends a genuinely missing key at the tail — it never reorders,
// never drops, and no longer removes anything at all: switching a block off is `disableBlock`'s
// job and gate 2 (`MenuStore.isVisible`) already hides every row of a disabled block. The old
// `removeKeys` rewrite was cosmetic, and it was what turned an accidentally unticked checkbox
// into a menu change.
//
// Only a `navigate` or `sub` top-level spec is ever offered to it (see `planRowsOfBlock`):
// `context` wrappers attach via the `:contextMenuName` route param and carry `url: ''`/
// `label: ''`, and `call`/`toggle` rows are toolbar actions, not destinations — a bundle with
// nine context wrappers would otherwise append nine blank rows to the root nav.
//
// Race safety: like every shared-parent op here, this computes a full replacement array from a
// live read and `set(..., {merge:true})`s it, so a genuinely concurrent editor of the same
// array can race it. `arrayUnion` was considered and not adopted — it would close the race for
// this one document while leaving it open on every shared parent, an inconsistent improvement
// this task was not asked to make.
// ────────────────────────────────────────────────────────────────────────────────────

// `nestedMenuKeys`, `planRootMenuOp` and `rootNavKeys` live in `@okr/tenant-util`
// (`root-menu.util.ts`) so the feature picker can compute the SAME root-menu op client-side
// and show the admin exactly which rows a save appends, instead of a second implementation
// that could drift from this one. Re-exported here so this module's public surface — and its
// spec — are unchanged.
export { nestedMenuKeys, planRootMenuOp, rootNavKeys } from '@okr/tenant-util';


// ────────────────────────────────────────────────────────────────────────────────────
// THE VERBS (spec §19). One act per call: `enableBlock` switches a block on and writes
// exactly the menu rows the admin ticked; `addMenuRows` attaches rows of a block that is
// already on. Nothing is derived from a block's — or a checkbox's — ABSENCE any more.
//
// Both plan only: they return `{ writes, preview }` and commit nothing themselves, so the
// callable decides between a dry run and a real save from one and the same plan (D-BB-7c).
// ────────────────────────────────────────────────────────────────────────────────────

export interface MenuSnapshot {
  existing: Map<string, MenuItemModel>;
  ambiguous: MenuNameCollision[];
}

/**
 * The unscoped read every verb needs. Menu docs are globally shared and a tenant inherits a
 * subtree by having its id in `tenants[]`, so a query filtered on `tenants array-contains`
 * could not see the very document it must extend — it would create a duplicate instead.
 * That is the core mechanism, not an oversight, and it is also why the client cannot plan
 * this itself (D-BB-7c).
 *
 * Indexed by `name`, not doc id — see `indexMenuDocsByName`: the runtime resolves menu docs
 * by name and eleven live docs carry legacy autoids that differ from their name.
 */
export async function readMenuSnapshot(db: Firestore, tenantId: string): Promise<MenuSnapshot> {
  const snap = await db.collection(MenuItemCollection).get();
  const { byName, ambiguous } = indexMenuDocsByName(
    snap.docs.map(d => ({ id: d.id, data: d.data() as Partial<MenuItemModel> })), tenantId);
  return { existing: byName, ambiguous };
}

/**
 * Refuse only for the names THIS run writes — an ambiguity elsewhere is somebody else's
 * problem. The pre-fix guard refused on ANY collision anywhere in the shared collection,
 * which is how one stale twin under a tenant-bespoke name killed seeding for everybody.
 */
function assertResolvable(ambiguous: MenuNameCollision[], touched: Set<string>): void {
  const blocking = ambiguous.filter(a => touched.has(a.name));
  if (blocking.length > 0) {
    throw new HttpsError('failed-precondition',
      `${CF_NAME}: menuItems name(s) cannot be resolved to a single document — ` +
      blocking.map(a => `'${a.name}' (candidates: ${a.ids.join(', ')})`).join('; '));
  }
}

export interface VerbResult {
  writes: PendingWrite[];
  preview: ApplyPlanPreview;
}

/** One `featureEvents` write per transition — the append-only audit trail (D-BB-5). */
function eventWrites(
  db: Firestore,
  tenantId: string,
  uid: string,
  at: string,
  events: {
    block: string; op: FeatureEvent['op']; docId?: string; name?: string;
    field?: string; from?: string; to?: string;
  }[],
): PendingWrite[] {
  return events.map((e): PendingWrite => ({
    ref: db.collection(FeatureEventCollection).doc(),
    // Spread rather than always writing the optional keys: `menu-add` carries no
    // field/from/to, and writing them as `undefined` makes firebase-admin throw.
    data: { tenantId, at, by: uid, ...e },
    merge: false,
  }));
}

/** Seed docs of these blocks that do not exist yet — never rewritten once present. */
async function planSeedWrites(db: Firestore, blocks: FeatureBlock[]): Promise<PendingWrite[]> {
  const writes: PendingWrite[] = [];
  for (const block of blocks) {
    for (const seed of block.seed ?? []) {
      const ref = db.collection(seed.collection).doc(seed.okey);
      if (!(await ref.get()).exists) writes.push({ ref, data: seed.data, merge: false });
    }
  }
  return writes;
}

/** `{ entries: [], alsoEnabled: [], withheld: [] }` — a verb that changes nothing. */
function emptyPreview(): ApplyPlanPreview {
  return { entries: [], alsoEnabled: [], withheld: [] };
}

/**
 * Turn the planned ops into `PlanEntry` sentences — the only place prose is produced.
 *
 * Built from the SAME ops that are about to be written, never predicted a second time. There
 * is NEVER a `field-overwritten` entry here: neither verb overwrites anything (D-BB-15);
 * only `applyCatalogueValue` does, and it does not go through this planner.
 */
function buildPreview(input: {
  blockId?: string;
  alsoEnabled: { id: string; because: string }[];
  withheld: { id: string; reason: string }[];
  ops: MenuOp[];
  before: Map<string, MenuItemModel>;
  rootOp: MenuOp | undefined;
  seedWrites: PendingWrite[];
  /** When the run happens — carried for symmetry with the audit writes, not shown. */
  at: string;
}): ApplyPlanPreview {
  const entries: PlanEntry[] = [];

  if (input.blockId) {
    entries.push({
      kind: 'block-enabled', subject: input.blockId, consequenceKey: 'block_enabled',
      consequence: 'Der Bereich steht dir und deinen Mitgliedern ab sofort zur Verfügung.',
    });
  }
  for (const dep of input.alsoEnabled) {
    entries.push({
      kind: 'block-enabled', subject: dep.id, reason: dep.because,
      consequenceKey: 'block_enabled_dependency',
      consequence: 'Dieser Bereich wird mit eingeschaltet, weil der gewählte darauf aufbaut.',
    });
  }
  for (const held of input.withheld) {
    entries.push({
      kind: 'block-withheld', subject: held.id, reason: held.reason,
      consequenceKey: 'block_withheld',
      consequence: 'Dieser Bereich ist für euch zurzeit nicht verfügbar und bleibt aus.',
    });
  }

  for (const op of input.ops) {
    if (op.op === 'create') {
      entries.push({
        kind: 'menu-created', subject: op.key, consequenceKey: 'menu_created',
        consequence: 'Dieser Menüpunkt wird neu angelegt.',
      });
      continue;
    }
    // An existing document is only ever extended: your tenant is added to it, and a parent
    // gains the children you ticked. Nothing that is already there changes.
    if (op.fields.tenants !== undefined) {
      entries.push({
        kind: 'menu-extended', subject: op.key, consequenceKey: 'menu_shared',
        consequence: 'Dieser Menüpunkt ist bereits vorhanden und wird für euch freigeschaltet.',
      });
    } else if (op.fields.menuItems !== undefined) {
      entries.push({
        kind: 'menu-extended', subject: op.key, consequenceKey: 'menu_children',
        consequence: 'Dieser Menüpunkt erhält die zusätzlich gewählten Unterpunkte.',
      });
    }
    if (op.fields.isArchived === false) {
      entries.push({
        kind: 'menu-reactivated', subject: op.key, consequenceKey: 'menu_reactivated',
        consequence: 'Dieser früher entfernte Menüpunkt wird wieder sichtbar.',
      });
    }
  }

  if (input.rootOp) {
    const rootKey = input.rootOp.key;
    const current = input.before.get(rootKey)?.menuItems ?? [];
    const next = (input.rootOp.fields.menuItems as string[] | undefined) ?? current;
    for (const key of next.filter(k => !current.includes(k))) {
      entries.push({
        kind: 'menu-attached', subject: key, consequenceKey: 'menu_attached',
        consequence: 'Dieser Eintrag erscheint neu in eurem Hauptmenü.',
      });
    }
  }

  for (const write of input.seedWrites) {
    entries.push({
      kind: 'seed-created', subject: `${write.ref.parent.id}/${write.ref.id}`,
      consequenceKey: 'seed_created',
      consequence: 'Dafür wird ein Startdatensatz angelegt, den du danach anpassen kannst.',
    });
  }

  return { entries, alsoEnabled: input.alsoEnabled, withheld: input.withheld };
}

/**
 * Apply exactly the requested rows of one block. `menuKeys` is a WHITELIST: a spec whose key
 * is absent is not written, not created, not attached (D-BB-14). Children of a ticked parent
 * are only written when they are themselves ticked — the dialog offers them, so a missing
 * child means the admin unticked it.
 *
 * `existing` is MUTATED: each planned op is folded back in before the next top-level spec is
 * planned. `planMenuOps` is pure and only sees the map it is given, so two specs referencing
 * the SAME shared parent would otherwise each compute `menuItems` against the same stale
 * snapshot, and the later `set(..., {merge:true})` would silently drop the earlier child.
 * That is why this loops one top-level spec at a time instead of handing the whole array
 * over in one call — the fold has to happen BETWEEN specs, whether they belong to the same
 * block or to the next one.
 */
function planRowsOfBlock(
  block: FeatureBlock,
  tenantId: string,
  wanted: Set<string>,
  existing: Map<string, MenuItemModel>,
): { ops: MenuOp[]; attached: string[] } {
  const prune = (spec: MenuSpec): MenuSpec | undefined => {
    if (!wanted.has(spec.key)) return undefined;
    const children = (spec.children ?? []).map(prune).filter((s): s is MenuSpec => !!s);
    return { ...spec, children };
  };
  // A row with `goesWith` whose companion this tenant already shows lands next to it, not under its parent.
  const { specs, placed } = planCompanionPlacement(
    block.menu.map(prune).filter((s): s is MenuSpec => !!s), tenantId, existing);

  const ops: MenuOp[] = [];
  for (const spec of specs) {
    for (const op of planMenuOps([spec], tenantId, existing)) {
      existing.set(op.key, {
        ...(existing.get(op.key) ?? ({ okey: op.docId } as MenuItemModel)),
        ...op.fields,
      });
      ops.push({ ...op, blockId: op.blockId ?? block.id });
    }
  }
  for (const placement of placed) ops.push(...planPlacedRow(placement, tenantId, existing, block.id));

  // Only a `navigate` or `sub` top-level spec belongs in a tenant's root nav — `context`
  // wrappers attach via the `:contextMenuName` route param and carry no url/label, and
  // `call`/`toggle` rows are toolbar actions, not destinations.
  const attached = specs
    .filter(s => s.action === 'navigate' || s.action === 'sub')
    .map(s => s.key);
  return { ops, attached };
}

/** The tenant's effective enabled set, with D-BB-10's legacy fallback. */
function effectiveEnabled(
  configData: Record<string, unknown> | undefined, catalogue: FeatureBlock[],
): string[] {
  // A legacy doc with no `enabledFeatures` field reads as "every non-internal block", not
  // as "nothing enabled" — otherwise a legacy tenant's first call would log a bogus enable
  // event for every block it already had.
  return (configData?.['enabledFeatures'] as string[] | undefined)
    ?? catalogue.filter(b => b.defaultAvailability !== 'internal').map(b => b.id);
}

const menuWrite = (db: Firestore, op: MenuOp): PendingWrite => ({
  ref: db.collection(MenuItemCollection).doc(op.docId), data: op.fields, merge: true,
});

/**
 * VERB `enableBlock` — switch one block on and write exactly the rows the admin ticked.
 *
 * ADD, never replace: the persisted `enabledFeatures` is the PREVIOUS array plus whatever this
 * call grants (the block and its dependency closure, minus anything rollout withholds).
 * Nothing is derived from a block's absence any more — that is the whole fix. Switching a
 * block off is `disableBlock`'s job and touches no menu document.
 *
 * A previously-enabled id is NEVER removed by an enable, whatever the rollout currently says
 * about it. An earlier revision ran `[...previous, blockId]` through `planSelection` and
 * persisted the FILTERED result, so every already-enabled id was silently re-tested: dropping
 * a tenant from an `allowTenants` list, or renaming/removing a block in code, made an
 * unrelated enable switch that id off — with no `disable` event, and while the preview
 * claimed it "bleibt aus". Rollout still governs what may be ADDED: a withheld block is
 * reported and produces no config entry, no event, no menu document and no seed.
 */
export async function planEnableBlock(
  db: Firestore,
  catalogue: FeatureBlock[],
  rollouts: FeatureRollout[],
  tenantId: string,
  uid: string,
  blockId: string,
  menuKeys: string[],
): Promise<VerbResult> {
  const requested = catalogue.find(b => b.id === blockId);
  if (!requested) throw new HttpsError('invalid-argument', `Unknown block '${blockId}'.`);

  const configRef = db.collection(AppConfigCollection).doc(tenantId);
  const configSnap = await configRef.get();
  const previous = effectiveEnabled(configSnap.data(), catalogue);

  // Planned over THIS request's closure only — never over `previous`. `planSelection` filters,
  // and anything it filters out of its input would be dropped from the persisted array; the
  // previous set is added back untouched below instead of being re-adjudicated.
  const plan = planSelection(catalogue, rollouts, [blockId], tenantId);
  // A block the ROLLOUT withholds (internal / disabled / deny-listed) is reported, never
  // written: it is absent from `plan.enabled`, so it must produce no event, no menu
  // document, no root attachment and no seed either. Deriving `blocks` from `requested`
  // alone used to plan the whole subtree of a block the tenant is not allowed to have, and
  // the preview then carried `block-enabled` AND `block-withheld` for the same id.
  const grantedIds = new Set(plan.enabled);
  // += the closure (spec §19). Order-preserving union: previous first, exactly as stored.
  const nextEnabled = [...new Set([...previous, ...plan.enabled])];
  // Reported on ROLLOUT, not on storage. The filter that used to sit here — drop anything in
  // `previous` — read "already saved" as "already running" and so swallowed the one case worth
  // reporting: a dependency of the block being enabled that is stored in `enabledFeatures` but
  // withheld by rollout. `effectiveFeatures` is catalogue ∩ rollout ∩ enablement, so such a
  // block is NOT running; the admin would have switched their block on and been told nothing
  // about the dependency underneath it that stays dark.
  //
  // Nothing in `plan.withheld` can be a block that "keeps running" anyway: the list is this
  // call's dependency closure minus what rollout offers, so every id in it is one rollout
  // currently denies, stored or not. The unrelated already-enabled block the old comment
  // worried about never reaches here — it is not in the closure (see the `enabledFeatures is
  // only ever extended` suite, which stays green precisely because `labs` is not a dependency).
  const withheld = plan.withheld;
  const alsoEnabled = resolveWithDeps(catalogue, [blockId])
    .filter(id => id !== blockId && !previous.includes(id) && grantedIds.has(id))
    .map(id => ({ id, because: blockId }));

  const granted = grantedIds.has(blockId);
  const blocks = [...(granted ? [requested] : []), ...alsoEnabled.map(a => catalogue.find(b => b.id === a.id))]
    .filter((b): b is FeatureBlock => !!b);

  // A tenant's FIRST enable also seeds the core blocks (login, profile, AOC, CMS, …), which have
  // no picker switch and were therefore never seeded for a tenant provisioned after the catalogue
  // (la21staefa, sc7). Only a tenant that stores no core block at all qualifies; see
  // `coreBootstrapBlocks`. Their FULL menus are written, and they come first in the root menu.
  const storedEnabled = configSnap.data()?.['enabledFeatures'] as string[] | undefined;
  const corePlan = planSelection(catalogue, rollouts, coreBootstrapBlocks(catalogue, storedEnabled).map(b => b.id), tenantId);
  const coreBlocks = coreBootstrapBlocks(catalogue, storedEnabled)
    .filter(b => corePlan.enabled.includes(b.id) && !blocks.some(x => x.id === b.id));
  for (const b of coreBlocks) {
    if (!nextEnabled.includes(b.id)) nextEnabled.push(b.id);
    if (b.id !== blockId && !alsoEnabled.some(a => a.id === b.id)) alsoEnabled.push({ id: b.id, because: blockId });
  }

  const { existing, ambiguous } = await readMenuSnapshot(db, tenantId);
  assertResolvable(ambiguous,
    new Set([...[...coreBlocks, ...blocks].flatMap(b => menuSpecNames(b.menu)), `main_${tenantId}`]));
  // Snapshot BEFORE planning: `planRowsOfBlock` folds each op back into `existing`.
  const before = new Map(existing);

  const wanted = new Set(menuKeys);
  const ops: MenuOp[] = [];
  const attached: string[] = [];
  for (const block of coreBlocks) {
    const result = planRowsOfBlock(block, tenantId, new Set(menuSpecNames(block.menu)), existing);
    ops.push(...result.ops);
    attached.push(...result.attached);
  }
  for (const block of blocks) {
    const result = planRowsOfBlock(block, tenantId, wanted, existing);
    ops.push(...result.ops);
    attached.push(...result.attached);
  }
  const rootOp = planRootMenuOp(tenantId, existing, attached);

  const at = getTodayStr(DateFormat.StoreDateTime);
  const seedWrites = await planSeedWrites(db, [...coreBlocks, ...blocks]);
  const writes: PendingWrite[] = [
    { ref: configRef, data: { enabledFeatures: nextEnabled }, merge: true },
    ...eventWrites(db, tenantId, uid, at, [
      ...(granted ? [{ block: blockId, op: 'enable' as const }] : []),
      ...alsoEnabled.map(a => ({ block: a.id, op: 'enable' as const })),
    ]),
    ...ops.map(op => menuWrite(db, op)),
    ...(rootOp ? [menuWrite(db, rootOp)] : []),
    ...seedWrites,
  ];

  return {
    writes,
    preview: buildPreview({
      blockId: granted ? blockId : undefined,
      alsoEnabled, withheld, ops, before, rootOp, seedWrites, at,
    }),
  };
}

/** One catalogue spec, located anywhere in a block's tree, with its declaring parent. */
interface SpecLocation {
  spec: MenuSpec;
  /** The spec that declares it as a child — `undefined` for a top-level spec. */
  parent?: MenuSpec;
  /** Every ancestor key above it, nearest first. */
  ancestors: string[];
}

function locateSpec(specs: MenuSpec[], key: string): SpecLocation | undefined {
  const visit = (
    list: MenuSpec[], parent: MenuSpec | undefined, ancestors: string[],
  ): SpecLocation | undefined => {
    for (const spec of list) {
      if (spec.key === key) return { spec, parent, ancestors };
      const hit = visit(spec.children ?? [], spec, [spec.key, ...ancestors]);
      if (hit) return hit;
    }
    return undefined;
  };
  return visit(specs, undefined, []);
}

/**
 * The ops for a row placed next to its companion (`planCompanionPlacement`): the row's own doc (created or
 * extended, never rewritten — `planMenuOps`) and the host menu, which gets the key right after the companion.
 * Folds each op into `existing`, like the callers do.
 */
function planPlacedRow(
  placement: CompanionPlacement, tenantId: string, existing: Map<string, MenuItemModel>, blockId: string,
): MenuOp[] {
  const ops: MenuOp[] = [];
  const fold = (op: MenuOp): void => {
    existing.set(op.key, { ...(existing.get(op.key) ?? ({ okey: op.docId } as MenuItemModel)), ...op.fields });
    ops.push({ ...op, blockId: op.blockId ?? blockId });
  };
  planMenuOps([placement.spec], tenantId, existing).forEach(fold);
  // Already in one of the tenant's menus (wherever an admin put it): never a second copy.
  if (isListedInMenus(placement.spec.key, tenantId, existing)) return ops;
  const host = existing.get(placement.host.name) ?? placement.host;
  const items = host.menuItems ?? [];
  const next = insertAfterCompanion(items, placement.spec.key, placement.companion);
  if (next !== items) {
    fold({ key: host.name, docId: host.okey, op: 'update-structure', fields: { menuItems: next } });
  }
  return ops;
}

/**
 * Plan the requested rows of one block BY KEY — the `addMenuRows` half of `planRowsOfBlock`.
 *
 * `planRowsOfBlock` starts from a block's TOP-LEVEL specs, which is right when a block is
 * switched on: the admin sees the whole subtree and ticks what they want of it. It is wrong
 * for `addMenuRows`, where the admin adds ONE row that is almost always nested — pruning
 * from the top drops the entire subtree because the row's PARENT was not ticked, and the
 * verb then wrote an audit event and nothing else.
 *
 * So each requested key is located wherever it sits in the tree and planned as its own root:
 * the row itself plus any of its OWN descendants that were requested too (the whitelist rule
 * is unchanged — an unticked child is not written). A key whose ancestor was requested in the
 * same call is skipped: the ancestor's own subtree already carries it.
 *
 * ATTACHMENT follows the catalogue: a nested row is appended to its catalogue PARENT
 * document when this tenant actually has that parent, so the row appears where it belongs
 * rather than as a stray entry at the bottom of the main menu. Only when the parent is
 * missing for this tenant (or there is no catalogue parent at all) does it fall back to the
 * root — and then only for `navigate`/`sub` rows, exactly like `planRowsOfBlock`.
 *
 * `planned` reports the requested keys that actually produced something, so the caller can
 * skip the `menu-add` event for a key that changed nothing.
 */
function planRowsByKey(
  block: FeatureBlock,
  tenantId: string,
  keys: string[],
  wanted: Set<string>,
  existing: Map<string, MenuItemModel>,
): { ops: MenuOp[]; attached: string[]; planned: Set<string> } {
  const ops: MenuOp[] = [];
  const attached: string[] = [];
  const planned = new Set<string>();

  const prune = (spec: MenuSpec): MenuSpec => ({
    ...spec,
    children: (spec.children ?? []).filter(c => wanted.has(c.key)).map(prune),
  });

  for (const key of keys) {
    const found = locateSpec(block.menu, key);
    if (!found) continue;
    // Covered by an ancestor requested in the same call — planning it again would only
    // re-derive the same ops against an already-folded snapshot.
    if (found.ancestors.some(a => wanted.has(a))) continue;

    // The row (or a requested child of it) goes next to its companion for this tenant.
    const split = planCompanionPlacement([prune(found.spec)], tenantId, existing);
    for (const placement of split.placed) {
      const placedOps = planPlacedRow(placement, tenantId, existing, block.id);
      ops.push(...placedOps);
      if (placedOps.length > 0) planned.add(placement.spec.key);
    }
    if (split.specs.length === 0) continue;

    for (const op of planMenuOps(split.specs, tenantId, existing)) {
      existing.set(op.key, {
        ...(existing.get(op.key) ?? ({ okey: op.docId } as MenuItemModel)),
        ...op.fields,
      });
      ops.push({ ...op, blockId: op.blockId ?? block.id });
      if (wanted.has(op.key)) planned.add(op.key);
    }

    const parentDoc = found.parent ? existing.get(found.parent.name) : undefined;
    const parentIsThisTenant = !!parentDoc && (parentDoc.tenants ?? []).includes(tenantId);
    if (parentDoc && parentIsThisTenant) {
      const children = parentDoc.menuItems ?? [];
      if (!children.includes(key)) {
        const op: MenuOp = {
          key: parentDoc.name, docId: parentDoc.okey, op: 'update-structure',
          fields: { menuItems: [...children, key] }, blockId: block.id,
        };
        existing.set(op.key, { ...parentDoc, ...op.fields });
        ops.push(op);
        planned.add(key);
      }
    } else if (found.spec.action === 'navigate' || found.spec.action === 'sub') {
      attached.push(key);
    }
  }

  return { ops, attached, planned };
}

/**
 * VERB `addMenuRows` — attach rows of a block that is ALREADY on. Same mechanics as
 * `planEnableBlock` minus the `enabledFeatures` write: a row is never a reason to switch a
 * block on behind the admin's back, so a key whose block is off is refused rather than
 * quietly enabling it.
 */
export async function planAddMenuRows(
  db: Firestore,
  catalogue: FeatureBlock[],
  tenantId: string,
  uid: string,
  keys: string[],
): Promise<VerbResult> {
  if (keys.length === 0) return { writes: [], preview: emptyPreview() };

  const configSnap = await db.collection(AppConfigCollection).doc(tenantId).get();
  const enabled = new Set(effectiveEnabled(configSnap.data(), catalogue));

  // key → owning block, refusing anything this tenant may not have. A shared parent is
  // co-declared by SEVERAL blocks (`aoc-menu` by `aoc`, `user` and `security`; `cms-menu`
  // by eight), so the gate is "ANY owner enabled" — the same rule the runtime menu filter
  // applies. Asking only the first declaring block would refuse `aoc-menu` forever to a
  // tenant that has `user` on and `aoc` off.
  const byBlock = new Map<string, { block: FeatureBlock; keys: string[] }>();
  for (const key of keys) {
    const owners = blockOwnersOfMenuKey(catalogue, key);
    if (owners.length === 0) {
      throw new HttpsError('invalid-argument',
        `${CF_NAME}: menu key '${key}' belongs to no catalogue block.`);
    }
    const owner = owners.find(id => enabled.has(id));
    if (!owner) {
      throw new HttpsError('failed-precondition',
        `${CF_NAME}: der Bereich '${owners.join("' / '")}' ist für '${tenantId}' nicht ` +
        `aktiviert — der Menüeintrag '${key}' kann darum nicht hinzugefügt werden.`);
    }
    const block = catalogue.find(b => b.id === owner) as FeatureBlock;
    const entry = byBlock.get(owner) ?? { block, keys: [] };
    entry.keys.push(key);
    byBlock.set(owner, entry);
  }

  const { existing, ambiguous } = await readMenuSnapshot(db, tenantId);
  assertResolvable(ambiguous, new Set([...keys, `main_${tenantId}`]));
  const before = new Map(existing);

  const wanted = new Set(keys);
  const ops: MenuOp[] = [];
  const attached: string[] = [];
  const planned = new Set<string>();
  for (const entry of byBlock.values()) {
    const result = planRowsByKey(entry.block, tenantId, entry.keys, wanted, existing);
    ops.push(...result.ops);
    attached.push(...result.attached);
    for (const key of result.planned) planned.add(key);
  }
  const rootOp = planRootMenuOp(tenantId, existing, attached);
  // A row the root op appends is a change too — but a key already present there produces no
  // op at all, and must not leave an audit entry claiming it was added.
  const rootBefore = before.get(`main_${tenantId}`)?.menuItems ?? [];
  for (const key of (rootOp?.fields.menuItems as string[] | undefined) ?? []) {
    if (!rootBefore.includes(key) && wanted.has(key)) planned.add(key);
  }

  const at = getTodayStr(DateFormat.StoreDateTime);
  const writes: PendingWrite[] = [
    ...eventWrites(db, tenantId, uid, at, [...byBlock.entries()].flatMap(([block, entry]) =>
      entry.keys.filter(key => planned.has(key))
        .map(name => ({ block, op: 'menu-add' as const, name })))),
    ...ops.map(op => menuWrite(db, op)),
    ...(rootOp ? [menuWrite(db, rootOp)] : []),
  ];

  return {
    writes,
    preview: buildPreview({
      alsoEnabled: [], withheld: [], ops, before, rootOp, seedWrites: [], at,
    }),
  };
}


/**
 * D-BB-17: switching a block off is a config change and an audit entry. It does NOT touch a
 * single menu document — gate 2 (`MenuStore.isVisible`) already hides every row of a disabled
 * block, so rewriting the root menu was cosmetic, and it was the reason an accidental untick
 * could rearrange a hand-curated sidebar. Switching back on therefore restores every row in
 * its original position rather than appending it at the tail. Data is untouched either way
 * (D-BB-6).
 */
export async function planDisableBlock(
  db: Firestore, catalogue: FeatureBlock[], tenantId: string, uid: string, blockId: string,
): Promise<VerbResult> {
  const configRef = db.collection(AppConfigCollection).doc(tenantId);
  const configSnap = await configRef.get();
  const previous = effectiveEnabled(configSnap.data(), catalogue);
  if (!previous.includes(blockId)) {
    return { writes: [], preview: emptyPreview() };
  }
  // Refuse while something still depends on it. `enabledFeatures` is stored FLAT but read
  // dependency-closed (`effectiveFeatures` → `resolveWithDeps`), so removing the entry of a
  // block a running block needs writes a config the runtime then ignores: the block keeps
  // running, and the stored array no longer says why. That is not a hypothetical — it is how
  // `subject` was switched off under a running `calevent` and could not be switched back on,
  // because the picker read the closed set (`'on'` → only «Ausschalten») while this function
  // read the flat one (id already absent → silent no-op).
  //
  // `core` blocks count as holders too: they are always in the effective set, so their
  // dependencies are held on just as firmly as a stored block's.
  const active = [...new Set([
    ...previous,
    ...catalogue.filter(block => block.core === true).map(block => block.id),
  ])];
  const holders = holdersOf(catalogue, blockId, active);
  if (holders.length > 0) {
    throw new HttpsError('failed-precondition',
      `${CF_NAME}: '${blockId}' is required by ${holders.join(', ')} — switch those off first.`);
  }
  const enabled = previous.filter(id => id !== blockId);
  const at = getTodayStr(DateFormat.StoreDateTime);
  return {
    writes: [
      { ref: configRef, data: { enabledFeatures: enabled }, merge: true },
      ...eventWrites(db, tenantId, uid, at, [{ block: blockId, op: 'disable' as const }]),
    ],
    preview: {
      entries: [{
        kind: 'block-disabled', subject: blockId, consequenceKey: 'block_disabled',
        consequence: 'wird ausgeschaltet — die Menüzeilen bleiben bestehen und werden nur ausgeblendet, die Daten bleiben unverändert',
      }],
      alsoEnabled: [], withheld: [],
    },
  };
}

/**
 * Every menu spec in the catalogue whose `name` matches, at any nesting depth of any block —
 * the same identity `readMenuSnapshot`/`indexMenuDocsByName` resolve live documents by.
 * `locateSpec` (used by `addMenuRows`) searches ONE block's tree by `key`; this searches the
 * WHOLE catalogue by `name`, because `applyCatalogueValue` starts from a live document (whose
 * `name` field is the only thing tying it back to a spec), not from a key the caller ticked.
 */
function findSpecByName(catalogue: FeatureBlock[], name: string): MenuSpec | undefined {
  const visit = (specs: MenuSpec[]): MenuSpec | undefined => {
    for (const spec of specs) {
      if (spec.name === name) return spec;
      const hit = visit(spec.children ?? []);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const block of catalogue) {
    const hit = visit(block.menu);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * VERB `applyCatalogueValue` — the deliberate, one-field-at-a-time override an admin reaches
 * for from «Katalog-Werte übernehmen» (task 1). Unlike `enableBlock`/`addMenuRows`, which never
 * overwrite an existing document (D-BB-15), this verb's entire purpose is to overwrite exactly
 * the one field the admin confirmed — so it is the one place a `field-overwritten` entry is
 * ever produced.
 *
 * Reads the live document BY DOC ID, not by name: the picker table hands over the real
 * Firestore id, and eleven live documents carry legacy autoids that differ from their `name`.
 * The catalogue spec is then located from the document's OWN `name` field.
 */
export async function planApplyCatalogueValue(
  db: Firestore, catalogue: FeatureBlock[], tenantId: string, uid: string,
  docId: string, field: StructuralField,
): Promise<VerbResult> {
  const ref = db.collection(MenuItemCollection).doc(docId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Dieser Menüpunkt wurde nicht gefunden.');
  }
  const data = snap.data() as Partial<MenuItemModel>;
  const name = data.name ?? docId;

  const spec = findSpecByName(catalogue, name);
  if (!spec) {
    throw new HttpsError('not-found',
      'Dieser Menüpunkt gehört zu keinem bekannten Bereich, darum gibt es keinen Katalog-Wert dafür.');
  }
  if (isFieldPinned(data as { ownedFields?: string[] }, field)) {
    throw new HttpsError('failed-precondition',
      'Dieses Feld ist fixiert — löse die Fixierung zuerst.');
  }

  const from = (data[field as keyof MenuItemModel] as string | undefined) ?? '';
  const to = spec[field];
  if (from === to) {
    throw new HttpsError('failed-precondition',
      'Der Katalog-Wert entspricht bereits dem aktuellen Wert — es gibt nichts zu übernehmen.');
  }

  const at = getTodayStr(DateFormat.StoreDateTime);
  const block = blockOwnersOfMenuKey(catalogue, name)[0] ?? '';
  return {
    writes: [
      { ref, data: { [field]: to }, merge: true },
      ...eventWrites(db, tenantId, uid, at, [{ block, op: 'catalogue-apply' as const, docId, name, field, from, to }]),
    ],
    preview: {
      entries: [{
        kind: 'field-overwritten', subject: name, field, from, to,
        consequenceKey: 'field_overwritten',
        consequence: 'Dieses Feld wird auf den Katalog-Wert zurückgesetzt.',
      }],
      alsoEnabled: [], withheld: [],
    },
  };
}

/**
 * VERB `pinField`/`unpinField` — deliberately taking over (or releasing) one structural field
 * of one menu document (D-BB-16). Never touches the value itself, only `ownedFields`; a call
 * that would not change the pin state writes nothing (idempotent, no audit noise).
 *
 * Takes `catalogue` — not to compare against a catalogue value (pinning is a statement about
 * who owns this ONE document going forward), but to resolve `FeatureEvent.block` the same way
 * every other verb does: a catalogue BLOCK id, never the raw `docId`. `blockOwnersOfMenuKey`
 * (ANY owner, never the single-owner `blockOfMenuKey`) because a shared parent like `aoc-menu`
 * is co-declared by several blocks; a row with no owner at all (a tenant-authored entry) falls
 * back to `''`.
 */
export async function planPinField(
  db: Firestore, catalogue: FeatureBlock[], tenantId: string, uid: string,
  docId: string, field: StructuralField, pin: boolean,
): Promise<VerbResult> {
  const ref = db.collection(MenuItemCollection).doc(docId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'Dieser Menüpunkt wurde nicht gefunden.');
  }
  const data = snap.data() as Partial<MenuItemModel>;
  const alreadyPinned = isFieldPinned(data as { ownedFields?: string[] }, field);
  if (pin === alreadyPinned) {
    return { writes: [], preview: emptyPreview() };
  }

  const ownedFields = pin ? withPin(data.ownedFields, field) : withoutPin(data.ownedFields, field);
  const at = getTodayStr(DateFormat.StoreDateTime);
  const name = data.name ?? docId;
  const block = blockOwnersOfMenuKey(catalogue, name)[0] ?? '';
  return {
    writes: [
      { ref, data: { ownedFields }, merge: true },
      ...eventWrites(db, tenantId, uid, at, [
        { block, op: (pin ? 'pin' : 'unpin') as const, docId, name, field },
      ]),
    ],
    preview: {
      entries: [{
        kind: pin ? 'field-pinned' : 'field-unpinned', subject: name, field,
        consequenceKey: pin ? 'field_pinned' : 'field_unpinned',
        consequence: pin
          ? 'Dieses Feld wird ab jetzt von euch selbst gepflegt und nicht mehr vom Katalog überschrieben.'
          : 'Dieses Feld wird wieder vom Katalog gepflegt.',
      }],
      alsoEnabled: [], withheld: [],
    },
  };
}

/**
 * The paid-option fence (plan 2 Task 7). A `stripe` tenant may only ENABLE a paid option it has
 * subscribed to (`subscriptions/{t}.options`); `exempt` tenants and tenants without a subscription doc
 * are not fenced. Disabling is always allowed. Throws failed-precondition 'option-not-subscribed'.
 */
async function assertPaidOptionsSubscribed(
  db: Firestore, catalogue: FeatureBlock[], tenantId: string, blockId: string, optionBlocksMap: Record<string, readonly string[]>,
): Promise<void> {
  const sub = (await db.collection(SubscriptionCollection).doc(tenantId).get()).data();
  if (sub?.['billing'] !== 'stripe') return;
  const configSnap = await db.collection(AppConfigCollection).doc(tenantId).get();
  const current = effectiveEnabled(configSnap.data(), catalogue);
  const ids = paidOptionChanges(current, resolveWithDeps(catalogue, [blockId]),
    (sub['options'] as string[] | undefined) ?? [], optionBlocksMap);
  if (ids.length > 0) {
    throw new HttpsError('failed-precondition',
      `${CF_NAME}: option-not-subscribed (${ids.join(', ')})`, { reason: 'option-not-subscribed', ids });
  }
}

/**
 * The other half of the fence (ruling P8): a `stripe` tenant may not switch off, in the picker, a block that
 * belongs to an option it is subscribed to — the option would stay billed. Stopping a paid option is the Abo
 * section's job (`setSubscriptionOptions`, which disables through `applySelection` and is not fenced). A
 * disable never cascades (`planDisableBlock` refuses while a holder runs), so only the block itself counts.
 * Throws failed-precondition 'option-subscribed'.
 */
async function assertNotSubscribedOptionBlock(
  db: Firestore, tenantId: string, blockId: string, optionBlocksMap: Record<string, readonly string[]>,
): Promise<void> {
  const sub = (await db.collection(SubscriptionCollection).doc(tenantId).get()).data();
  if (sub?.['billing'] !== 'stripe') return;
  const subscribed = (sub['options'] as string[] | undefined) ?? [];
  const ids = subscribed.filter(option =>
    Object.prototype.hasOwnProperty.call(optionBlocksMap, option) && optionBlocksMap[option].includes(blockId));
  if (ids.length > 0) {
    throw new HttpsError('failed-precondition',
      `${CF_NAME}: option-subscribed (${ids.join(', ')})`, { reason: 'option-subscribed', ids });
  }
}

/** Every menu key of a block's tree — "all rows ticked", the default of a plain enable. */
function allMenuKeys(specs: MenuSpec[]): string[] {
  return specs.flatMap(s => [s.key, ...allMenuKeys(s.children ?? [])]);
}

/**
 * Server core without the caller's authorisation (the callers authorise): switch `enable` blocks on (all menu
 * rows, dependencies via `planEnableBlock`/`planSelection`) and `disable` blocks off, committing each step.
 * Disables run first so a refusal (a running block still depends on it) throws before anything is enabled.
 * Ids that are not catalogue blocks are skipped. Returns the block ids rollout withheld on the enables (reported,
 * never written). The paid-option fence is NOT applied here — the caller
 * (`setSubscriptionOptions`) has just made the subscription the authority.
 */
export async function applySelection(
  db: Firestore, catalogue: FeatureBlock[], tenantId: string, actor: string,
  change: { enable: string[]; disable: string[] },
): Promise<{ withheld: string[] }> {
  const known = new Set(catalogue.map(b => b.id));
  const rollouts = (await db.collection(FeatureRolloutCollection).get())
    .docs.map(d => ({ okey: d.id, ...d.data() }) as FeatureRollout);
  for (const id of change.disable.filter(i => known.has(i))) {
    await commitChunked(db, (await planDisableBlock(db, catalogue, tenantId, actor, id)).writes);
  }
  const withheld = new Set<string>();
  for (const id of change.enable.filter(i => known.has(i))) {
    const block = catalogue.find(b => b.id === id) as FeatureBlock;
    const result = await planEnableBlock(db, catalogue, rollouts, tenantId, actor, id, allMenuKeys(block.menu));
    result.preview.withheld.forEach(w => withheld.add(w.id));
    await commitChunked(db, result.writes);
  }
  return { withheld: [...withheld] };
}

// ────────────────────────────────────────────────────────────────────────────────────
// The single server-side write path for a tenant's feature selection (D-BB-9).
//
// Takes `catalogue: FeatureBlock[]` as an explicit parameter rather than importing it,
// because the catalogue used to be one array (`FEATURE_CATALOGUE` in `@okr/tenant-feature`)
// that also named feature libs via lazy `loadComponent` imports AND eagerly imported
// `isAdminGuard`/`isAuthenticatedGuard` from `@okr/auth-feature` to populate `canActivate`.
// `@okr/auth-feature` imports `@angular/core` (`inject`) and `@okr/shared-feature`'s
// `AppStore` (an NgRx Signal Store) — confirmed empirically (twice) that importing that
// combined array here grew `dist/apps/functions/main.cjs` from 3.9MB to 15MB and shipped
// live `@angular/core` symbols into the Node runtime.
//
// RESOLVED (task 8b, repo owner ruling 2026-08-02): the catalogue is split by
// Angular-dependence. Pure metadata (id, dependsOn, bundle, menu specs, seed specs — zero
// Angular imports) lives in `@okr/tenant-util`'s `FEATURE_BLOCKS`, which this app CAN
// import and does — see `./index.ts`, which wires
// `createApplyFeatureSelection(FEATURE_BLOCKS)`. The Angular route table (`canActivate`
// guards, `loadComponent`) lives in `@okr/tenant-routes`'s `FEATURE_ROUTES`, joined to
// `FEATURE_BLOCKS` by block `id`; `feature-catalogue.sync.spec.ts` in that lib fails CI if
// the two ever drift apart. The verb planners never call a block's `.routes()`, so the
// metadata-only array is sufficient for everything this file does.
//
// ONE VERB PER CALL (spec §19, D-BB-7c). The callable used to take a desired STATE — the
// full set of ticked blocks — and reconcile the world against it; a checkbox nobody touched
// then read as "remove". It now takes one `FeatureIntent` and dispatches to the matching
// planner, which returns `{ writes, preview }` without committing anything. A dry run and a
// real run of the SAME intent therefore produce the identical `preview` — the confirmation
// dialog and the outcome are one object — and only `dryRun` decides whether `commitChunked`
// ever runs.
// ────────────────────────────────────────────────────────────────────────────────────
export function createApplyFeatureSelection(
  catalogue: FeatureBlock[], optionBlocksMap: Record<string, readonly string[]> = ADD_ON_BLOCKS,
) {
  return onSecureCall(
    CF_NAME,
    { region: REGION, enforceAppCheck: true, cors: true },
    async (request: CallableRequest): Promise<ApplyFeatureResponse> => {
      checkAppCheckToken(request, CF_NAME);
      checkAuthentication(request, CF_NAME);

      const tenantId = request.data?.tenantId;
      if (typeof tenantId !== 'string' || tenantId.trim() === '') {
        throw new HttpsError('invalid-argument', 'applyFeatureSelection requires a tenantId.');
      }

      const db = getFirestore();
      // `checkAuthentication` above throws if `request.auth` is missing, but that is an
      // external call TS cannot use to narrow `request.auth` here — the `?? ''` fallback
      // it would otherwise take is a trap: `db.collection(...).doc('')` throws a raw
      // Firestore INVALID_ARGUMENT instead of the intended `unauthenticated`, so if the
      // guard above is ever loosened this fails with a confusing `internal` error
      // instead of the correct one. Fail loudly and explicitly instead of coalescing.
      const uid = request.auth?.uid;
      if (!uid) {
        throw new HttpsError('unauthenticated', 'applyFeatureSelection requires an authenticated caller.');
      }

      // --- authorisation: admin OF this tenant, not admin of some other tenant ------
      // v1 scope only — no cross-tenant/operator branch (no operator role exists yet).
      // Deliberately NOT `checkAdminRole` (@okr/shared-util-functions): that helper checks
      // `roles.admin` globally (plus a legacy custom-claim bypass) but has no notion of
      // WHICH tenant the caller administers — reusing it here would let any admin of any
      // tenant apply a feature selection to every other tenant. One read of the caller's
      // own `users/{uid}` doc gets both the role and the tenant membership in one shot.
      const userSnap = await db.collection(UserCollection).doc(uid).get();
      if (!userSnap.exists) {
        throw new HttpsError('permission-denied', 'No user document for the caller.');
      }
      const roles = (userSnap.data()?.['roles'] ?? {}) as Record<string, boolean>;
      if (roles['admin'] !== true) {
        throw new HttpsError('permission-denied',
          'Nur Administratoren können die Feature-Auswahl ändern.');
      }
      const callerTenants: string[] = userSnap.data()?.['tenants'] ?? [];
      if (!callerTenants.includes(tenantId)) {
        throw new HttpsError('permission-denied', 'Caller does not belong to this tenant.');
      }

      // --- dispatch ------------------------------------------------------------------
      const intent = request.data?.intent as FeatureIntent | undefined;
      if (!intent || typeof intent.verb !== 'string') {
        throw new HttpsError('invalid-argument', `${CF_NAME} requires an intent.`);
      }
      // Strictly `=== true`, same rule the old flag had: a typo'd `dryRun` must fail towards
      // "really write" being an explicit act, never turn a real save into a silent no-op.
      const dryRun = request.data?.dryRun === true;

      const rollouts = (await db.collection(FeatureRolloutCollection).get())
        .docs.map(d => ({ okey: d.id, ...d.data() }) as FeatureRollout);

      const requireField = (value: unknown): StructuralField => {
        if (typeof value !== 'string' || !(STRUCTURAL_FIELDS as readonly string[]).includes(value)) {
          throw new HttpsError('invalid-argument',
            `${CF_NAME}: field must be one of ${STRUCTURAL_FIELDS.join(', ')}.`);
        }
        return value as StructuralField;
      };

      let result: VerbResult;
      switch (intent.verb) {
        case 'enableBlock':
          await assertPaidOptionsSubscribed(db, catalogue, tenantId, intent.blockId, optionBlocksMap);
          result = await planEnableBlock(db, catalogue, rollouts, tenantId, uid,
            intent.blockId, Array.isArray(intent.menuKeys) ? intent.menuKeys : []);
          break;
        case 'disableBlock':
          await assertNotSubscribedOptionBlock(db, tenantId, intent.blockId, optionBlocksMap);
          result = await planDisableBlock(db, catalogue, tenantId, uid, intent.blockId);
          break;
        case 'addMenuRows':
          result = await planAddMenuRows(db, catalogue, tenantId, uid,
            Array.isArray(intent.keys) ? intent.keys : []);
          break;
        case 'applyCatalogueValue':
          result = await planApplyCatalogueValue(db, catalogue, tenantId, uid,
            intent.docId, requireField(intent.field));
          break;
        case 'pinField':
          result = await planPinField(db, catalogue, tenantId, uid, intent.docId, requireField(intent.field), true);
          break;
        case 'unpinField':
          result = await planPinField(db, catalogue, tenantId, uid, intent.docId, requireField(intent.field), false);
          break;
        case 'setupBooks':
          result = await planSetupBooks(db, tenantId, intent.books);
          break;
        default:
          throw new HttpsError('invalid-argument', `${CF_NAME}: unknown verb.`);
      }

      if (dryRun) {
        logger.info(`${CF_NAME}: DRY RUN tenant=${tenantId} verb=${intent.verb} ` +
          `entries=${result.preview.entries.length}`);
        return { preview: result.preview, applied: false };
      }
      // Chunked because a single `enableBlock` on a large block can exceed Firestore's
      // 500-op batch limit. Every verb's writes are idempotent — menu ops are re-planned
      // from live state on the next call and the config write converges — so a retry after
      // a partial commit lands on the same end state.
      await commitChunked(db, result.writes);
      logger.info(`${CF_NAME}: tenant=${tenantId} verb=${intent.verb} writes=${result.writes.length}`);
      return { preview: result.preview, applied: true };
    },
  );
}
