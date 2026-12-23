import type { RoleName } from '@okr/shared-models';

/** Rollout stage of a block. `disabled` is the kill-switch. */
export type Availability = 'ga' | 'beta' | 'internal' | 'disabled';

export type BundleId =
  | 'core' | 'members' | 'events' | 'finance'
  | 'documents' | 'communication' | 'games' | 'instruments' | 'special';

/**
 * One node of a block's default menu subtree.
 *
 * `key` and `name` MUST be identical — this is not enforced by the type, only by
 * `feature-blocks.spec.ts`'s "every MenuSpec has key === name" test, so treat it as load-
 * bearing anyway. `key` is the `menuItems` Firestore doc id (what `blockOfMenuKey` in
 * `feature-routes.util.ts` matches against); `name` is the lookup field `MenuService.read`
 * actually resolves a rendered menu node by (`findByKey(..., 'name')`). The two fields exist
 * separately because `MenuItemModel` (the Firestore doc shape) has both — but the strings a
 * rendered tree passes around (`MenuItemModel.menuItems: string[]`, what `menu.ts` binds
 * `[menuName]` to) are always `name`s, never `key`s. `blockOfMenuKey` only works — i.e. the
 * feature-block visibility filter only works — because every spec keeps them equal. Give
 * `key` and `name` different values and the item silently misclassifies as tenant-authored
 * and always renders, even when its owning block is off.
 */
/** The part of a menu spec that runtime code needs to find a key's owning blocks. */
export interface MenuKeyNode {
  key: string;
  children?: MenuKeyNode[];
}

/**
 * What runtime code (routes, menu, dashboard, FeatureStore) reads of a block. `FeatureBlock`
 * satisfies it, and so does the generated `FEATURE_INDEX`, which the app loads at startup instead
 * of the full `FEATURE_BLOCKS` (labels, seed data, menu row definitions).
 */
export interface FeatureBlockSummary {
  id: string;
  core?: boolean;
  defaultAvailability: Availability;
  dependsOn: readonly string[];
  menu: readonly MenuKeyNode[];
}

export interface MenuSpec {
  key: string;
  name: string;
  url: string;
  /**
   * `'browse'` opens an EXTERNAL url in the system browser (`MenuStore`'s own `case 'browse'`,
   * via `@capacitor/browser`), expanding `@VERSION@`/`@REPO_URL@` on the way — the release-notes
   * row is the live example. `'divider'` renders no target at all — `Menu`'s own `@case('divider')` draws a labelled
   * `ion-item-divider` when `label` is set and a hairline separator when it is not. It is here
   * so purely presentational live docs (`divider_empty`) can be catalogued like any other row
   * instead of staying invisible to `/tenant/features`; `feature-routes.util.ts` ignores it, as
   * it does every non-`navigate` action. `'books'` is the books switcher inside «Buchhaltung»
   * (spec 1.100 §4.2): `Menu` renders it as a segment over `SelectedBooks.available()`, only when
   * the tenant keeps several sets of books; it has no url.
   */
  action: 'navigate' | 'sub' | 'context' | 'call' | 'toggle' | 'divider' | 'browse' | 'books';
  roleNeeded: RoleName;
  /** Presentational defaults — used on create, never rewritten on an existing doc (D-BB-7). */
  icon: string;
  label: string;
  /**
   * `action: 'toggle'` only — the icon and label shown while the toggle is ACTIVE
   * (`Menu.effectiveIcon` / `MenuStore.translatedMenuLabel`). Omitted elsewhere; a toggle
   * without them silently renders its base icon/label in both states.
   */
  iconAlt?: string;
  labelAlt?: string;
  /**
   * Key of a companion row this row belongs next to (owner ruling 2026-12-18: «Strecke aufzeichnen» goes with
   * the Logbuch). When the picker plans this row for a tenant whose own menus already list the companion, the
   * row lands right after it in that menu instead of under its declared parent (`planCompanionPlacement`,
   * menu-companion.util.ts). Without the companion the declared place applies. The picker never moves a row
   * the tenant already has.
   */
  goesWith?: string;
  children?: MenuSpec[];
}

/** A Firestore doc this block seeds if absent (category lists, CMS pages). */
export interface SeedSpec {
  collection: string;
  okey: string;
  data: Record<string, unknown>;
}

/**
 * A feature block's pure METADATA — id, dependsOn, bundle, menu specs, seed specs. Zero
 * Angular imports by construction (every field here is plain data), so this type and its
 * instances (`FEATURE_BLOCKS` in `feature-blocks.ts`) are safe for `apps/functions` to
 * import directly.
 *
 * The Angular ROUTE table (`canActivate` guards, `loadComponent`) is deliberately NOT a
 * field here — it lives in `@okr/tenant-routes`'s `BlockRoutes`/`FEATURE_ROUTES`, joined
 * to this type by `id`. Blocks eagerly import `isAdminGuard`/`isAuthenticatedGuard` from
 * `@okr/auth-feature` to populate `canActivate`, and `@okr/auth-feature` pulls in
 * `@angular/core` + an NgRx Signal Store — verified (twice) to grow
 * `dist/apps/functions/main.cjs` from 3.9MB to 15MB and ship live `@angular/core` symbols
 * into the Node runtime if the two are kept together. See
 * `libs/tenant/routes/src/lib/feature-catalogue.sync.spec.ts` for the test that keeps the
 * two halves from drifting apart. (`@okr/tenant-routes` was split out of `@okr/tenant-feature`
 * in a later round specifically because blocks importing `aoc-feature`/`calendar-calevent-feature`
 * for their route fragments created circular library dependencies back through
 * `cms-menu-feature`, which those libs use for their own admin screens — see
 * `feature.store.ts`'s doc comment.)
 */
export interface FeatureBlock {
  /** STABLE, immutable — becomes a SKU key (D-BB-5). Never rename. */
  id: string;
  bundle: BundleId;
  label: string;
  icon: string;
  /** true ⇒ always on, never pickable. */
  core?: boolean;
  /** Used when no rollout doc exists (D-BB-10). */
  defaultAvailability: Availability;
  dependsOn: string[];
  menu: MenuSpec[];
  seed?: SeedSpec[];
  /** Collections this block owns — feeds retention + audit. */
  collections: string[];
  /**
   * i18n key of a caveat the tenant must see. Set it when enabling the block carries an
   * obligation we do NOT take on for them — a third-party licence, a cost, a legal
   * precondition. `/tenant/features` shows it under the block and repeats it in a
   * confirmation when the block is switched ON. Switching off never asks.
   */
  remarks?: string;
  /**
   * true ⇒ a tenant's first feature save switches this block on (with its `dependsOn`). A tenant
   * admin may still switch it off afterwards.
   */
  defaultOn?: boolean;
}

/** Per-block rollout document, `feature-rollout/{blockId}`. */
export interface FeatureRollout {
  okey: string;
  availability: Availability;
  allowTenants: string[];
  denyTenants: string[];
  reason: string;
  updatedAt: string;
  updatedBy: string;
}
