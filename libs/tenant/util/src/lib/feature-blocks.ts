import type { BundleId, FeatureBlock, MenuSpec } from './feature-catalogue.types';

/**
 * Bundle catalogue — pure presentational grouping data for the feature picker UI (id,
 * i18n label key, icon). Lives here rather than in `@okr/tenant-routes` for the same
 * reason `FEATURE_BLOCKS` below does: it is plain data with zero Angular imports, so
 * anything that only needs bundle metadata (a Cloud Function report, the picker's util
 * layer) can depend on `@okr/tenant-util` alone.
 */
// Keys are scoped to `@okr/tenant-util`'s own i18n scope (`libs/tenant/util/src/i18n/de.json`,
// synced to `assets/i18n/tenant/util/`) — the PFX MUST be 'tenant/util.', matching the lib's
// full physical path, not a bare 'tenant.'/'bundle.'/'feature.' prefix (that 404s silently;
// see `feature-picker-i18n.ts` and `libs/security/audit/util`'s `PFX` for the verified
// pattern this mirrors).
export const FEATURE_BUNDLES: { id: BundleId; label: string; icon: string }[] = [
  { id: 'core',          label: '@tenant/util.bundle.core.label',          icon: 'settings' },
  { id: 'members',       label: '@tenant/util.bundle.members.label',       icon: 'people' },
  { id: 'events',        label: '@tenant/util.bundle.events.label',        icon: 'calendar' },
  { id: 'finance',       label: '@tenant/util.bundle.finance.label',       icon: 'cash' },
  { id: 'documents',     label: '@tenant/util.bundle.documents.label',     icon: 'documents' },
  { id: 'communication', label: '@tenant/util.bundle.communication.label', icon: 'chatbubbles' },
  { id: 'games',         label: '@tenant/util.bundle.games.label',         icon: 'play' },
  { id: 'instruments',   label: '@tenant/util.bundle.instruments.label',   icon: 'calculator' },
  { id: 'special',       label: '@tenant/util.bundle.special.label',       icon: 'star' },
];

/**
 * `cms-menu` and `aoc-menu` are live, genuinely SHARED parent `menuItems` docs (verified
 * against Firestore, task 12 review round 2) — `cms-menu`'s own `children[]` lists entries
 * owned by `cms`, `category`, `geo`, AND several not-yet-catalogued domains (document,
 * forms, esign, pdf-template, …); `aoc-menu`'s lists entries owned by `aoc`, `user`,
 * `security`, AND two not-yet-catalogued domains (activity, mobility — see the TODO on the
 * `aoc` block below). EVERY block that owns one of their children redeclares the SAME
 * parent node (identical url/action/roleNeeded/icon/label, verbatim off the live doc —
 * only `children` differs per block). This is not duplication-by-accident: it is the
 * documented "shared parent" pattern `planMenuOpsForBlocks`
 * (`apps/functions/src/tenant/apply-feature-selection.ts`, "BUG 1 FIX") exists specifically
 * to fold into ONE Firestore write, and `feature-catalogue.completeness.spec.ts` has a
 * dedicated test asserting every re-declaration of a shared key is field-identical (so a
 * genuine conflicting redeclaration is still caught, just not a deliberate, consistent one).
 *
 * Before this (task 12 review round 2), every child below was catalogued as its own
 * top-level `MenuSpec` — wrong on two counts: `apply-feature-selection.ts`'s
 * `rootNavKeys()`/`addKeys` only ever looks at a block's TOP-LEVEL specs, so each of these
 * would have been appended directly to a tenant's root nav (`menuItems/main_<tenantId>`)
 * instead of staying nested under `cms-menu`/`aoc-menu` where the live app actually renders
 * them — silently duplicating every one of these entries out of the submenu it actually
 * lives in, on the next `applyFeatureSelection` call for an existing tenant.
 */
/**
 * Target order of the `cms-menu` rows (spec 1.185 §4). The catalogue co-declares `cms-menu`
 * from several blocks, so the order cannot be read off one declaration; the migration (plan
 * task 6) writes it to the live doc and a spec pins this list to the set of declared children.
 */
export const CMS_MENU_ORDER: readonly string[] = [
  'sitemap', 'page-all', 'section-all', 'menu-all', 'forms-all', 'learning-rooms', 'cms-masterdata',
];

function cmsMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'cms-menu', name: 'cms-menu', url: '', action: 'sub',
    roleNeeded: 'contentAdmin', icon: 'news', label: '@main.cms.title', children,
  };
}

/**
 * `cms-masterdata` («Stammdaten») nests INSIDE `cms-menu` and holds the reference data a
 * content editor maintains rarely: categories, tags, icons, locations and the brand style guide.
 * Owned by `category`, `aoc` (tags), `cms` (icons, brand style guide) and `geo` (locations); always wrapped in `cmsMenuParent([...])`,
 * never declared top-level.
 */
function cmsMasterdataParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'cms-masterdata', name: 'cms-masterdata', url: '', action: 'sub',
    roleNeeded: 'contentAdmin', icon: 'database', label: '@item.cms-masterdata', children,
  };
}

/**
 * `docs-menu` («Dokumente») is a root-level accordion for file handling, split out of
 * `cms-menu` (spec 1.185). Shared parent, same pattern as `cmsMenuParent`: owned by `document`
 * (document-all, folder-all), `pdf-template` (templates), `esign` (esign) and `contracts`
 * (contract-all, contract-my).
 */
function docsMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'docs-menu', name: 'docs-menu', url: '', action: 'sub',
    roleNeeded: 'contentAdmin', icon: 'documents', label: '@item.docs-menu', children,
  };
}

function aocMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'aoc-menu', name: 'aoc-menu', url: '', action: 'sub',
    roleNeeded: 'admin', icon: 'admin', label: '@item.aoc-menu', children,
  };
}

/**
 * `subjects-menu` is a third live, genuinely SHARED parent `menuItems` doc (verified against
 * Firestore, task 13), same pattern as `cmsMenuParent`/`aocMenuParent` above: its live
 * children split across TWO domains in this bundle — `person-contacts`, `org-all`,
 * `addresses`, `group-all` belong to `subject`; `personal-rel-all`, `workrel-all`,
 * `responsibility-all` belong to `relationship`. Each owning block redeclares this SAME
 * parent node with only its own slice of children (task 13).
 */
function subjectsMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'subjects-menu', name: 'subjects-menu', url: '', action: 'sub',
    roleNeeded: 'privileged', icon: 'help-circle', label: '@item.subjects-menu', children,
  };
}

/**
 * `resource-menu` WAS a fourth shared parent (tasks 13/14): its live children span two
 * domains — `resource-all`, `rboat-all`, `lockers-all`, `keys-all`, `boats-club`,
 * `boats-private` (`resource`) plus `ownerships-all`, `reservation-all`, `transfer-all`
 * (routes owned by `relationship`). As of 2026-08-24 all nine are declared by `resource`
 * ALONE, so this helper now has exactly ONE caller and the key has exactly ONE owner.
 *
 * That change is the fix for a real bug: `MenuStore.isVisible` resolves visibility to "ANY
 * owning block effective", so while `relationship` co-declared this parent, a tenant with
 * `resource` switched OFF and `relationship` ON still rendered the entire Ressourcen
 * accordion (observed on `elab`). The shared-parent pattern is correct for a parent whose
 * children genuinely belong to independently-switchable blocks (`cms-menu`, `aoc-menu`,
 * `subjects-menu`); it is wrong for a parent that IS the block. Kept as a function for
 * symmetry with its three siblings and so a second owner can be re-introduced deliberately.
 *
 * Task 13 fix round 1 TODO (now acted on, task 14): `resource` needs `dependsOn:
 * ['relationship']`, not just this shared parent — verified live, `boats-club`
 * (`/ownership/scsBoats/c-ownership`), `boats-private` (`/ownership/privateBoats/c-ownership`),
 * `keys-all` (`/ownership/keys/c-keys`), `lockers-all` (`/ownership/lockers/c-lockers`) all
 * navigate into routes `relationship` owns (`ownership`), even though their own docs sit
 * under `resource-menu`, not `relationship`'s `resource-menu` slice. `bh_res`
 * (`/reservation/r_scs_default/c-reservations`) turned out NOT to be a child of
 * `resource-menu` at all (verified task 14: it is a child of the scs-only tenant-bespoke
 * `clubareal-menu`) — see the exclusion note on the `resource` block below.
 */
/**
 * The «Tools» accordion (owner ruling 2026-11-02): one main-menu row for small helpers instead
 * of one row each. Owned by `instruments` (Rechner, Lupe, Übersetzer), `file-transfer` (Datei-Transfer)
 * and `vault` (Tresor) — same shared-parent pattern as `cmsMenuParent`: every owner re-declares it
 * field-identically, it renders as soon as ANY owner is effective, and `rootNavKeys` attaches
 * only the parent to `main_<tenantId>`.
 */
function toolsMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'tools-menu', name: 'tools-menu', url: '', action: 'sub',
    roleNeeded: 'registered', icon: 'hammer', label: '@item.tools-menu', children,
  };
}

/**
 * «Kommunikation» (owner ruling 2026-12-12): one main-menu accordion for the communication blocks instead
 * of rows spread over the root, «Mitglieder» and «Tools». A SHARED parent, same pattern as `cmsMenuParent`:
 * its children belong to five independently switchable blocks — `mailing` (Versandinformationen),
 * `newsletter`, `uhu`, `marketplace`, `news-center` (Nachrichten) and `congrats` (Glückwünsche) — each redeclaring this node
 * field-identically with only its own slice. It renders as soon as ANY owner is effective, and
 * `MenuStore.isVisible` hides it when none of its children is visible. `rootNavKeys` attaches only the
 * parent to `main_<tenantId>`; `nestedMenuKeys` keeps a picker save from re-appending the rows to the root.
 * `social-feed` belongs here as well, but has no page and no route yet, hence no row.
 */
function commMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'comm-menu', name: 'comm-menu', url: '', action: 'sub',
    roleNeeded: 'registered', icon: 'chatbubbles', label: '@item.comm-menu', children,
  };
}

/**
 * Target order of the `comm-menu` rows. The catalogue co-declares `comm-menu` from five blocks; a fresh
 * seed appends the children in `FEATURE_BLOCKS` order (which lists the five owners in this order), and
 * `scripts/migrate-comm-menu.mjs` writes it to the live doc. A spec pins this list to the declared children.
 */
export const COMM_MENU_ORDER: readonly string[] = [
  'mailing-all', 'newsletter-all',
  'uhu', 'uhu-requests', 'uhu-library', 'uhu-moderation',
  'marketplace', 'marketplace-mine',
  'news-center',
  'congrats', 'congrats-authored', 'congrats-templates',
];

/**
 * «Reisen» (owner ruling 2026-12-18): one main-menu accordion for the travel blocks instead of four rows on
 * the root. A SHARED parent, same pattern as `commMenuParent`: its children belong to five independently
 * switchable blocks — `diary` (Tagebuch), `journal` (Reisetagebuch), `tracker` (Strecken aufzeichnen),
 * `mobility` (Flight Tracker) and, since 2026-12-21, `weather` (Wetter) — each redeclaring this node field-identically with only its own slice. It
 * renders as soon as ANY owner is effective, and `MenuStore.isVisible` hides it when none of its children is
 * visible (Flight Tracker alone stays `contentAdmin`). `rootNavKeys` attaches only the parent to
 * `main_<tenantId>`; `nestedMenuKeys` keeps a picker save from re-appending the rows to the root.
 */
function travelMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'travel-menu', name: 'travel-menu', url: '', action: 'sub',
    roleNeeded: 'registered', icon: 'airplane', label: '@item.travel-menu', children,
  };
}

/**
 * Target order of the `travel-menu` rows. A fresh seed appends the children in `FEATURE_BLOCKS` order
 * (tracker, mobility, diary, journal); `scripts/migrate-travel-menu.mjs` writes this order to the live doc.
 * A spec pins this list to the declared children.
 */
export const TRAVEL_MENU_ORDER: readonly string[] = ['diary', 'journal', 'trip-tracker', 'flighttracker', 'weather'];

function resourceMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'resource-menu', name: 'resource-menu', url: '', action: 'sub',
    roleNeeded: 'resourceAdmin', icon: 'help-circle', label: '@item.resource-menu', children,
  };
}

/**
 * `accounting-menu` was declared inline on `finance` (task 12-era) because at the time no
 * second block owned any of its children — see the note on the `finance` block. That premise
 * changed with `member-fee`: the member-fee screen READS memberships (`relationship`) and
 * WRITES invoices (`finance`), so it gets its own block with `dependsOn: ['relationship',
 * 'finance']`, and its one menu row nests under this SAME shared parent, same pattern as
 * `cmsMenuParent`/`aocMenuParent`/`subjectsMenuParent` above. `finance` keeps owning the
 * parent's full live children list; `member-fee` passes only its own row.
 */
/**
 * `finance-menu` («Finanzen», a live root child of `main_scs`, `action: sub`, `roleNeeded: registered`,
 * label `@main.finance.title`; its own name/url/label carry no tenant key). A SHARED parent since the
 * finance split (2026-11-10): its catalogued children belong to `expense` (Spesen) and `cost-accounting`
 * (Meine Kostenstellen), each redeclaring this node with its own slice, same pattern as `cmsMenuParent`.
 * `finance` declares it too, with NO catalogued child: its own rows under «Finanzen» are the tenant-bespoke
 * ones (scs: `invoice-my`, `f_fees`, `f_pay`, `f_gss`, `f_versicherung`, `finance-docs`), which have no
 * owner and are never catalogued. Declaring the parent keeps the accordion for a Buchhaltung-only tenant;
 * `MenuStore.isVisible` hides a `sub` none of whose children is visible, so a tenant with no row under it
 * sees no empty accordion. Children are APPENDED, never replaced (`planMenuOps`).
 */
function financeMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'finance-menu', name: 'finance-menu', url: '', action: 'sub',
    roleNeeded: 'registered', icon: 'help-circle', label: '@main.finance.title', children,
  };
}

/**
 * «Termine und Aufgaben» (owner ruling 2026-11-21, first on la21staefa): one main-menu accordion
 * for the calendar and to-do rows instead of four flat rows. A SHARED parent, same pattern as
 * `cmsMenuParent`: its children belong to four independently switchable blocks — `task`
 * (`task-all`, `task-my`), `relationship` (`invitation-all`), `absence` (`absence-all`) and `calevent`
 * (`my-calendar`, `calevent-all`) —
 * and each redeclares this node field-identically with only its own slice. `rootNavKeys`
 * attaches only the parent; `nestedMenuKeys` then stops a picker save from appending these
 * rows to the root again. `MenuStore.isVisible` hides the accordion when none of its children
 * is visible. On a fresh seed the children land in `FEATURE_BLOCKS` order (calevent, task,
 * relationship, absence); a tenant reorders them in the menu editor.
 */
function calendarTasksMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'calendar-tasks-menu', name: 'calendar-tasks-menu', url: '', action: 'sub',
    roleNeeded: 'registered', icon: 'calendar', label: '@item.calendar-tasks-menu', children,
  };
}

function accountingMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'accounting-menu', name: 'accounting-menu', url: '', action: 'sub',
    roleNeeded: 'treasurer', icon: 'money', label: '@item.accounting-menu', children,
  };
}

const calevent: FeatureBlock = {
  id: 'calevent',
  bundle: 'events',
  label: '@tenant/util.feature.calevent.label',
  icon: 'calendar',
  defaultAvailability: 'ga',
  // Restored (task 13): calevents reference a subject (organizer/attendee) — see the
  // `subject` block below, which the task 6 brief's original 'person' name was ruled (repo
  // owner, 2026-08-02) to be renamed to under the container-level granularity ruling.
  //
  // `document` added (task 16), by import evidence: `calevent-edit.modal.ts:12` and
  // `calevent-view.modal.ts:12` both render `DocumentsAccordion` from `@okr/content-document-feature`
  // — every event's attachments panel. Same reverse-edge class as the `pdf-template` edge
  // `finance` gained in task 15, which its own brief also did not anticipate.
  //
  // `chat` deliberately NOT declared (task 17): `calevent-list.ts:221,726` injects
  // `MatrixChatService` only to `sendMessage(roomId, message)` — announce an event into an
  // existing room. It renders no chat component, navigates to no chat screen, and needs no
  // menu doc `chat` owns. A pure data-access service call is not a `dependsOn` edge (the
  // service class ships in the bundle regardless). No block declares an edge to `chat` — see
  // that block for the full story, and `subject` for the menu-doc co-declaration that stands
  // in for the one edge that was briefly drawn (fix round 1).
  dependsOn: ['subject', 'document'],
  collections: ['calevents'],
  // Task 14: reconciled against every `calendar-calevent-feature` route in app.routes.ts. Only
  // `/yearlyevents` (`YearlyEvents`, same `calevents` collection, isPrivilegedGuard) was
  // missing from the route fragment in `@okr/tenant-routes` — added there.
  //
  // Fix round 1 (review, task 14) — CORRECTION: the original pass here claimed "No live
  // `menuItems` doc exists under any name containing 'yearlyevents'". That was FALSE, and
  // the query behind it was the wrong shape: it ran an exact-match `IN` filter for the
  // literal string `'yearlyevents'` (the route/nav name), which by construction cannot
  // match a differently-named doc — it never actually searched for "any name containing
  // yearlyevents". `menuItems/c-yearlyevents` DOES exist live (verified, all 16 tenants):
  // the context wrapper for `YearlyEvents`' own `:contextMenuName` route segment, `action:
  // context`, `roleNeeded: contentAdmin`, children `yearlyevent-add`/`yearlyevent-export`
  // (both `call`, generic, no tenant literal) — added below. There is still no live
  // top-level `navigate` doc for `/yearlyevents` itself (a different, and still accurate,
  // claim) — that part of the original comment was right; only the "no doc at all" framing
  // was wrong. Same false-negative risk applies to any other "verified no live doc" claim
  // in this codebase made via an exact-match query for the wrong string — worth an
  // independent recheck wherever it matters, not assumed safe by precedent.
  menu: [
    // Nested under «Termine und Aufgaben» since 2026-11-21 — see `calendarTasksMenuParent`.
    calendarTasksMenuParent([
      // «Mein Kalender» (2026-12-02): the personal calendar of every member. Was a scs-only row in
      // the hand-made `event-menu-scs`; catalogued so every calendar tenant gets it. Values match
      // the live doc (`menuItems/4hal0lhuo4bw3inbyqn8`), which becomes the shared doc.
      {
        key: 'my-calendar', name: 'my-calendar', url: '/calevent/my/c-calevents',
        action: 'navigate', roleNeeded: 'registered', icon: 'calendar', label: '@item.my-calendar',
      },
      {
        key: 'calevent-all', name: 'calevent-all', url: '/calevent/all/c-calevents',
        // Fix round 1: label corrected to the live value. Was '@main.calevent.all' (an i18n
        // key format that IS genuinely used elsewhere, e.g. `aoc-admin`'s live label really is
        // `@main.aoc.admin` — so this was an outlier on THIS doc, not evidence the format
        // itself is wrong). `label` is not a `STRUCTURAL_FIELD` (menu-seed.util.ts), so no
        // live doc was ever at risk — but a newly seeded tenant would have gotten the raw,
        // untranslated key as its menu label instead of live tenants' actual "Alle Termine".
        action: 'navigate', roleNeeded: 'eventAdmin', icon: 'calendar', label: '@item.calevent-all',
      },
    ]),
    // The top-level entry for `/yearlyevents`, which had no `navigate` doc at all — the route
    // and its `c-yearlyevents` context wrapper both existed, so the screen was reachable only by
    // typing the URL. `roleNeeded: privileged` is the catalogue default for the ROW only: since
    // R-8 (2026-09-07) the route carries no role guard (a p13 fork says `registered` and was
    // dead-ending on `isPrivilegedGuard`), so a tenant may lower it freely — the screen gates
    // its own actions. The list is the same `calevents` collection grouped by year. Wiring it
    // into a tenant's main menu stays a per-tenant decision (the `main_<tenant>` doc), exactly
    // as for `calevent-all`.
    {
      key: 'yearlyevent-all', name: 'yearlyevent-all', url: '/yearlyevents/all/c-yearlyevents',
      action: 'navigate', roleNeeded: 'privileged', icon: 'calendar-number', label: '@item.yearlyevent-all',
    },
    // Fix round 1 (review Critical 2) — was missing entirely, present since Task 5.
    // `calevent-all`'s own url ends in `/c-calevents`; verified live: `action: context`,
    // `roleNeeded: privileged`, children `[calevent-add, calevent-export-raw,
    // calevent-exportics, calevent-schedule, filter-toggle]`, all 16 tenants, all generic
    // (no tenant literal in any child's own fields).
    { key: 'c-calevents', name: 'c-calevents', url: '', action: 'context', roleNeeded: 'privileged', icon: 'help-circle', label: '', children: [
      { key: 'calevent-add', name: 'calevent-add', url: 'add', action: 'call', roleNeeded: 'registered', icon: 'add-circle', label: '@item.calevent-add' },
      { key: 'calevent-export-raw', name: 'calevent-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.calevent-export-raw' },
      { key: 'calevent-exportics', name: 'calevent-exportics', url: 'exportIcs', action: 'call', roleNeeded: 'registered', icon: 'calendar', label: '@item.calevent-exportics' },
      { key: 'calevent-sync', name: 'calevent-sync', url: 'sync', action: 'call', roleNeeded: 'registered', icon: 'calendar-number', label: '@item.calevent-sync' },
      // Spec 1.240: subscribe to an external ICS feed (the callable checks E6 itself). Icon `sync`: the icon set has
      // no `cloud-download` (checked live 2026-12-24).
      { key: 'calevent-subscribe-external', name: 'calevent-subscribe-external', url: 'subscribeExternal', action: 'call', roleNeeded: 'privileged', icon: 'sync', label: '@item.calevent-subscribe-external' },
      { key: 'calevent-schedule', name: 'calevent-schedule', url: 'schedule', action: 'call', roleNeeded: 'privileged', icon: 'calendar-number', label: '@main.schedule' },
      // Live-data quirk: TWO `menuItems` docs share `name: 'filter-toggle'` — an
      // `isArchived: true` one (`action: call`, `url: toggleFilter`, `roleNeeded:
      // registered`, icon `search`) and a live, non-archived one (autoid doc, `action:
      // toggle`, `url: toggleFilter`, `roleNeeded: registered`, icon `eye-on`) — same
      // ambiguous-duplicate-name shape as `resource-menu`/`resource-menu-scs` (see the
      // `resource` block). Rule 10 forbids cataloguing an `isArchived: true` doc (would
      // resurrect a retired menu), so this mirrors the ACTIVE, non-archived doc's fields,
      // not the archived one `c-calevents.menuItems` happens to also list by the same name.
      // Same class of generic reusable leaf as `divider_empty` (noted on the `aoc` block) —
      // kept here only because `c-calevents` itself references it.
      { key: 'filter-toggle', name: 'filter-toggle', url: 'toggleFilter', action: 'toggle', roleNeeded: 'registered', icon: 'eye-on', label: '@item.filter-toggle' },
      // Admin-only view switch that pulls archived events into the list. Archiving is this app's
      // delete, so an archived event is debris — three abandoned '4X-Dienstag' series sat
      // invisible for three months because nothing could show them. `admin`, not `contentAdmin`:
      // this is a forensic view, not an editing aid.
      { key: 'calevent-archived', name: 'calevent-archived', url: 'toggleArchived', action: 'toggle', roleNeeded: 'admin', icon: 'history', label: '@item.calevent-archived' },
      // 1.101 phase 2: maintenance checks moved here from the AOC; same admin-only divider in every domain.
      { key: 'maint-divider', name: 'maint-divider', url: '', action: 'divider', roleNeeded: 'admin', icon: 'help-circle', label: '@item.maint-divider' },
      { key: 'calevent-check-duplicates', name: 'calevent-check-duplicates', url: 'checkDuplicates', action: 'call', roleNeeded: 'admin', icon: 'copy', label: '@item.calevent-check-duplicates' },
    ] },
    // Fix round 1 (review Critical 1) — the `/yearlyevents/:listId/:contextMenuName` route
    // added above resolves its context menu to this doc; catalogued even though no
    // top-level `navigate` MenuSpec references it (there is none live), because the ROUTE
    // itself requires it. Verified live, all 16 tenants: `action: context`, `roleNeeded:
    // contentAdmin`, children `[yearlyevent-add, yearlyevent-export]`, both generic.
    { key: 'c-yearlyevents', name: 'c-yearlyevents', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'yearlyevent-add', name: 'yearlyevent-add', url: 'add', action: 'call', roleNeeded: 'eventAdmin', icon: 'add-circle', label: '@item.yearlyevent-add' },
      { key: 'yearlyevent-export', name: 'yearlyevent-export', url: 'exportRaw', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.yearlyevent-export' },
    ] },
  ],
};

/**
 * Training courses (spec 1.132) as a block of its own (owner decision 2026-11-19): a tenant that runs
 * no courses — la21staefa — must be able to leave «Kurse» and «Alle Kurse» out. Until then the rows
 * and the `/course/**` routes sat inside `calevent` (the calendar's context row) and `finance` (the
 * treasurer's overview under Buchhaltung), so every calendar tenant got them.
 *
 * Three CO-DECLARED parents carry the rows (same pattern as `cms-menu`/`aoc-menu`): `c-calevents`
 * (owned by `calevent`; this block adds only `calevent-courses`), `c-courses` (the course list's own
 * context menu) and `accounting-menu` (owned by `finance`; this block adds `courses-all`). A tenant
 * with courses but without `finance` therefore sees «Buchhaltung» holding only «Alle Kurse» — the
 * treasurer's overview, which needs no books. `dependsOn: ['calevent']`: a course is a series of
 * events in a group calendar. Existing course tenants get the block from
 * `scripts/migrate-course-block.mjs` BEFORE the release that carries this split, or their rows vanish.
 */
const course: FeatureBlock = {
  id: 'course',
  bundle: 'events',
  label: '@tenant/util.feature.course.label',
  icon: 'school',
  defaultAvailability: 'ga',
  dependsOn: ['calevent'],
  collections: ['courses'],
  menu: [
    { key: 'c-calevents', name: 'c-calevents', url: '', action: 'context', roleNeeded: 'privileged', icon: 'help-circle', label: '', children: [
      // Training courses (spec 1.132): opens `/course/<groupKey>/all/c-courses`. Group calendars only —
      // `CalEventList.excludedMenuNames` hides the row everywhere else. `registered`: courses are readable tenant-wide.
      { key: 'calevent-courses', name: 'calevent-courses', url: 'courses', action: 'call', roleNeeded: 'registered', icon: 'school', label: '@item.calevent-courses' },
    ] },
    // The course list's context menu (spec 1.132): route `/course/:groupKey/:listId/c-courses`. The wrapper and the
    // rows are `registered`; WHO sees the «…» button and the `add` row is decided in code (`CourseStore.canOpenMenu`,
    // `canAdd`: group admin / privileged), because that depends on the group, not on a role.
    { key: 'c-courses', name: 'c-courses', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'course-add', name: 'course-add', url: 'add', action: 'call', roleNeeded: 'registered', icon: 'add-circle', label: '@item.course-add' },
      { key: 'course-export-generic', name: 'course-export-generic', url: 'exportGeneric', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.course-export-generic' },
    ] },
    accountingMenuParent([
      // Training courses of ALL groups plus the yearly compensation totals (spec 1.132 §7.7): the treasurer's entry,
      // `groupKey = all` of the course list. The row sits under Buchhaltung because the overview is a
      // treasurer's view; it needs no books (`@BOOKS@`-free url), so it shows without them.
      { key: 'courses-all', name: 'courses-all', url: '/course/all/all/c-courses', action: 'navigate', roleNeeded: 'treasurer', icon: 'school', label: '@item.courses-all' },
    ]),
  ],
};

/**
 * Calendar sync (spec 1.244): Kring writes a member's calendar into an app-created Google calendar, one way.
 * `beta`: offered to the tenants of the `feature-rollout/calendarsync` doc only. `dependsOn: ['calevent']`.
 * `calendar-syncs` is written by the server only (`calendarSync` callable, push engine).
 *
 * Menu: one row in the calendar's context menu; this block is its only owner, so it hides with the block.
 */
const calendarSync: FeatureBlock = {
  id: 'calendarsync',
  bundle: 'events',
  label: '@tenant/util.feature.calendarsync.label',
  icon: 'sync',
  defaultAvailability: 'beta',
  dependsOn: ['calevent'],
  collections: ['calendar-syncs'],
  menu: [
    { key: 'c-calevents', name: 'c-calevents', url: '', action: 'context', roleNeeded: 'privileged', icon: 'help-circle', label: '', children: [
      { key: 'calevent-google-sync', name: 'calevent-google-sync', url: 'googleSync', action: 'call', roleNeeded: 'registered', icon: 'sync', label: '@item.calevent-google-sync' },
    ] },
  ],
};

const aoc: FeatureBlock = {
  id: 'aoc',
  bundle: 'core',
  label: '@tenant/util.feature.aoc.label',
  icon: 'admin',
  // `core: true` since spec 1.101 phase 5 (final review, controller ruling). After phase 5 the
  // AOC hub is the ONLY menu path to users, the privacy register/audit, system activities and the
  // feature picker itself — switching `aoc` off would strand an admin outside all of them. No
  // tenant had it off. Core = the picker shows no switch (`blockState` → 'core'), `effective()`
  // always includes it, and no profile names it. A rollout doc can still kill it (core bypasses
  // enablement, not rollout).
  core: true,
  defaultAvailability: 'ga',
  // `dependsOn` stays `[]` DELIBERATELY since it became core — same rule as on `cms` and
  // `avatar`: a `core: true` block must not name a non-core dependency (`vcard` is the one core
  // block that still does, holding `subject`/`relationship` on). The edge aoc had,
  // `document` (task 16, by import evidence: `aoc-hub.store.ts` uses
  // `documentValidations`/`getDocumentIndex` and reindexes the `docs` collection), would make
  // `document` permanently 'required' for every tenant — `planDisableBlock` and the picker count
  // core blocks as holders (`holdersOf`), while `effectiveFeatures` does NOT close core blocks
  // over their deps, so the stored config and the running set would disagree. The Datenqualität
  // hub keeps working without it: on a tenant with no `document` block the docs collection is
  // simply empty, so there is nothing to validate or reindex. (Task 16 also named the content
  // and orphaned-files stores; those screens have since moved to `page-integrity.store.ts` and
  // `document-orphans.store.ts`.)
  //
  // NO `task` EDGE, although `aoc-hub.store.ts:38` imports from `@okr/project-task-util`
  // (`getTaskIndex`, `taskValidations`). That lib is PURE FUNCTIONS — the Datenqualität hub
  // re-derives search indexes and validates documents for every collection in the tenant, so
  // it imports the util layer of a dozen domains the same way. No component crosses the
  // boundary, aoc navigates into no task screen, and no menu doc of task's is involved: the
  // "no edge" side of the settled dividing line, one step further from an edge than the
  // data-access-service case (`chat`/`finance` → `activity`, and `folder.service.ts`, whose
  // domain now sits inside the `document` block). Same for the `activity`
  // domain, whose screen the AOC hub links by URL (its `activity-all` row under `aoc-menu`
  // left the catalogue in spec 1.101 phase 5) — a URL is not an edge either.
  dependsOn: [],
  // Was `[]` with no justification (task 5); researched and corrected in task 18, in step with
  // the `tag` route added to this block's route fragment. `tags` (`TagCollection`,
  // `tag.model.ts:14`) is written ONLY by this domain — `aoc-tag.store.ts`
  // (create/update/delete) is the sole writer anywhere in `libs/` or `apps/`. (`websiteContent`
  // stood here too until «Website editieren» was retired on 2026-11-16, spec 1.153 Task 11.) `app.store.ts:173` READS `tags` as global
  // reference data, which does not make it shared: `collections` records OWNERSHIP (it feeds
  // the retention + audit pass), the same rule applied to `groups` on the `chat` block.
  //
  // Nothing else is aoc's, though this domain touches ~28 `*Collection` constants: every
  // other one is another block's, read (and in the repair screens, rewritten) by the admin
  // console. Listing them here would claim ownership of data governed elsewhere and would
  // double-count it in the retention pass.
  collections: ['tags'],
  // The task-12 TODO that stood here is fully RESOLVED — every live child of `aoc-menu` now
  // has a home. For the record, in the live doc's own child order as of BEFORE spec 1.101
  // phase 1 (pre-1.101 snapshot; `flighttracker` has since moved to the main menu) (`aoc-admin, aoc-auth,
  // aoc-content, aoc-data, aoc-statistics, user-all, aoc-sessions, aoc-chat,
  // aoc-account, aoc-doc, aoc-bexio, aoc-srv, activity-all, flighttracker, priv-register,
  // priv-audit, divider_empty`):
  //  - the `aoc-*` entries are this block's own, declared below (task 18 added
  //    sessions/chat/account/doc/bexio/srv, whose routes were also missing from
  //    `FEATURE_ROUTES` until now) — except `aoc-statistics`, `aoc-bexio` and `aoc-srv`, which
  //    were moved or deleted in spec 1.101 phase 3 (SRV to Mitglieder, Bexio contacts to
  //    Personen, Statistik deleted);
  //  - `user-all` → `user`; `priv-register`/`priv-audit` → `security`; `flighttracker` →
  //    `mobility` (task 14; since spec 1.101 phase 1 a main-menu row, no longer under `aoc-menu`); `activity-all` → `activity` (task 18) — each via `aocMenuParent`;
  //  - `divider_empty` IS catalogued now (declared last below, mirroring its position as the
  //    live doc's last child). It used to be excluded for a hard reason — its live `action` is
  //    `divider`, which was not a member of `MenuSpec['action']` — and that reason is gone:
  //    `divider` is now part of the union, because `Menu` has always rendered it (its own
  //    `@case('divider')`) and a row the app renders but the catalogue cannot express is a row
  //    `/tenant/features` can neither show nor repair. `fibu`/`budget` on the `finance` block
  //    stay excluded on their own, unrelated grounds (tenant-bespoke "tbd:" placeholders for
  //    unbuilt screens, `tenants: ['scs']`), not for the action type any more.
  //
  // `/aoc/email` (`AocEmail`) is reached through the «E-Mail-Ereignisse» hub card since spec 1.101
  // phase 5 (its `aoc-email` row is gone). `/aoc/gemini` (`AocGemini`, spec 1.231) is reached the same way, through the
  // «Gemini-Kosten» hub card, and has no menu row. (`/aoc/tag`'s doc is named `tag-all`, not `aoc-tag` — see below.)
  menu: [
    aocMenuParent([
      // Spec 1.101 phase 5: the AOC submenu is the four hub areas, in hub order. Each row opens
      // `AocHub` for its area; the tools themselves are hub CARDS (`AOC_AREAS` in @okr/aoc-util),
      // no longer menu rows. Absorbed and removed from the catalogue: `aoc-admin` (the page is
      // gone), `aoc-sessions`, `aoc-email`, `workflow-all`
      // and `tenant-features` here, plus `user-all` (user), `priv-register`/`priv-audit`
      // (security), `activity-all` (activity) and `ticket-all` (business), which no longer hang
      // under `aoc-menu` — so `aoc` was then the only block declaring the shared parent (`contracts` joined on 2026-12-18). Their live
      // docs: scripts/aoc-phase5-menu.mjs archives all ten absorbed rows, each only when nothing
      // outside `aoc-menu*` references it. The old `@item.*` labels stay in the menu bundle until
      // then, plus one release.
      { key: 'aoc-access',     name: 'aoc-access',     url: '/aoc/access',     action: 'navigate', roleNeeded: 'admin', icon: 'shield',   label: '@item.aoc-access' },
      { key: 'aoc-ops',        name: 'aoc-ops',        url: '/aoc/ops',        action: 'navigate', roleNeeded: 'admin', icon: 'history',  label: '@item.aoc-ops' },
      { key: 'aoc-config',     name: 'aoc-config',     url: '/aoc/config',     action: 'navigate', roleNeeded: 'admin', icon: 'settings', label: '@item.aoc-config' },
      // The app settings (spec 1.174 §9.2) have a row of their own next to the hub that also links them as a card. `aoc-menu`
      // is ONE document for several tenants, the row is not theirs until each of them saves: a picker save appends the child
      // for all, but adds only the saving tenant to the row, and the others see «Missing: tenant-settings». Run
      // `scripts/seed-tenant-settings-menu.mjs` first; it gives the row to every tenant and then links it.
      { key: 'tenant-settings', name: 'tenant-settings', url: '/tenant/settings', action: 'navigate', roleNeeded: 'admin', icon: 'settings', label: '@item.tenant-settings' },
      { key: 'aoc-data',       name: 'aoc-data',       url: '/aoc/data',       action: 'navigate', roleNeeded: 'admin', icon: 'database', label: '@item.aoc-data' },
      // «Zahlung & Guthaben» (spec 1.149): the tenant's billing page, top-up of the prepaid credit Pingen letters draw on.
      // Same shared-doc trap as `tenant-settings`: run `scripts/seed-tenant-settings-menu.mjs --row billing` after the release;
      // it inserts the row before the closing divider, where it stands here.
      { key: 'billing',         name: 'billing',         url: '/billing',         action: 'navigate', roleNeeded: 'admin', icon: 'invoice',  label: '@item.billing' },
      // `aoc-kiosk` LEFT the catalogue with spec 1.101 phase 2: the kiosk page is `trip-kiosk` in `c-trips`.
      // `aoc-chat` LEFT the catalogue with spec 1.101 phase 4: Chat-Wartung is `chat-maintenance` in `contextMenuChat`.
      // `aoc-auth` and `aoc-account` LEFT the catalogue with spec 1.101 phase 4: both are «Benutzer & Zugänge» (`user-all`).
      // `aoc-allocation` (spec 1.47) LEFT the catalogue with spec 1.101 §6: tenant allocation is an
      // operator-only tool. Its route is in `OPERATOR_ROUTES` (`/operator/allocation`) and its menu
      // row is a bka-only doc written by scripts/restrict-allocation-to-bka.mjs.
      // `aoc-srv` moved to Mitglieder › Wartung as `membership-srv` (spec 1.101 phase 3).
      // Purely presentational, mirrored verbatim off the live doc (`z950dr1fob9b4eydqogq`:
      // `action: divider`, empty `url`/`label`, `icon: help-circle`, `roleNeeded: admin`,
      // `tenants: [bka, scs, bkg, kring, p13, okr]`) and kept LAST, the position it holds in
      // `aoc-menu.menuItems`. The empty label is the point, not an omission: `Menu`'s
      // `@case('divider')` draws a labelled `ion-item-divider` when there is a label and a
      // hairline separator when there is not, and this row is the separator that closes the
      // AOC submenu. `icon`/`roleNeeded` are inert for a divider but copied anyway, per the
      // mirror-the-live-doc rule.
      { key: 'divider_empty',  name: 'divider_empty',  url: '',                action: 'divider',  roleNeeded: 'admin', icon: 'help-circle', label: '' },
    ]),
    // TREE-SHAPE SURPRISE, verified rather than assumed (task 18): these AOC screens hang
    // off `cms-menu`, NOT `aoc-menu` (`aoc-website` was the second one until its retirement on
    // 2026-11-16, spec 1.153 Task 11; the quoted array below is the pre-retirement snapshot). The live `cms-menu.menuItems` array reads `[cms-graph,
    // menu-all, page-all, section-all, document-all, location-all, test-sections,
    // category-all, icon-all, tag-all, aoc-website, templates, forms-all, esign]` — content
    // administration, which is where an editor would look for them, even though both urls
    // point into `/aoc/*` and both routes are gated by this block's `isAdminGuard()` parent.
    // Declared through `cmsMenuParent()` accordingly (rule 2: mirror the live TREE SHAPE), so
    // the `aoc` block is one of the SIX to co-declare that shared parent — counted, not estimated
    // (spec 1.185): `cmsMenuParent()` is invoked by `aoc`, `cms`, `category`, `geo`, `forms` and
    // `learning`; `document`, `pdf-template` and `esign` moved to `docsMenuParent()`. The tag row
    // sits in the nested «Stammdaten» submenu (`cmsMasterdataParent`). (`aocMenuParent()` callers: `aoc` and, since 2026-12-18, `contracts` («Plattformkosten»); `user`, `security`,
    // `activity` and `business` stopped co-declaring it in spec 1.101 phase 5; `mobility` in phase 1.)
    //
    // The doc for `/aoc/tag` is named `tag-all`, not `aoc-tag` — copied as found; `key`/`name`
    // must equal the live `name`, never a tidier invention.
    cmsMenuParent([
      cmsMasterdataParent([
        { key: 'tag-all',     name: 'tag-all',     url: '/aoc/tag',   action: 'navigate', roleNeeded: 'contentAdmin', icon: 'tag',   label: '@item.tag-all' },
      ]),
    ]),
  ],
};

const auth: FeatureBlock = {
  id: 'auth',
  bundle: 'core',
  label: '@tenant/util.feature.auth.label',
  icon: 'login',
  core: true,
  defaultAvailability: 'ga',
  dependsOn: [],
  // Firebase Auth (email/password) is the store of record — no Firestore collection is
  // owned by this domain. `auth.service.ts` calls the Auth SDK directly and writes activity
  // log entries via `ActivityService` (the `activity` domain's collection, not auth's own).
  collections: [],
  menu: [
    { key: 'login', name: 'login', url: '/auth/login', action: 'navigate', roleNeeded: 'anonymous', icon: 'login', label: '@main.login' },
    { key: 'logout', name: 'logout', url: '/auth/logout', action: 'navigate', roleNeeded: 'registered', icon: 'logout', label: '@main.logout' },
  ],
};

const cms: FeatureBlock = {
  id: 'cms',
  bundle: 'core',
  label: '@tenant/util.feature.cms.label',
  icon: 'page',
  core: true,
  defaultAvailability: 'ga',
  // Stays `[]` DELIBERATELY, though `libs/cms/section/feature`'s `rag-section.store.ts:15-17`
  // really does inject `DocumentService`, `buildDocumentModel` AND `FolderService` (the RAG
  // section indexes uploaded files). Not declared, because a `core: true` block declaring a
  // non-core dependency would drag `document` — which since the 2026-08-04 merge covers the
  // `folders` collection and `libs/folder` too — into `resolveWithDeps` for EVERY tenant;
  // `cms` is always on, so the edge would make the whole `documents` bundle unswitchable and
  // defeat the gate it exists to provide.
  //
  // BE PRECISE ABOUT WHAT THAT BUYS (fix round 1 — the original wording overclaimed):
  // withholding preserves switchability IN PRINCIPLE, not in practice. `subject` (the
  // `members` root, see its own `dependsOn` below) DOES declare `document`, and
  // `resolveWithDeps` walks transitively — so for any tenant that runs member
  // management, `documents` is already de-facto always-on. The only tenant this actually
  // keeps a live switch for is one that enables neither `subject` nor anything depending on
  // it. All three edges (`cms`→withheld, `avatar`→withheld, `subject`→declared) are honest;
  // reconstruct real reachability from all three, never from this comment alone.
  //
  // The RAG section keeps working either way: it calls the services directly, and block
  // enablement gates routes and menu seeding, not module loading. Flagged in the task-16
  // report as a product decision (should a tenant without `document` be offered a RAG
  // section at all?), not silently encoded as a dependency here. (task 16)
  dependsOn: [],
  // Container domain: libs/cms/{icon,menu,page,section}, each owning its own Firestore collection.
  collections: ['icons', 'menuItems', 'pages', 'sections'],
  menu: [
    // ── THE SHELL PAGES ──────────────────────────────────────────────────────────────────
    // Top-level nav rows (verified against `main_scs` / `main_kwa`), each pointing at a CMS
    // page that is ONE document for the whole fleet: the tenant-specific part is never in the
    // page, it is in the sections the page lists (`impressum` → `@TID@_impressum`, expanded by
    // `PageStore`) or in what those sections query at runtime (`dashboard`'s `d-*`). All of
    // them were moved onto the `'system'` sentinel by
    // `scripts/migrate-shared-pages-to-system.mjs`, together with their shared sections —
    // WITHOUT that, cataloguing these rows would hand a tenant a menu entry pointing at a page
    // it cannot read, because a seed can only create an absent document, never re-share an
    // existing one (`planSeedWrites`). A tenant that later needs its own wording forks the page
    // or the section to `<okey>_<tenantId>` (`PageService.update` / `SectionService.update`),
    // which is the id both `read()`s prefer.
    { key: 'dashboard', name: 'dashboard', url: '/private/dashboard/c-contentpage', action: 'navigate', roleNeeded: 'registered', icon: 'home', label: '@main.dashboard' },
    { key: 'help', name: 'help', url: '/public/help/c-contentpage', action: 'navigate', roleNeeded: 'public', icon: 'help-circle', label: '@main.misc.help' },
    // The RELEASE NOTES row — `action: 'browse'`, i.e. the system browser rather than a route,
    // with `@VERSION@` in the label and the repo url expanded by `MenuStore`. Not a CMS page,
    // so it is the odd one out in this block; it lives here because `cms` is `core: true` (the
    // row must be offerable to every tenant, and `aoc` — where the other app-level rows sit —
    // is `bundle: 'special'`) and because it is the same MAIN-MENU INFO class as `help`
    // directly above it: something every member may open about the app itself.
    // Mirrored verbatim off `menuItems/version`, `icon: 'golf'` included.
    { key: 'version', name: 'version', url: 'https://github.com/openkring/okr/commits/main/', action: 'browse', roleNeeded: 'public', icon: 'golf', label: 'Release @VERSION@' },
    // The album's url carries `@TID@`, not a page id: it renders a per-tenant STORAGE folder
    // (`<tid>-album`), so there is no shared document behind it and nothing to migrate. `p13`
    // holds a fork of the row itself (`album_p13`), which is exactly what `forkedFrom` is for.
    { key: 'album', name: 'album', url: '/album/@TID@-album/c-album', action: 'navigate', roleNeeded: 'registered', icon: 'image', label: '@item.album' },
    // The three legal pages hang under a shared `misc-menu` parent (live: `[terms, privacy,
    // impressum]`, `roleNeeded: none`, empty icon — mirrored verbatim, including the order).
    // Unlike `cms-menu`/`aoc-menu` this parent has exactly ONE owning block, so it is declared
    // inline rather than through a shared-parent helper.
    { key: 'misc-menu', name: 'misc-menu', url: '', action: 'sub', roleNeeded: 'public', icon: '', label: '@item.misc-menu', children: [
      { key: 'terms', name: 'terms', url: '/public/terms/c-contentpage', action: 'navigate', roleNeeded: 'public', icon: 'legal', label: '@item.terms' },
      { key: 'privacy', name: 'privacy', url: '/public/privacy/c-contentpage', action: 'navigate', roleNeeded: 'public', icon: 'eye-off', label: '@main.misc.privacy' },
      { key: 'impressum', name: 'impressum', url: '/public/impressum/c-contentpage', action: 'navigate', roleNeeded: 'public', icon: 'info-circle', label: '@main.misc.impressum' },
    ] },
    cmsMenuParent([
      // The tenant SITEMAP (spec 1.185): a real route, `/private/sitemap`, no longer a CMS page
      // of type `graph` (the shared `153shk38lk9xje36oci6` page and the `cms-graph` row retired).
      { key: 'sitemap', name: 'sitemap', url: '/private/sitemap', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'org', label: '@item.sitemap' },
      { key: 'menu-all', name: 'menu-all', url: '/menu/all', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'menu', label: '@main.cms.menus' },
      { key: 'page-all', name: 'page-all', url: '/page/all/c-pages', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'text', label: '@main.cms.pages' },
      { key: 'section-all', name: 'section-all', url: '/section/all', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'section', label: '@content.section.plural' },
      cmsMasterdataParent([
        { key: 'icon-all', name: 'icon-all', url: '/icon/all/c-icon', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'icons', label: '@item.icon-all' },
        // The tenant's brand style guide, a plain CMS page (`pages/brand-styleguide`). Public so the
        // link can be shared with designers and printers; the row itself only shows to contentAdmin
        // through its `cms-menu` → «Stammdaten» parents (moved there from `cms-menu`, 2026-12-01).
        { key: 'brand-styleguide', name: 'brand-styleguide', url: '/public/brand-styleguide/c-contentpage', action: 'navigate', roleNeeded: 'public', icon: 'color', label: '@item.brand-styleguide' },
      ]),
    ]),
    { key: 'c-icon', name: 'c-icon', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'icon-add', name: 'icon-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.icon-add' },
      { key: 'icon-sync', name: 'icon-sync', url: 'sync', action: 'call', roleNeeded: 'contentAdmin', icon: 'sync', label: '@item.icon-sync' },
      { key: 'icon-export-raw', name: 'icon-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.icon-export-raw' },
    ] },
    { key: 'c-menus', name: 'c-menus', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'menu-add', name: 'menu-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.menu-add' },
      { key: 'menu-exportraw', name: 'menu-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.menu-exportraw' },
    ] },
    { key: 'c-pages', name: 'c-pages', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'page-add', name: 'page-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.page-add' },
      { key: 'page-exportraw', name: 'page-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.page-exportraw' },
      { key: 'maint-divider-content', name: 'maint-divider-content', url: '', action: 'divider', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '@item.maint-divider-content' },
      { key: 'page-integrity', name: 'page-integrity', url: '/page/integrity', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'checkbox-circle-double', label: '@item.page-integrity' },
    ] },
    // The context menu of the sitemap page (`/private/sitemap`). `menu-add` is the SAME shared
    // document `c-menus` declares above, repeated here field-identically on purpose: the
    // sitemap's popover really does offer it. `website-publish` / `website-rollback` (spec 1.185)
    // publish the tenant website and restore the previous version; rollback is admin only.
    { key: 'c-sitemap', name: 'c-sitemap', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'menu-add', name: 'menu-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.menu-add' },
      { key: 'gp-exportraw', name: 'gp-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.gp-exportraw' },
      { key: 'gp-exportxml', name: 'gp-exportxml', url: 'exportXml', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.gp-exportxml' },
      { key: 'website-publish', name: 'website-publish', url: 'publish', action: 'call', roleNeeded: 'contentAdmin', icon: 'upload', label: '@item.website-publish' },
      { key: 'website-rollback', name: 'website-rollback', url: 'rollback', action: 'call', roleNeeded: 'admin', icon: 'undo', label: '@item.website-rollback' },
    ] },
    // Context menu of the PageDispatcher itself (rendering a CMS page + its sections) —
    // spans both the page and section subdomains, which is why it lives on the unified
    // cms block rather than being split. `page-edit` is one of its live children, NOT a
    // standalone top-level doc (task 12 review round 2: it had been mis-catalogued as its
    // own top-level sibling, which would have both duplicated it out of this submenu AND
    // appended it to the tenant's root nav — same defect class as the cms-menu/aoc-menu
    // restructuring above).
    // The wrapper is `registered`, NOT `contentAdmin`: a plain member must be able to reach
    // `files-add` and upload into an album page's current folder. The authorization moved down
    // onto the children instead — the three section operations and `page-edit`, all four
    // cms-only documents, are `contentAdmin`, so lowering the wrapper hands a member the
    // upload, the print and the export and nothing else.
    //
    // `editmode-toggle` is the exception and deliberately stays `registered`: it is ONE shared
    // document, also declared by the `resource` and `document` blocks (see below), so raising
    // it here would take the edit-mode toggle away from a `resourceAdmin` on the boat list and
    // from a `contentAdmin`-less folder owner on the document list. It is hidden for
    // non-editors in `content.page.ts` (`hiddenMenuItems`) instead, next to the same file's
    // `canOpenContextMenu`, which only offers the button to a non-admin when the page really
    // has an album to upload into.
    { key: 'c-contentpage', name: 'c-contentpage', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'editmode-toggle', name: 'editmode-toggle', url: 'toggleEditMode', action: 'toggle', roleNeeded: 'registered', icon: 'edit', label: '@item.editmode-toggle' },
      { key: 'cp-sort-sections', name: 'cp-sort-sections', url: 'sortSections', action: 'call', roleNeeded: 'contentAdmin', icon: 'sync-circle', label: '@item.cp-sort-sections' },
      { key: 'cp-select-section', name: 'cp-select-section', url: 'selectSection', action: 'call', roleNeeded: 'contentAdmin', icon: 'reorder-four', label: '@item.cp-select-section' },
      { key: 'cp-add-section', name: 'cp-add-section', url: 'addSection', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.cp-add-section' },
      // Shared leaf, also referenced by `c-docs`/`c-folders` on the `document` block.
      { key: 'files-add', name: 'files-add', url: 'addFiles', action: 'call', roleNeeded: 'registered', icon: 'upload', label: '@item.files-add' },
      { key: 'print', name: 'print', url: 'print', action: 'call', roleNeeded: 'registered', icon: 'print', label: '@item.print' },
      { key: 'cp-exportraw', name: 'cp-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.cp-exportraw' },
      { key: 'page-edit', name: 'page-edit', url: 'editPage', action: 'call', roleNeeded: 'contentAdmin', icon: 'edit', label: '@item.page-edit' },
      // Advent calendar preview (spec 1.119): every door can be opened regardless of the date.
      // `content.page.ts` hides the row on a page without an advent section.
      { key: 'advent-preview', name: 'advent-preview', url: 'togglePreview', action: 'toggle', roleNeeded: 'contentAdmin', icon: 'eye-on', iconAlt: 'eye-off', label: '@item.advent-preview', labelAlt: '@item.advent-preview_alt' },
    ] },
    // Context menu of the ALBUM page (`/album/<folderKey>/c-album`), which renders a storage
    // folder rather than a page document. Wrapper is `registered` for the same reason
    // `c-contentpage` is: a member must reach the upload, the bulk download, the print, the
    // slideshow and the share link. The CSV export and the new subfolder carry `contentAdmin` themselves.
    // The view switch and the subfolder toggle are toolbar buttons of the page, the folder image is
    // chosen in the (i) dialog of an image (2026-12); `AlbumPage` hides their old rows in stored menus.
    //
    // `files-add` and `print` are the SHARED documents `c-contentpage` already declares (same
    // fields, on purpose). `files-add` in particular must keep that exact name: its Safari
    // label→input workaround keys off the name in `menu.ts`.
    { key: 'c-album', name: 'c-album', url: '', action: 'context', roleNeeded: 'registered', icon: 'albums', label: '', children: [
      { key: 'files-add', name: 'files-add', url: 'addFiles', action: 'call', roleNeeded: 'registered', icon: 'upload', label: '@item.files-add' },
      { key: 'album-download-all', name: 'album-download-all', url: 'downloadAll', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.album-download-all' },
      { key: 'album-slideshow', name: 'album-slideshow', url: 'slideshow', action: 'call', roleNeeded: 'registered', icon: 'play', label: '@item.album-slideshow' },
      { key: 'album-copy-link', name: 'album-copy-link', url: 'copyLink', action: 'call', roleNeeded: 'registered', icon: 'copy', label: '@item.album-copy-link' },
      { key: 'print', name: 'print', url: 'print', action: 'call', roleNeeded: 'registered', icon: 'print', label: '@item.print' },
      { key: 'album-add-folder', name: 'album-add-folder', url: 'addFolder', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.album-add-folder' },
      // url is 'exportAlbumCsv', NOT 'exportRaw': 'exportRaw' is the value every LIST and the
      // content page already use for their own raw export. Naming this one distinctly means the
      // row can be hung under another context menu later without silently exporting the host's
      // data instead of the album's file list.
      { key: 'album-exportraw', name: 'album-exportraw', url: 'exportAlbumCsv', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.album-exportraw' },
    ] },
    { key: 'c-sections', name: 'c-sections', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'section-add', name: 'section-add', url: 'add', action: 'call', roleNeeded: 'registered', icon: 'add-circle', label: '@item.section-add' },
      { key: 'section-exportraw', name: 'section-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.section-exportraw' },
      // The section SHOWCASE page — a tenant-independent demo of every section type. It left
      // `cms-menu` (spec 1.185) and is now reached from the sections list's «…» menu.
      { key: 'test-sections', name: 'test-sections', url: '/private/wDgtGIqwKiFoZGUChLBW/c-contentpage', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'text', label: '@item.test-sections' },
    ] },
  ],
};

const user: FeatureBlock = {
  id: 'user',
  bundle: 'core',
  label: '@tenant/util.feature.user.label',
  icon: 'people',
  core: true,
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: ['users'],
  menu: [
    // `user-all` (under `aoc-menu`) left the catalogue with spec 1.101 phase 5: «Benutzer & Zugänge»
    // is a card on the AOC hub (Zugang), which links /user/all/c-users directly.
    { key: 'c-users', name: 'c-users', url: '', action: 'context', roleNeeded: 'admin', icon: 'help-circle', label: '', children: [
      { key: 'user-add', name: 'user-add', url: 'add', action: 'call', roleNeeded: 'admin', icon: 'edit', label: '@item.user-add' },
      { key: 'user-exportraw', name: 'user-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'admin', icon: 'download', label: '@item.user-exportraw' },
      { key: 'user-exportusers', name: 'user-exportusers', url: 'exportUsers', action: 'call', roleNeeded: 'admin', icon: 'download', label: '@item.user-exportusers' },
    ] },
  ],
};

const profile: FeatureBlock = {
  id: 'profile',
  bundle: 'core',
  label: '@tenant/util.feature.profile.label',
  icon: 'avatar-circle',
  core: true,
  defaultAvailability: 'ga',
  dependsOn: [],
  // Self-service editing UI over PersonModel/AddressModel/UserModel — owns no collection of
  // its own; those are owned by the `subject` (task 13) and `user` (task 12) blocks.
  collections: [],
  menu: [
    { key: 'profile', name: 'profile', url: '/person/profile', action: 'navigate', roleNeeded: 'registered', icon: 'avatar-circle', label: '@main.profile' },
  ],
};

const session: FeatureBlock = {
  id: 'session',
  bundle: 'core',
  label: '@tenant/util.feature.session.label',
  icon: 'time',
  core: true,
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: ['sessions'],
  // No route of its own (libs/session has data-access + util only, no feature/route layer)
  // and no live menuItems document — device/session bookkeeping is invisible infrastructure,
  // surfaced only through aoc's "User Sessions" admin screen (which belongs to the aoc block).
  menu: [],
};

const security: FeatureBlock = {
  id: 'security',
  bundle: 'core',
  label: '@tenant/util.feature.security.label',
  icon: 'shield',
  core: true,
  defaultAvailability: 'ga',
  dependsOn: [],
  // Container domain: libs/security/{audit,processing}. Both are ephemeral/derived — the
  // privacy audit runs a callable with no persisted result, and the processing register is
  // computed from app-config on read. Neither owns a Firestore collection.
  collections: [],
  // `priv-register` and `priv-audit` (under `aoc-menu`) left the catalogue with spec 1.101 phase 5:
  // both are cards on the AOC hub (Zugang), which link their routes directly.
  menu: [],
};

const i18n: FeatureBlock = {
  id: 'i18n',
  bundle: 'core',
  label: '@tenant/util.feature.i18n.label',
  icon: 'globe',
  core: true,
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: ['i18nDefault', 'i18nTenantOverride'],
  // No live menuItems document was found for the admin screens at /i18n/defaults or
  // /i18n/overrides — reachable today only by typing the URL. Not a route defect (both
  // routes exist and are admin-guarded), just an un-menu'd admin screen.
  menu: [],
};

const avatar: FeatureBlock = {
  id: 'avatar',
  bundle: 'core',
  label: '@tenant/util.feature.avatar.label',
  icon: 'avatar-circle',
  core: true,
  defaultAvailability: 'ga',
  // Stays `[]` DELIBERATELY, though `upload.service.ts:13-14` imports `buildDocumentModel`
  // and `DocumentService` from `@okr/content-document-*` (every uploaded avatar is also recorded as
  // a `docs` row). Same reasoning as on the `cms` block: a `core: true` block must not name
  // a non-core dependency, or the always-on core makes `document` permanently on for every
  // tenant. It would also be a dependsOn CYCLE — `libs/document` imports `UploadService`
  // straight back out of `@okr/avatar-*`.
  //
  // Same honest caveat as on `cms` (fix round 1): this preserves switchability only IN
  // PRINCIPLE. `subject` declares `document` in its `dependsOn` and `resolveWithDeps`
  // is transitive, so any tenant with member management already has `documents` on
  // regardless. Read all three comments (`cms`, here, `subject`) together — no one of them
  // states the full reachability. (task 16)
  dependsOn: [],
  collections: ['avatars'],
  // No route of its own — avatar upload/selection is an embedded widget used from person,
  // org, group, user and other edit forms, not a routable screen. No live menuItems document.
  menu: [],
};

const category: FeatureBlock = {
  id: 'category',
  bundle: 'core',
  label: '@tenant/util.feature.category.label',
  icon: 'category',
  core: true,
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: ['categories'],
  menu: [
    cmsMenuParent([
      cmsMasterdataParent([
        { key: 'category-all', name: 'category-all', url: '/category/all/c-category', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'category', label: '@category.plural' },
      ]),
    ]),
    { key: 'c-category', name: 'c-category', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'category-add', name: 'category-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.category-add' },
      { key: 'category-exportraw', name: 'category-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.category-exportraw' },
    ] },
  ],
};

const comment: FeatureBlock = {
  id: 'comment',
  bundle: 'core',
  label: '@tenant/util.feature.comment.label',
  icon: 'chatbubbles',
  core: true,
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: ['comments'],
  // No route of its own — comments are an embedded accordion/thread on person, org, user,
  // calevent, task, resource and relationship detail views, not a routable screen. No live
  // menuItems document.
  menu: [],
};

const geo: FeatureBlock = {
  id: 'geo',
  bundle: 'core',
  label: '@tenant/util.feature.geo.label',
  icon: 'location',
  core: true,
  defaultAvailability: 'ga',
  dependsOn: [],
  // Container domain libs/geo/{location,trip} — but ONLY the `location` half is catalogued
  // here. `trip` is its own block (see `trip` below): `geo` is `core: true`, so anything it
  // declares is unconditionally on for every tenant, and the Logbuch is a sport-club feature
  // no other tenant wants. Splitting one subdomain out of a container block is a deliberate
  // exception to the 2026-08-02 granularity ruling, taken because the alternative (making
  // `geo` non-core) would also make the generic `location` admin screen optional.
  collections: ['locations'],
  menu: [
    cmsMenuParent([
      cmsMasterdataParent([
        { key: 'location-all', name: 'location-all', url: '/location/all/c-locations', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'location', label: '@item.location-all' },
      ]),
    ]),
    { key: 'c-locations', name: 'c-locations', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'location-add', name: 'location-add', url: 'add', action: 'call', roleNeeded: 'eventAdmin', icon: 'add-circle', label: '@item.location-add' },
      { key: 'location-show', name: 'location-show', url: 'showOnMap', action: 'call', roleNeeded: 'registered', icon: 'map', label: '@item.location-show' },
      { key: 'location-exportraw', name: 'location-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'eventAdmin', icon: 'download', label: '@item.location-exportraw' },
    ] },
  ],
};

/**
 * Logbuch / Fahrtenbuch — the `libs/geo/trip` subdomain, split out of the `core: true` `geo` block
 * (2026-08-24). It was catalogued under `geo` originally on the container-domain rule, but
 * that made it unswitchable: `geo` is core, `rootNavKeys()` appends every top-level spec of
 * an effective block to `menuItems/main_<tenantId>`, so EVERY tenant — `elab`, `p13`, `kring`
 * — got a Logbuch row in their sidebar with no way to untick it. The rowing logbook is a
 * sport-club feature; it needs its own switch. Splitting the block, rather than moving the
 * rows onto a hand-authored menu, keeps them catalogue-owned (label/icon/role stay
 * self-healing via «Struktur übernehmen») while making them optional.
 *
 * `id: 'trip'` matches `libs/geo/trip`, the subdomain it covers — NOT a top-level `libs/`
 * directory, which is fine: `feature-catalogue.completeness.spec.ts` asserts every
 * top-level domain with a feature lib IS a block or a listed non-block, not the converse;
 * `geo` still covers the `libs/geo` top-level entry.
 *
 * `dependsOn` by import evidence (`libs/geo/trip/{feature,data-access,ui,util}`):
 * `@okr/location-data-access` (`geo` — every trip starts and ends at a location),
 * `@okr/relationship-responsibility-data-access` (`relationship` — who is on duty / may
 * unlock), `@okr/project-task-data-access` (`task` — a damage report opens a task). Nothing depends
 * on `trip`, so this edge set cannot close a cycle. The Logbuch maintenance page
 * (`TripMaintenance`) lives in `@okr/trip-feature` itself.
 */
const trip: FeatureBlock = {
  id: 'trip',
  bundle: 'special',
  label: '@tenant/util.feature.trip.label',
  icon: 'track',
  defaultAvailability: 'ga',
  dependsOn: ['geo', 'relationship', 'task'],
  collections: ['trips'],
  menu: [
    // Top-level `navigate` entry, same as any other block-owned root nav item (`login`,
    // `category-all`, ...): a tenant ticking this block gets `logbuch` created AND attached
    // to their root nav by `rootNavKeys()`/`planRootMenuOp`. `scs` has the live `logbuch` doc
    // (`tenants: ['scs']`) but does NOT list it in `main_scs.menuItems` — legacy drift (it was
    // authored onto the tenant-bespoke `sport-menu` grouping before this catalogue existed);
    // the next `applyFeatureSelection` for `scs` converges that, one time, intentionally.
    { key: 'logbuch', name: 'logbuch', url: '/trips/logbuch/c-trips', action: 'navigate', roleNeeded: 'registered', icon: 'track', label: '@item.logbuch' },
    // `trip-tracker` («Strecke aufzeichnen») LEFT this block on 2026-11-26: it is the `tracker` block below.
    // 'registered', not 'kiosk': every member may open the sheet to reach the two read-only
    // statistics. The write actions below keep their own 'kiosk'/'admin' gate, so a member sees
    // a context menu holding nothing but boat + person statistics.
    { key: 'c-trips', name: 'c-trips', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'trip-add', name: 'trip-add', url: 'add', action: 'call', roleNeeded: 'kiosk', icon: 'edit', label: '@item.trip-add' },
      { key: 'trip-reportdamage', name: 'trip-reportdamage', url: 'reportDamage', action: 'call', roleNeeded: 'kiosk', icon: 'warning', label: '@item.trip-reportdamage' },
      { key: 'trip-callsupport', name: 'trip-callsupport', url: 'callSupport', action: 'call', roleNeeded: 'kiosk', icon: 'video', label: '@item.trip-callsupport' },
      { key: 'trip-boatstats', name: 'trip-boatstats', url: 'showBoatStatistics', action: 'call', roleNeeded: 'registered', icon: 'chart', label: '@item.trip-boatstats' },
      { key: 'trip-personstats', name: 'trip-personstats', url: 'showPersonStatistics', action: 'call', roleNeeded: 'registered', icon: 'chart', label: '@item.trip-personstats' },
      // 'registered', but only privileged, resourceAdmin and admin see it: a row holds one role, so TripList
      // narrows it (canExportTrips, spec 1.252)
      { key: 'trip-exportraw', name: 'trip-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.trip-exportraw' },
      // remote read-only switch: writes `locked` to every kiosk-status doc of the tenant (see the `trips` skill)
      { key: 'trip-togglelock', name: 'trip-togglelock', url: 'toggleLock', action: 'call', roleNeeded: 'admin', icon: 'lock-closed', label: '@item.trip-togglelock' },
      { key: 'maint-divider-trip', name: 'maint-divider-trip', url: '', action: 'divider', roleNeeded: 'tripAdmin', icon: 'help-circle', label: '@item.maint-divider-trip' },
      { key: 'trip-maintenance', name: 'trip-maintenance', url: '/trips/maintenance', action: 'navigate', roleNeeded: 'tripAdmin', icon: 'hammer', label: '@item.trip-maintenance' },
      // 1.101 phase 2: the kiosk console (moved from the AOC). Admin-only: `kiosk-status` is writable by
      // admins only (firestore.rules). `settings` is the old `aoc-kiosk` icon; `tablet-portrait` is not in the icon set.
      { key: 'maint-divider', name: 'maint-divider', url: '', action: 'divider', roleNeeded: 'admin', icon: 'help-circle', label: '@item.maint-divider' },
      { key: 'trip-kiosk', name: 'trip-kiosk', url: '/trips/kiosk', action: 'navigate', roleNeeded: 'admin', icon: 'settings', label: '@item.trip-kiosk' },
    ] },
  ],
};

/**
 * Strecken — the tracker (`libs/mobility/tracker`, spec 1.121 / 1.123), split out of `trip` on 2026-11-26
 * (owner decision): the Logbuch is a rowing-club feature, but recording an outing on the phone is useful in
 * any app. Free: no paid option switches it on (`ADD_ON_BLOCKS` in `@okr/business-metering-util`; the option
 * `logbuch` stays `['trip']`). A tenant that had `trip` before the split got `tracker` added by
 * `scripts/migrate-tracker-split.mjs`, so its «Strecke aufzeichnen» row stays.
 *
 * `dependsOn: []` — the tracker reads and writes only its own recordings. The Logbuch link (a recording
 * offered to a Logbuch trip of the same crew, spec 1.123 §5) queries `trips` of type Logbuch and simply finds
 * none in an app without `trip`; nothing else needs the Logbuch to be on. The reverse is not a block
 * dependency either: `trip` and `diary` import tracker UI/util code to SHOW a recording, which builds fine
 * whether or not this block is switched on.
 *
 * `collections: []` — a recording is a `trips` document of type `tracker` (`TRACKER_TRIP_TYPE`), and `trips`
 * is owned by the `trip` block; `collections` records ownership, one owner per collection. The nightly expiry
 * (`apps/functions/src/trip/expiring-tenants.ts`) reads this block, not the collection owner.
 */
const tracker: FeatureBlock = {
  id: 'tracker',
  bundle: 'events',
  label: '@tenant/util.feature.tracker.label',
  icon: 'track',
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: [],
  menu: [
    // Under «Reisen» (`travelMenuParent`, 2026-12-18); before that a root row. `goesWith: 'logbuch'`: a tenant
    // whose menus list the Logbuch (scs: `sport-menu`) gets the row right after it instead, and no «Reisen» for
    // it alone. The key keeps its old `trip-` prefix: live `menuItems` docs and parents reference it by name.
    travelMenuParent([
      { key: 'trip-tracker', name: 'trip-tracker', url: '/tracker', action: 'navigate', roleNeeded: 'registered', icon: 'track', label: '@item.trip-tracker', goesWith: 'logbuch' },
    ]),
  ],
};

/**
 * Container domain for `libs/subject/{person,org,address,group,application,swisscities}`.
 * Per the repo owner's 2026-08-02 granularity ruling, all five feature libs are ONE block
 * (`subject`), not five — `person`/`org` blocks from an earlier draft of the plan do not
 * exist. This is the bundle's dependency root: `calevent`, and later `finance`/others, name
 * it in their own `dependsOn`.
 */
const subject: FeatureBlock = {
  id: 'subject',
  bundle: 'members',
  label: '@tenant/util.feature.subject.label',
  icon: 'id-card',
  defaultAvailability: 'ga',
  // Was `[]`. `document` (+ the then-separate `folder`, merged into it on 2026-08-04) added
  // in task 16, by import evidence, not by theme:
  //  - `group-view.page.ts` renders `DocumentList` (`@okr/content-document-feature`) as the group's
  //    whole "Dateien" segment, and injects `FolderService` + `canManageFolders`
  //    (`@okr/content-folder-*`, now part of the `document` block) to decide who may create folders.
  //  - `addresses.store.ts:21-22` injects BOTH `DocumentService` and `FolderService`.
  //  - `person-edit.modal.ts`, `person-edit.page.ts` and `org-edit.modal.ts` each render
  //    `DocumentsAccordion` and use `getDocumentStoragePath`.
  // No cycle: neither `libs/document` nor `libs/folder` imports any `@okr/subject-*` lib
  // (verified by listing every `@okr/*` import in both domains).
  //
  // THIS IS THE EDGE THAT ACTUALLY DECIDES REACHABILITY (fix round 1). `subject` is the
  // `members` root essentially every tenant enables, and `resolveWithDeps` walks
  // transitively — so this single edge makes the `documents` bundle de-facto always-on for
  // any tenant with member management. The `cms` and `avatar` blocks above withhold their
  // own (equally real) `document` edges to keep the bundle switchable, but that only holds
  // for a tenant enabling neither `subject` nor anything depending on it. All three
  // comments must be read together; none tells the whole story alone.
  //
  // NO `chat` EDGE — and the group view's chat segment is protected anyway, by CO-DECLARING
  // `contextMenuChat` in this block's own `menu` below instead (task 17 fix round 1). The
  // two halves of the story:
  //
  //  - WHAT IS REAL: `group-view.page.ts` renders the group's "Chat" segment as
  //    `<okr-page-dispatcher id="{{id + '_chat'}}" [isGroupView]="true">` (lines 118-120) and
  //    hoists that segment's context menu out of the dispatcher (`segmentContextMenuName()`,
  //    line 256 → `PageDispatcher.hoistMenuName()` → `page.dispatcher.ts:161`, which resolves
  //    to `contextMenuChat` whenever the route carries no `:contextMenuName`). Without that
  //    menu doc on the tenant, `MenuService.read` returns nothing and the segment renders
  //    with an empty room menu.
  //  - WHY THAT IS *NOT* THE `document` CASE, precisely (the first pass called the two
  //    "structurally identical" — WRONG, and the difference is the whole argument): the
  //    "Dateien" segment imports and renders `DocumentList` from `@okr/content-document-feature`
  //    (`group-view.page.ts:19`, template line 152), i.e. a COMPONENT crosses the block
  //    boundary — that is an edge under the settled dividing line. The chat segment renders
  //    `PageDispatcher` from `@okr/cms-page-feature`, which is `core: true`; NO chat
  //    component crosses the boundary here at all. Only the menu-doc half of the analogy
  //    holds, and a menu doc is not a reason to drag a whole block in.
  //
  // The edge was therefore dropped in favour of co-declaration, per the conventions' "when
  // only a menu doc is at stake, co-declare it" rule. An edge would have made `chat` — an
  // EXTERNAL processor (Matrix/etke.cc) with no DPA — de-facto always-on for every
  // member-management tenant, and, because `resolveWithDeps` also feeds `rootNavKeys`, would
  // have appended chat's top-level `navigate` row (`roleNeeded: registered`) to their root
  // menus: a far bigger footprint than the room popover it was drawn to protect. It would
  // not even have made the segment functional — `integrations.matrix` gates the Matrix client
  // independently of block selection. See the `chat` block below for the full picture.
  //
  // `task` ADDED (task 18) — a real EDGE, and the FIRST arm of the dividing line, not the
  // menu-doc arm: `group-view.page.ts:18` imports `TaskList` from `@okr/project-task-feature` and
  // renders it as the group view's whole "Aufgaben" segment (template line 138,
  // `<okr-task-list … contextMenuName="c-tasks">`); the group toolbar hoists that wrapper key
  // (`segmentContextMenuName()`, `case 'tasks': return 'c-tasks'`) and delegates the popover
  // back to `TaskList.onPopoverDismiss` (line 332). A COMPONENT crosses the block boundary —
  // structurally the same as `DocumentList` in the "Dateien" segment, one segment over, and
  // unlike the chat segment, which embeds only core `PageDispatcher`.
  //
  // WHY AN EDGE HERE BUT CO-DECLARATION FOR `chat`, and why this one does NOT close a cycle —
  // the two questions are the same question. The handoff note left this branch open on
  // purpose: an edge is correct only if `task` does not itself depend on `subject`. RE-VERIFIED
  // at the time of writing rather than inherited: every `@okr/*` import under `libs/project/task` is
  // `@okr/project-task-*`, `@okr/shared-*`, `@okr/comment-feature`, `@okr/cms-menu-feature`,
  // `@okr/avatar-*` (all three `core: true`) and `@okr/activity-data-access` (the settled
  // no-edge class) — no `@okr/subject-*` lib anywhere. `task` therefore ships `dependsOn: []`
  // and this edge leaves the graph acyclic; the guard in
  // `feature-catalogue.completeness.spec.ts` confirms it. Contrast `CalEventList` and
  // `MembershipList`, which the SAME file embeds: `calevent` and `relationship` both already
  // declare `dependsOn: ['subject', …]`, so the mirror-image edge there WOULD close a cycle,
  // which is why their wrappers (`c-calevents`, `c-groupmembers`) are catalogued on the owning
  // block instead. `c-tasks` is catalogued on `task` for the same reason — cataloguing the
  // wrapper is what keeps the segment working; the edge is what makes `task` reachable at all
  // for a tenant that enabled `subject` and not `task`.
  // `folder` was a third entry here until the owner's 2026-08-04 merge ruling folded that
  // block into `document`; the folder code this block reaches into is unchanged.
  dependsOn: ['document', 'task'],
  // PersonCollection, OrgCollection, AddressCollection, GroupCollection,
  // ApplicationCollection, AddressDirectoryCollection (all from `@okr/shared-models`,
  // verified via each subdomain's own `*.service.ts`). `swisscities` owns NO collection —
  // `SwissCitiesCollection` exists in shared-models but is unreferenced by any service;
  // `libs/subject/swisscities/ui` reads static bundled JSON assets
  // (`src/assets/cities/*.json`) instead of Firestore, confirmed by reading its sources.
  collections: ['persons', 'orgs', 'addresses', 'groups', 'applications', 'address-directory'],
  // `application-all` (2026-11-26) is a NEW row, seeded by `applyFeatureSelection`: before it the
  // `/applications` screen was reachable only by typing the URL.
  //
  // NOTE on `addresses`' roleNeeded vs. its route guard — STILL OPEN, deliberately NOT closed
  // by the 2026-08-05 rulings. The live doc's `roleNeeded` is `privileged`, but the route it
  // points at (`/address/:contextMenuName`) is guarded by `isAdminGuard()` (stricter). Since
  // `admin` already satisfies `privileged` in `hasRole`'s allow-list (`auth.util.ts`), this is
  // NOT a privacy widening — a privileged-but-not-admin user sees this menu entry and is then
  // denied by the route guard, a UX dead end, not an access leak.
  //
  // R-5 and R-6 (2026-08-05) closed twelve mismatches of the neighbouring class — menu doc says
  // `contentAdmin`, route said `admin` or `privileged` — by adding `isContentAdminGuard` and
  // applying it. This one is a DIFFERENT pair (`privileged` vs. `admin`) and no ruling covers
  // it, so the flag stands: still copied verbatim per the mirror rule, still for whoever owns
  // menuItems data hygiene to decide, and still not silently "fixed" here. Note the direction
  // matters for who decides — closing it means either widening the route to `privileged` (a
  // real access increase over the PII vault's list screen, not a cosmetic fix) or tightening
  // the menu doc to `admin`; neither is a cataloguing decision.
  menu: [
    subjectsMenuParent([
      // `registered`, not `privileged` (2026-09-02). Two tenants — `elab` and `p13` — forked
      // this row independently to loosen exactly this field, which is the signal that the
      // default was wrong. It was also never a gate: the route
      // (`person/:listId/:contextMenuName`, `feature-catalogue.ts`) carries only
      // `isAuthenticatedGuard`, so any signed-in user could reach `/person/all/c-persons` by
      // typing it — `privileged` here hid the row while granting nothing. The real PII
      // boundary is the addresses vault and the address-directory projection (see the
      // `privacy-model` skill), not a menu item's `roleNeeded`.
      { key: 'person-contacts', name: 'person-contacts', url: '/person/all/c-persons', action: 'navigate', roleNeeded: 'registered', icon: 'id-card', label: '@main.members.person-contacts' },
      { key: 'org-all', name: 'org-all', url: '/org/all/c-orgs', action: 'navigate', roleNeeded: 'privileged', icon: 'company', label: '@item.org-all' },
      // `addresses`' own url points at `/address/c-address`, but `c-address` has NO live
      // `menuItems` doc anywhere (confirmed by a name-equality query, task 13 fix round 1) —
      // correct not to invent it (mirror-verbatim rule), but the PII-vault list therefore
      // renders with an empty context menu (no add/export action) for every tenant today.
      { key: 'addresses', name: 'addresses', url: '/address/c-address', action: 'navigate', roleNeeded: 'privileged', icon: 'address', label: '@item.addresses' },
      // Birthday list (2.84). NEW spec, not a mirror of a live doc: it is seeded by
      // `applyFeatureSelection`. `memberAdmin` matches `isMemberAdminGuard` on the route,
      // which in turn matches the `addresses` read rule the list depends on.
      { key: 'person-birthdays', name: 'person-birthdays', url: '/person/birthday/all', action: 'navigate', roleNeeded: 'memberAdmin', icon: 'gift', label: '@item.person-birthdays' },
      // Privacy overview (2.83). Same shape as the birthday row: seeded, never mirrored, and
      // `memberAdmin` matches `isMemberAdminGuard` on the route — which here is the only gate,
      // since persons are tenant-readable.
      { key: 'person-privacy', name: 'person-privacy', url: '/person/privacy', action: 'navigate', roleNeeded: 'memberAdmin', icon: 'shield', label: '@item.person-privacy' },
      { key: 'group-all', name: 'group-all', url: '/group/all/c-groups', action: 'navigate', roleNeeded: 'memberAdmin', icon: 'persons', label: '@item.group-all' },
      // Anmeldungen overview (2026-11-26). Seeded, never mirrored; `memberAdmin` matches `isMemberAdminGuard` on the
      // route and the `applications` read/update rule (memberAdmin admitted alongside privileged since the same day).
      { key: 'application-all', name: 'application-all', url: '/applications/c-application', action: 'navigate', roleNeeded: 'memberAdmin', icon: 'login', label: '@item.application-all' },
    ]),
    // Live root-level sibling of `subjects-menu` in `main_scs`, NOT nested under it —
    // mirrored verbatim (tree-shape rule).
    { key: 'group-my', name: 'group-my', url: '/group/my/c-groups', action: 'navigate', roleNeeded: 'registered', icon: 'persons', label: '@item.group-my' },
    // CO-DECLARED with the `chat` block (task 17 fix round 1) — field-identical there, only
    // this comment differs. It is here, not behind a `dependsOn: ['chat']`, because the group
    // view's "Chat" segment resolves ITS context menu to this key
    // (`group-view.page.ts:256` → `page.dispatcher.ts:161`) while embedding only
    // `PageDispatcher`, a `core: true` component — a menu doc is the ONLY thing that crosses
    // the block boundary, so co-declaration delivers the whole protection and `chat` stays
    // switchable. See the long note above `dependsOn` for the full argument, and the `chat`
    // block for the doc's own provenance. The machinery supports this deliberately: the
    // cross-block field-identity test in `feature-catalogue.completeness.spec.ts` tolerates a
    // consistent redeclaration, `planMenuOpsForBlocks` folds both copies into ONE Firestore
    // write, `blockOwnersOfMenuKey` resolves visibility to "any effective owner", and
    // `rootNavKeys` filters to `navigate`/`sub` so this `context` spec never reaches a root
    // nav. If you edit either copy, edit both.
    // `registered`, not `admin`: every member may pin a room (`chat-room-pin` below), so the
    // popover itself must be reachable for them. The room-management entry keeps its own
    // `admin` gate — gate 3 of the menu skill is per row, so a member sees only the pin toggle.
    // (`chat-room-add` is gone, 1.95: rooms are created via the ＋ button in the room list.)
    { key: 'contextMenuChat', name: 'contextMenuChat', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'chat-room-edit', name: 'chat-room-edit', url: 'editRoom', action: 'call', roleNeeded: 'admin', icon: 'edit', label: '@item.chat-room-edit' },
      { key: 'chat-room-settings', name: 'chat-room-settings', url: 'editHiddenGroupChat', action: 'call', roleNeeded: 'admin', icon: 'settings', label: '@item.chat-room-settings' },
      { key: 'chat-room-pin', name: 'chat-room-pin', url: 'togglePin', action: 'toggle', roleNeeded: 'registered', icon: 'star-outline', iconAlt: 'star', label: '@item.chat-room-pin', labelAlt: '@item.chat-room-unpin' },
      { key: 'maint-divider', name: 'maint-divider', url: '', action: 'divider', roleNeeded: 'admin', icon: 'help-circle', label: '@item.maint-divider' },
      { key: 'chat-maintenance', name: 'chat-maintenance', url: '/chat/maintenance', action: 'navigate', roleNeeded: 'admin', icon: 'settings', label: '@item.chat-maintenance' },
    ] },
    { key: 'c-persons', name: 'c-persons', url: '', action: 'context', roleNeeded: 'memberAdmin', icon: 'help-circle', label: '', children: [
      { key: 'person-add', name: 'person-add', url: 'add', action: 'call', roleNeeded: 'memberAdmin', icon: 'add-circle', label: '@item.person-add' },
      { key: 'person-export', name: 'person-export', url: 'export', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.person-export' },
      { key: 'person-vcard-import', name: 'person-vcard-import', url: 'importVcards', action: 'call', roleNeeded: 'memberAdmin', icon: 'upload', label: '@item.person-vcard-import' },
      { key: 'person-copy-emails', name: 'person-copy-emails', url: 'copyEmailAddresses', action: 'call', roleNeeded: 'memberAdmin', icon: 'copy', label: '@item.person-copy-emails' },
      { key: 'comm-center', name: 'comm-center', url: 'commCenter', action: 'call', roleNeeded: 'memberAdmin', icon: 'send', label: '@item.comm-center' },
      // «Datumsanalyse»: persons by date of birth or death; `scripts/seed-date-analysis-menu.mjs` adds it to the live docs.
      { key: 'person-date-analysis', name: 'person-date-analysis', url: 'dateAnalysis', action: 'call', roleNeeded: 'memberAdmin', icon: 'calendar', label: '@item.person-date-analysis' },
      { key: 'maint-divider', name: 'maint-divider', url: '', action: 'divider', roleNeeded: 'admin', icon: 'help-circle', label: '@item.maint-divider' },
      { key: 'person-check-favaddress', name: 'person-check-favaddress', url: 'checkFavAddresses', action: 'call', roleNeeded: 'admin', icon: 'location', label: '@item.person-check-favaddress' },
      { key: 'person-bexio-contacts', name: 'person-bexio-contacts', url: '/person/bexio-contacts', action: 'navigate', roleNeeded: 'admin', icon: 'bank', label: '@item.person-bexio-contacts' },
    ] },
    { key: 'c-orgs', name: 'c-orgs', url: '', action: 'context', roleNeeded: 'memberAdmin', icon: 'help-circle', label: '', children: [
      { key: 'org-add', name: 'org-add', url: 'add', action: 'call', roleNeeded: 'memberAdmin', icon: 'add-circle', label: '@item.org-add' },
      { key: 'org-export-addresses', name: 'org-export-addresses', url: 'exportAddresses', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.org-export-addresses' },
      { key: 'org-copy-emails', name: 'org-copy-emails', url: 'copyEmailAddresses', action: 'call', roleNeeded: 'memberAdmin', icon: 'copy', label: '@item.org-copy-emails' },
      { key: 'comm-center', name: 'comm-center', url: 'commCenter', action: 'call', roleNeeded: 'memberAdmin', icon: 'send', label: '@item.comm-center' },
      // «Datumsanalyse»: orgs by date of foundation or liquidation; same seed script.
      { key: 'org-date-analysis', name: 'org-date-analysis', url: 'dateAnalysis', action: 'call', roleNeeded: 'memberAdmin', icon: 'calendar', label: '@item.org-date-analysis' },
    ] },
    // context menu of the Anmeldungen list (`/applications/c-application`): record an application that came in
    // outside a form, export the listed ones as CSV. The `url` is the list's method name (onPopoverDismiss).
    { key: 'c-application', name: 'c-application', url: '', action: 'context', roleNeeded: 'memberAdmin', icon: 'help-circle', label: '', children: [
      { key: 'application-add', name: 'application-add', url: 'add', action: 'call', roleNeeded: 'memberAdmin', icon: 'add-circle', label: '@item.application-add' },
      { key: 'application-export', name: 'application-export', url: 'export', action: 'call', roleNeeded: 'memberAdmin', icon: 'download', label: '@item.application-export' },
    ] },
    { key: 'c-groups', name: 'c-groups', url: '', action: 'context', roleNeeded: 'privileged', icon: 'help-circle', label: '', children: [
      { key: 'group-add', name: 'group-add', url: 'add', action: 'call', roleNeeded: 'privileged', icon: 'add-circle', label: '@item.group-add' },
      { key: 'group-export-raw', name: 'group-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'privileged', icon: 'download', label: '@item.group-export-raw' },
      { key: 'maint-divider', name: 'maint-divider', url: '', action: 'divider', roleNeeded: 'admin', icon: 'help-circle', label: '@item.maint-divider' },
      { key: 'group-check-hygiene', name: 'group-check-hygiene', url: 'checkHygiene', action: 'call', roleNeeded: 'admin', icon: 'checkbox-circle-double', label: '@item.group-check-hygiene' },
      { key: 'group-chat-members', name: 'group-chat-members', url: 'chatMembers', action: 'call', roleNeeded: 'admin', icon: 'checkbox-circle-double', label: '@item.group-chat-members' },
      { key: 'group-chat-postpolicy', name: 'group-chat-postpolicy', url: 'chatPostPolicy', action: 'call', roleNeeded: 'admin', icon: 'checkbox-circle-double', label: '@item.group-chat-postpolicy' },
      { key: 'group-chat-guests', name: 'group-chat-guests', url: 'chatGuests', action: 'call', roleNeeded: 'admin', icon: 'checkbox-circle-double', label: '@item.group-chat-guests' },
    ] },
  ],
};

/**
 * Container domain for `libs/relationship/{membership,reservation,ownership,invitation,
 * transfer,personal-rel,responsibility,workrel}` — one block, per the same container-level
 * ruling as `subject`. Depends on `subject`: every relationship links two subjects (person/
 * org/group) or a subject and a resource.
 *
 * EXCLUDED, not modelled (verified against Firestore, task 13): the live `member-menu`
 * (root child of `main_scs`, label `@main.members.title`) and `membership-menu` docs.
 * Every one of their children is either already owned elsewhere generically (`member-info`
 * → a plain CMS `/private/:id` content page, already covered by the core `cms` block) or
 * bakes a literal tenant/org key into the URL and label — `scs-active`/`scs-passive`/
 * `scs-entries`/`scs-exits`/`scs-deceased` (`/membership/<view>/scs/c-membership`,
 * "SCS Aktive" etc.), `srv-all`/`p13-all` (same shape, org `srv`/`p13`), `scs-contacts`
 * (`contact/active/scs/c-membership`). These are tenant-authored curated shortcuts over the
 * generic `membership`/`contact` routes this block DOES own — cataloguing them would seed
 * a menu item literally named "SCS Aktive" into every other tenant that ever enables this
 * block, which is inventing tenant-specific content, the opposite of mirroring it. Same
 * class of exclusion as `sport-menu` (noted on the `geo` block above): tenant-bespoke
 * curation that predates/bypasses the catalogue, correctly left uncatalogued.
 */
const relationship: FeatureBlock = {
  id: 'relationship',
  bundle: 'members',
  label: '@tenant/util.feature.relationship.label',
  icon: 'link',
  defaultAvailability: 'ga',
  // `document` added (task 16), by import evidence: `membership-edit.modal.ts:11`,
  // `ownership-edit.modal.ts:8` and `personal-rel-edit.modal.ts:11` each render
  // `DocumentsAccordion` from `@okr/content-document-feature` (contracts/agreements attached to a
  // membership, a boat ownership, a personal relationship). There is no separate folder edge
  // to declare: `folder` was merged into `document` on 2026-08-04, and no
  // `libs/relationship/**` file imports `@okr/content-folder-*` in any case.
  //
  // `chat` deliberately NOT declared (task 17), although `membership.store.ts:722` and
  // `reservation.store.ts:430` both `createDirectRoom(...)` and then
  // `navigateByUrl(store.router, '/private/chat/c-contentpage', ...)`. That destination is
  // cms's `private/:id/:contextMenuName` route with cms's OWN `c-contentpage` wrapper — both
  // `core: true` and unconditionally seeded — so nothing the `chat` block gates is required
  // for the navigation to land on a working screen, and no menu doc of chat's is involved.
  // NO block declares an edge to `chat`; `subject`, whose group view does hoist chat's
  // `contextMenuChat`, CO-DECLARES that one doc instead of depending on the block (fix round
  // 1). See the `chat` block for the full story.
  dependsOn: ['subject', 'document'],
  // MembershipCollection, ReservationCollection, OwnershipCollection, InvitationCollection,
  // TransferCollection, PersonalRelCollection, ResponsibilityCollection, WorkrelCollection —
  // all verified via each subdomain's own `*.service.ts`.
  collections: ['memberships', 'reservations', 'ownerships', 'invitations', 'transfers', 'personal-rels', 'responsibilities', 'workrels'],
  menu: [
    subjectsMenuParent([
      // The member list of the tenant's own org (2026-11-23, missing on la21staefa). The
      // exclusion above holds for rows with a literal org key in url and label; `@TID@` names the
      // default org (`orgs/{tenantId}`), so one shared row serves every tenant. `memberAdmin`
      // matches `c-membership`; scs keeps its own curated rows next to it. The label is the
      // existing 'Mitgliedschaften' string, so the row needs no release to be seeded.
      { key: 'membership-all', name: 'membership-all', url: '/membership/memberships/@TID@/c-membership', action: 'navigate', roleNeeded: 'memberAdmin', icon: 'people', label: '@item.membership-menu' },
      { key: 'personal-rel-all', name: 'personal-rel-all', url: '/personalrel/all/c-prel', action: 'navigate', roleNeeded: 'memberAdmin', icon: 'heart-outline', label: '@item.personal-rel-all' },
      { key: 'workrel-all', name: 'workrel-all', url: '/workrel/all/c-wrel', action: 'navigate', roleNeeded: 'memberAdmin', icon: 'work', label: '@item.workrel-all' },
      { key: 'responsibility-all', name: 'responsibility-all', url: '/responsibility/all/c-responsibility', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'target', label: '@item.responsibility-all' },
    ]),
    // NOTE (2026-08-24): `ownerships-all` / `reservation-all` / `transfer-all` used to be
    // declared HERE, under a co-declared `resourceMenuParent()`. They were moved to the
    // `resource` block so that `resource-menu` has exactly ONE owner. Reason: `isVisible`
    // in `MenuStore` is "ANY owning block effective", so a tenant with `relationship` ON and
    // `resource` OFF still rendered the whole Ressourcen accordion (verified on `elab`).
    // The routes those three point at (`/ownership`, `/reservation`, `/transfer`) still
    // belong to THIS block's route fragment — `resource` already carries
    // `dependsOn: ['relationship']`, which is what makes that legal.
    // Live child of the tenant-bespoke `event-menu-scs` grouping (own name literally embeds
    // "scs", same class as `sport-menu`), NOT of any generic shared parent — but the entry
    // itself is generic (no tenant/org key in its own url), same shape as `logbuch` on the
    // `geo` block above. Ruled (same precedent): stays a top-level entry here, the intended
    // model for a fresh tenant; `scs`'s current nesting under its own bespoke event menu is
    // pre-existing tenant curation, not evidence against cataloguing it as this block's own.
    // Nested under «Termine und Aufgaben» since 2026-11-21 — see `calendarTasksMenuParent`.
    calendarTasksMenuParent([
      { key: 'invitation-all', name: 'invitation-all', url: '/invitation/all/c-invitation', action: 'navigate', roleNeeded: 'eventAdmin', icon: 'login', label: '@item.invitation-all' },
    ]),
    // `contextMenuName` wrapper for the `membership` route (`view: 'mcat'`, the full
    // membership admin list). `c-groupmembers` (below) is the SEPARATE wrapper for the
    // `contact` route (`view: 'contact'`) — app.routes.ts gives MembershipList two distinct
    // top-level paths with different `data.view`, and each gets its own live context doc.
    { key: 'c-membership', name: 'c-membership', url: '', action: 'context', roleNeeded: 'memberAdmin', icon: 'help-circle', label: '', children: [
      { key: 'member-add', name: 'member-add', url: 'memberAdd', action: 'call', roleNeeded: 'registered', icon: 'person-add', label: '@item.member-add' },
      { key: 'membership-add', name: 'membership-add', url: 'add', action: 'call', roleNeeded: 'registered', icon: 'add-circle', label: '@item.membership-add' },
      { key: 'membership-copyemail', name: 'membership-copyemail', url: 'copyEmailAddresses', action: 'call', roleNeeded: 'memberAdmin', icon: 'copy', label: '@item.membership-copyemail' },
      { key: 'comm-center', name: 'comm-center', url: 'commCenter', action: 'call', roleNeeded: 'memberAdmin', icon: 'send', label: '@item.comm-center' },
      // «Export …» (2026-11-28): one row opens the picker of the export kinds, which says what each file contains. It replaces
      // the single export rows; `scripts/migrate-membership-menus.mjs` brings the live docs in line.
      { key: 'membership-export', name: 'membership-export', url: 'export', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.membership-export' },
      { key: 'maint-divider-member', name: 'maint-divider-member', url: '', action: 'divider', roleNeeded: 'memberAdmin', icon: 'help-circle', label: '@item.maint-divider-member' },
      // «Datumsanalyse»: members by date of birth, death, entry or exit; `scripts/seed-date-analysis-menu.mjs` adds it to the live docs.
      { key: 'membership-date-analysis', name: 'membership-date-analysis', url: 'dateAnalysis', action: 'call', roleNeeded: 'memberAdmin', icon: 'calendar', label: '@item.membership-date-analysis' },
      { key: 'membership-old-juniors', name: 'membership-old-juniors', url: 'oldJuniors', action: 'call', roleNeeded: 'memberAdmin', icon: 'checkbox-circle-double', label: '@item.membership-old-juniors' },
      // «Mitglieder ohne Team» (2.133): active members in no group tagged `team`; `scripts/seed-no-team-menu.mjs` adds it to the live docs.
      { key: 'membership-no-team', name: 'membership-no-team', url: 'noTeam', action: 'call', roleNeeded: 'memberAdmin', icon: 'checkbox-circle-double', label: '@item.membership-no-team' },
      { key: 'membership-category-changes', name: 'membership-category-changes', url: 'categoryChanges', action: 'call', roleNeeded: 'memberAdmin', icon: 'checkbox-circle-double', label: '@item.membership-category-changes' },
      { key: 'membership-srv', name: 'membership-srv', url: '/membership/srv', action: 'navigate', roleNeeded: 'memberAdmin', icon: 'checkbox-circle-double', label: '@item.membership-srv' },
    ] },
    { key: 'c-groupmembers', name: 'c-groupmembers', url: '', action: 'context', roleNeeded: 'privileged', icon: 'help-circle', label: '', children: [
      { key: 'membership-add', name: 'membership-add', url: 'add', action: 'call', roleNeeded: 'registered', icon: 'add-circle', label: '@item.membership-add' },
      { key: 'membership-copyemail', name: 'membership-copyemail', url: 'copyEmailAddresses', action: 'call', roleNeeded: 'memberAdmin', icon: 'copy', label: '@item.membership-copyemail' },
      { key: 'comm-center', name: 'comm-center', url: 'commCenter', action: 'call', roleNeeded: 'memberAdmin', icon: 'send', label: '@item.comm-center' },
      { key: 'membership-export', name: 'membership-export', url: 'export', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.membership-export' },
    ] },
    { key: 'c-invitation', name: 'c-invitation', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'invitation-togglepast', name: 'invitation-togglepast', url: 'togglePast', action: 'toggle', roleNeeded: 'admin', icon: 'eye-on', label: '@item.invitation-togglepast' },
    ] },
    { key: 'c-ownership', name: 'c-ownership', url: '', action: 'context', roleNeeded: 'resourceAdmin', icon: 'help-circle', label: '', children: [
      { key: 'ownership-add', name: 'ownership-add', url: 'add', action: 'call', roleNeeded: 'resourceAdmin', icon: 'add-circle', label: '@item.ownership-add' },
      { key: 'ownership-exportraw', name: 'ownership-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'resourceAdmin', icon: 'download', label: '@item.ownership-exportraw' },
    ] },
    { key: 'c-reservations', name: 'c-reservations', url: '', action: 'context', roleNeeded: 'resourceAdmin', icon: 'help-circle', label: '', children: [
      { key: 'reservation-add', name: 'reservation-add', url: 'add', action: 'call', roleNeeded: 'resourceAdmin', icon: 'add-circle', label: '@item.reservation-add' },
      { key: 'reservation-exportraw', name: 'reservation-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'resourceAdmin', icon: 'download', label: '@item.reservation-exportraw' },
    ] },
    { key: 'c-transfers', name: 'c-transfers', url: '', action: 'context', roleNeeded: 'resourceAdmin', icon: 'help-circle', label: '', children: [
      { key: 'transfer-add', name: 'transfer-add', url: 'add', action: 'call', roleNeeded: 'resourceAdmin', icon: 'add-circle', label: '@item.transfer-add' },
      { key: 'transfer-export-raw', name: 'transfer-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'resourceAdmin', icon: 'download', label: '@item.transfer-export-raw' },
    ] },
    { key: 'c-responsibility', name: 'c-responsibility', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'responsibility-add', name: 'responsibility-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@responsibility.operation.create.label' },
      { key: 'responsibility-export-raw', name: 'responsibility-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@responsibility.operation.export.raw' },
    ] },
    { key: 'c-wrel', name: 'c-wrel', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'wrel-add', name: 'wrel-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.wrel-add' },
      { key: 'wrel-export-raw', name: 'wrel-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.wrel-export-raw' },
    ] },
    // Fix round 1 (review): was missing entirely. `personal-rel-all` (above) and its route
    // both shipped without this context wrapper, so a fresh tenant enabling `relationship`
    // would render PersonalRelList with an empty action sheet — no add, no export. Verified
    // live: `menuItems/c-prel`, roleNeeded `memberAdmin`, children `prel-add`/`prel-export-raw`.
    { key: 'c-prel', name: 'c-prel', url: '', action: 'context', roleNeeded: 'memberAdmin', icon: 'help-circle', label: '', children: [
      { key: 'prel-add', name: 'prel-add', url: 'add', action: 'call', roleNeeded: 'memberAdmin', icon: 'add-circle', label: '@item.prel-add' },
      { key: 'prel-export-raw', name: 'prel-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'contentAdmin', icon: 'download', label: '@item.prel-export-raw' },
    ] },
  ],
};

/**
 * `libs/vcard/feature` — vCard export for a person/org (`VcardExportService`,
 * `VcardExportScopeModal`). Depends on `subject` (exports a person/org's own data) and
 * `relationship` (`vcard-export.service.ts` reads `PersonalRelCollection`/`WorkrelCollection`
 * to decide export scope — verified by reading the file).
 */
const vcard: FeatureBlock = {
  id: 'vcard',
  bundle: 'members',
  label: '@tenant/util.feature.vcard.label',
  icon: 'download',
  // Core, though it lives in the `members` bundle for placement: the export action is
  // role-gated only (`resolveVcardCapability` in person/org/membership lists), has no route,
  // menu or collection of its own — so there was never a surface for enablement to gate, and
  // the menu-evidence backfill could not attribute it, leaving it unticked for scs/p13/bkg.
  // `core: true` makes it on for every tenant without a data migration; the rollout gate
  // still applies, so it stays killable.
  core: true,
  defaultAvailability: 'ga',
  dependsOn: ['subject', 'relationship'],
  // Owns no collection — reads AddressCollection (subject/address), AvatarCollection
  // (avatar, core), PersonalRelCollection/WorkrelCollection (relationship), all owned
  // elsewhere; verified by reading `vcard-export.service.ts` in full.
  collections: [],
  // No route — `VcardExportScopeModal` is opened from an ActionSheet on a person/org list,
  // never routed to directly; confirmed no `vcard` path in `app.routes.ts` and no live
  // `menuItems` doc under any name containing "vcard".
  menu: [],
};

/**
 * The contacts mirror (spec 1.159): the tenant's contacts as a read-only CardDAV address book
 * for Apple Contacts on Mac and iPhone (caller lookup). `beta`: offered only through a
 * `feature-rollout/contactsDav` doc whose `allowTenants` names the tenant (today `bka`), so no
 * club tenant — legacy or not — ever gets it by default (D-9). The functions `contactsDav` and
 * `contactsDavAdmin` check this block on every request, so switching it off ends access.
 *
 * Its one menu row lives in the person list's context menu. `c-persons` is CO-DECLARED here:
 * own fields identical to the `subject` declaration, children only this block's row — the
 * completeness spec compares own fields, not children, and `blockOwnersOfMenuKey` then gives
 * `person-contacts-dav` this block as its only owner, so the row hides wherever the block is off.
 */
const contactsDav: FeatureBlock = {
  id: 'contactsDav',
  bundle: 'members',
  label: '@tenant/util.feature.contactsDav.label',
  icon: 'tel',
  defaultAvailability: 'ga', // ga for every tenant since 2026-12-11
  dependsOn: ['subject', 'vcard'],
  collections: ['contactsDavBooks', 'carddavTokens'],
  menu: [
    { key: 'c-persons', name: 'c-persons', url: '', action: 'context', roleNeeded: 'memberAdmin', icon: 'help-circle', label: '', children: [
      { key: 'person-contacts-dav', name: 'person-contacts-dav', url: 'openContactsDav', action: 'call', roleNeeded: 'admin', icon: 'tel', label: '@item.person-contacts-dav' },
    ] },
  ],
};

/**
 * Container domain for `libs/resource/{data-access,feature,ui,util}` — a SINGLE Firestore
 * collection (`resources`) covers every resource `type` (`RESOURCE_TYPES` in
 * `resource.service.ts`: `boat`, `rboat`, `car`, `locker`, `key`, `realestate`, `pet`);
 * `ResourceList`, `RowingBoatList`, `LockerList`, `KeyList` (app.routes.ts's `/resource`,
 * `/rboat`, `/locker`, `/key`) are the same list component filtered by type, not four
 * separate domains — verified by reading `resource.service.ts` in full.
 *
 * `dependsOn: ['relationship']` — see the doc comment on `resourceMenuParent` above for why
 * (`boats-club`/`boats-private`/`keys-all`/`lockers-all` below navigate into relationship's
 * `/ownership` route).
 *
 * EXCLUDED, not modelled (verified against Firestore, task 14):
 *  - `menuItems/resource-menu-scs` — a live data quirk: its `name` FIELD is also literally
 *    "resource-menu" (only the doc id differs), but it is a tenant-bespoke reshaping for
 *    `scs` only (label "Resourcen (Schlüssel, Chäschtli...)", children include
 *    tenant-authored `res-misc`/`resource-other`) — same exclusion class as `member-menu`/
 *    `sport-menu`. `resourceMenuParent()` mirrors the OTHER, generic doc (`tenants: ['test']`).
 *  - `bh_res` (`/reservation/r_scs_default/c-reservations`) — verified to be a child of
 *    `clubareal-menu`, a scs-only tenant-bespoke parent ("Clubareal"), and its url hardcodes
 *    a specific SCS reservation resource id (`r_scs_default`) — tenant-bespoke content, not
 *    a child of `resource-menu` at all (superseding the task-13 TODO's assumption that it was).
 *  - `boat-menu` ("Ruderbetrieb und Boote") and `boathouse-menu` ("Bootshaus Projekt") — both
 *    `tenants: ['scs']`, both tenant-authored groupings mixing generic specs this block DOES
 *    catalogue (`boat-menu` lists `rboat-all`, `boats-club`, `boats-private` alongside
 *    scs-authored siblings `ruderordnung`, `fahrordnung`, `boat-info`, `boot-strategie`,
 *    `skiffplatz`, `boat-res`, `boat-maint`) with scs-only content (`boathouse-menu`'s
 *    children — `bh_history`, `bh_varianten`, `bh_org`, `bh_projekt`, `bh_plaene`,
 *    `bh_finance` — are entirely SCS boathouse-project pages, no generic sibling at all).
 *    Same tenant-bespoke-grouping exclusion as `member-menu`/`sport-menu`: the parent DOCS
 *    are excluded, not the generic specs they happen to also reference — `rboat-all`/
 *    `boats-club`/`boats-private` are still catalogued here, just under `resourceMenuParent`,
 *    not under a redeclaration of `boat-menu`.
 */
const resource: FeatureBlock = {
  id: 'resource',
  bundle: 'events',
  label: '@tenant/util.feature.resource.label',
  icon: 'hammer',
  defaultAvailability: 'ga',
  dependsOn: ['relationship'],
  collections: ['resources'],
  menu: [
    resourceMenuParent([
      { key: 'resource-all', name: 'resource-all', url: 'resource/all/c-resources', action: 'navigate', roleNeeded: 'resourceAdmin', icon: 'hammer', label: '@item.resource-all' },
      { key: 'rboat-all', name: 'rboat-all', url: 'rboat/all/c-rboats', action: 'navigate', roleNeeded: 'resourceAdmin', icon: 'row_2x_side', label: '@item.rboat-all' },
      // Navigates into `relationship`'s `/ownership/...` route (hence this block's
      // `dependsOn: ['relationship']`); `c-ownership`, the context wrapper both point at,
      // is already catalogued by `relationship`.
      //
      // `scsBoats` in the url is legacy NAMING, not a tenant-specific value: it's a
      // first-class, hardcoded listId understood by `OwnershipList`/`OwnershipService` for
      // EVERY tenant, not a per-tenant config value — `OwnershipExportList` (`ownership-
      // export.ts:10`) types it as one of a fixed literal union (`'all' | 'ownerships' |
      // 'scsBoats' | 'privateBoats' | 'lockers' | 'keys'`), and `ownership.store.ts:411`
      // switches on it the same way for any tenant. Legacy-named, but genuinely generic
      // code — correct to catalogue verbatim, not a tenant leak.
      //
      // `icon: '//org.scs'` is NOT the same case — flagging as a live-data defect rather
      // than justifying it: this looks like a real scs-org storage asset path (an org
      // logo/badge), which is genuinely tenant-specific. Mirrored verbatim per the
      // mirror-rule (never invent), but a newly seeded tenant would get this literal value
      // written into their own `boats-club` doc and it would render blank there — worth a
      // decision by whoever owns menu-doc/icon hygiene, not silently "fixed" here.
      { key: 'boats-club', name: 'boats-club', url: '/ownership/scsBoats/c-ownership', action: 'navigate', roleNeeded: 'registered', icon: '//org.scs', label: '@item.boats-club' },
      { key: 'lockers-all', name: 'lockers-all', url: '/ownership/lockers/c-lockers', action: 'navigate', roleNeeded: 'resourceAdmin', icon: 'lock-closed', label: '@item.lockers-all' },
      { key: 'keys-all', name: 'keys-all', url: '/ownership/keys/c-keys', action: 'navigate', roleNeeded: 'resourceAdmin', icon: 'key', label: '@item.keys-all' },
      { key: 'boats-private', name: 'boats-private', url: '/ownership/privateBoats/c-ownership', action: 'navigate', roleNeeded: 'resourceAdmin', icon: 'b1x', label: '@item.boats-private' },
      // Moved here from `relationship` (2026-08-24) so `resource-menu` has a single owner —
      // see the note at that block's `menu[]`. Same class as `boats-club`/`lockers-all`/
      // `keys-all` above: the doc lives under `resource-menu`, the route it navigates to is
      // `relationship`'s, and `dependsOn: ['relationship']` is what makes that safe.
      { key: 'ownerships-all', name: 'ownerships-all', url: '/ownership/all/c-ownership', action: 'navigate', roleNeeded: 'resourceAdmin', icon: 'own', label: '@item.ownerships-all' },
      { key: 'reservation-all', name: 'reservation-all', url: '/reservation/all/c-reservations', action: 'navigate', roleNeeded: 'resourceAdmin', icon: 'reservation', label: '@item.reservation-all' },
      // Schadensliste: read from the reservations (damage reports and boat locks). The route admits
      // privileged too (isResourceStaffGuard), but a row has ONE roleNeeded and its parent
      // `resource-menu` is resourceAdmin anyway.
      { key: 'damage-list', name: 'damage-list', url: '/reservation/damages/c-damages', action: 'navigate', roleNeeded: 'resourceAdmin', icon: 'lock-closed', label: '@item.damage-list' },
      // Copied verbatim, including the missing leading slash — `urlResolves` matches by
      // path segment, not string prefix, so this still resolves; not "fixed" per the
      // mirror-verbatim rule.
      { key: 'transfer-all', name: 'transfer-all', url: 'transfer/all/c-transfers', action: 'navigate', roleNeeded: 'resourceAdmin', icon: 'arrow-forward', label: '@item.transfer-all' },
    ]),
    { key: 'c-damages', name: 'c-damages', url: '', action: 'context', roleNeeded: 'resourceAdmin', icon: 'help-circle', label: '', children: [
      { key: 'damage-exportraw', name: 'damage-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'resourceAdmin', icon: 'download', label: '@item.damage-exportraw' },
    ] },
    { key: 'c-resources', name: 'c-resources', url: '', action: 'context', roleNeeded: 'resourceAdmin', icon: 'help-circle', label: '', children: [
      { key: 'resource-add', name: 'resource-add', url: 'add', action: 'call', roleNeeded: 'resourceAdmin', icon: 'add-circle', label: '@item.resource-add' },
      { key: 'resource-exportraw', name: 'resource-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'resourceAdmin', icon: 'download', label: '@item.resource-exportraw' },
    ] },
    // Context menu of `BoatAllocation` (the Bootseinteilung grid). Its route carries no
    // `:contextMenuName` param, so the component hardcodes this name — renaming the doc
    // silently empties the popover. All three children are shared docs already declared by
    // other blocks (`editmode-toggle`/`print` by cms, `rboat-exportraw` by `c-rboats` below),
    // field-identical here on purpose — the shared-child pattern.
    { key: 'c-rballoc', name: 'c-rballoc', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'editmode-toggle', name: 'editmode-toggle', url: 'toggleEditMode', action: 'toggle', roleNeeded: 'registered', icon: 'edit', label: '@item.editmode-toggle' },
      { key: 'rboat-exportraw', name: 'rboat-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'resourceAdmin', icon: 'download', label: '@item.rboat-exportraw' },
      { key: 'print', name: 'print', url: 'print', action: 'call', roleNeeded: 'registered', icon: 'print', label: '@item.print' },
    ] },
    { key: 'c-rboats', name: 'c-rboats', url: '', action: 'context', roleNeeded: 'resourceAdmin', icon: 'help-circle', label: '', children: [
      { key: 'rboat-add', name: 'rboat-add', url: 'add', action: 'call', roleNeeded: 'resourceAdmin', icon: 'add-circle', label: '@item.rboat-add' },
      { key: 'rboat-exportraw', name: 'rboat-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'resourceAdmin', icon: 'download', label: '@item.rboat-exportraw' },
    ] },
    // `c-keys`/`c-lockers`: owned here (this block's own menu children), even though the
    // list screen they act on (`keys-all`/`lockers-all` above) is relationship's
    // OwnershipList filtered by type.
    { key: 'c-keys', name: 'c-keys', url: '', action: 'context', roleNeeded: 'resourceAdmin', icon: 'help-circle', label: '', children: [
      { key: 'key-add', name: 'key-add', url: 'add', action: 'call', roleNeeded: 'resourceAdmin', icon: 'add-circle', label: '@item.key-add' },
      { key: 'key-exportraw', name: 'key-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'resourceAdmin', icon: 'download', label: '@item.key-exportraw' },
    ] },
    { key: 'c-lockers', name: 'c-lockers', url: '', action: 'context', roleNeeded: 'resourceAdmin', icon: 'help-circle', label: '', children: [
      { key: 'locker-add', name: 'locker-add', url: 'add', action: 'call', roleNeeded: 'resourceAdmin', icon: 'add-circle', label: '@item.locker-add' },
      { key: 'locker-exportraw', name: 'locker-exportraw', url: 'exportRaw', action: 'call', roleNeeded: 'resourceAdmin', icon: 'download', label: '@item.locker-exportraw' },
    ] },
  ],
};

/**
 * `libs/mobility/flighttracker` — a live-flight-status lookup (`FlightTrackerService` calls
 * the `getFlightInfo` Cloud Function). Owns no Firestore collection — no persisted state,
 * purely a callable proxy; verified by reading `flighttracker.service.ts` in full.
 *
 * `defaultAvailability: 'beta'` (owner ruling 2026-12-23): off by default, on only for the tenants in
 * `feature-rollout/mobility` `allowTenants` (bkg). Every flight search spends the paid aviation API.
 */
const mobility: FeatureBlock = {
  id: 'mobility',
  bundle: 'events',
  label: '@tenant/util.feature.mobility.label',
  icon: 'airplane',
  defaultAvailability: 'beta',
  dependsOn: [],
  collections: [],
  // No longer a child of `aoc-menu` (spec 1.101 phase 1); since 2026-12-18 under «Reisen» (`travelMenuParent`).
  menu: [
    travelMenuParent([
      { key: 'flighttracker', name: 'flighttracker', url: '/flighttracker', action: 'navigate', roleNeeded: 'registered', icon: 'airplane', label: '@item.flighttracker' },
    ]),
  ],
};

/**
 * Container domain for `libs/finance/{account,accounting,asset,bill,booking,exchange-rate,
 * expense,invoice,ocr-rule,payment,period,reporting,vat-code}` — ONE block, per the same
 * container-level ruling as `subject`/`relationship`/`resource`. NOTE: that is THIRTEEN
 * subdomains, not the twelve the task brief lists — `exchange-rate` is a real 13th
 * (`ExchangeRateService`, `exchange-rates` collection) with no route and no menu of its own,
 * consumed by booking/invoice for FX conversion. Counted here so it is not mistaken for an
 * omission.
 *
 * `dependsOn`:
 *  - `subject` — invoices/bills address persons and organisations; verified by import, not
 *    assumed: `libs/finance` imports `@okr/subject-person-data-access`,
 *    `@okr/subject-org-data-access`, `@okr/subject-address-data-access` and
 *    `@okr/subject-address-util`. Both person and org live in the single `subject` block.
 *  - `pdf-template` — NOT in the task brief, added on evidence. RESTATED (task 17 fix round 1)
 *    because the original wording rested it on the wrong clause: `booking.store.ts:37` does
 *    import `DocGenerationService` from `@okr/content-pdf-template-data-access`, but a data-access
 *    service import is explicitly NOT an edge (see `chat` → `activity`, and the folder-service
 *    case recorded on `document`). The edge stands on the DATA clause instead: the
 *    `generateDocument` action (`booking.store.ts:279-317`) calls `generate({ templateId:
 *    action.templateId, … })`, and that id must name a document in `templates` — a collection
 *    whose only writer is `TemplateService`, referenced nowhere outside `libs/pdf-template`
 *    (grepped across `libs/` and `apps/`: zero hits). Templates are therefore authorable ONLY on
 *    `pdf-template`'s own routes (`/templates`, `/templates/:templateKey`). With
 *    `pdf-template` off, a tenant has no screen able to create one, so finance's document
 *    generation is not degraded but permanently dead — "X needs data only Y's screens can
 *    author", the fourth arm of the dividing line.
 *
 *  - `task` — DECLARED (task 18), discharging the TODO that stood here. `expense.store.ts:123`
 *    destructures `TaskEditModal` out of a dynamic import of the `task` feature lib, i.e.
 *    finance's own expense screen opens a COMPONENT out of another block's feature lib: the
 *    first arm of the dividing line, same shape as `subject` embedding `DocumentList`. Being a
 *    DYNAMIC import changes nothing about the edge — `dependsOn` gates the enablement
 *    selection, never module loading, and the action is on finance's own surface (the expense
 *    detail's "Aufgabe erstellen"), which is the whole test. Acyclic: `task` declares
 *    `dependsOn: []`.
 *    NOTE the lib name is spelled out here rather than written as a literal dynamic-import
 *    expression on purpose: the `lib-refs`/`gen-lib-references` scanner matches
 *    `import('@okr/…')` anywhere in a file, COMMENTS INCLUDED, and quoting that call verbatim
 *    makes it record a `tenant/util → task/feature` reference and abort on the resulting cycle.
 *
 * NO EDGE for `@okr/activity-data-access` (task 17 fix round 1 — a TODO claiming one used to
 * sit here and was wrong): `bill.service.ts:9` and `invoice.service.ts:9` inject
 * `ActivityService` purely to write audit-trail entries. That effect is invisible on finance's
 * own surface — no route and no menu row of finance's breaks without it — which is the
 * settled "no edge" case, identical to `chat` and to the folder-service finding now
 * recorded on the `document` block.
 *
 * CATALOGUED since 2026-09-15 — the double-entry accounting nav, as `accounting-menu`:
 *    the live `scsf_fibu` ("SCS Buchhaltung") / `gssf_fibu` ("GSS Buchhaltung") submenus and
 *    their `scsf_*`/`gssf_*` children stay EXCLUDED (tenant-bespoke: every url hardcodes one
 *    legal entity's accounting-tenant key, `/accounting/scs/...` vs `/accounting/gss/...`).
 *    The generic shape is the `@TID@` url token (same precedent as `album`): the route is
 *    `accounting/:accountingTenantId/...` and for the DEFAULT books the accounting tenant IS
 *    the okr tenant, so `/accounting/@TID@/journal/c-journal` is one shared document instead
 *    of a hand-authored fork per tenant. The submenu label is the i18n value
 *    "@TID_UPPER@ Buchhaltung", expanded AFTER translation by `MenuStore.translatedMenuLabel`,
 *    so `scs` reads "SCS Buchhaltung" like its bespoke original. Every row is `treasurer`.
 *    A second legal entity (GSS) keeps needing a hand-authored submenu — there is exactly one
 *    `@TID@` per tenant. `scs` therefore gets `accounting-menu` NEXT TO `scsf_fibu` on the
 *    first picker save; retiring the bespoke copy is its own decision.
 *    Since spec 1.100 the submenu has eight work-area rows (overview, journal, bills, invoices,
 *    cost, reports, closing, master data); the second set of books is reached with the
 *    switcher, so `scsf_fibu`/`gssf_fibu` leave `main_scs`.
 *    Still excluded: `invoice-my` (`/accounting/scs/invoice/my/c-invoice`, a child of
 *    `finance-menu`). The old scs-only `scsf_memberfees` (`/scsmemberfees/c-scsfees`) is no
 *    longer an exclusion: the generalized member-fee screen has its own `member-fee` block
 *    below, which ships only the `c-memberfees` context wrapper; the screen itself is the
 *    «Mitgliederbeiträge» segment of the Debitoren area (spec 1.100), not a menu row.
 *  - `finance-menu`'s four remaining live children `f_fees`, `f_pay`, `f_gss`,
 *    `f_versicherung` — all `/private/<id>/c-contentpage` CMS content pages authored by
 *    `scs`, already covered generically by the core `cms` block's route; and `finance-docs`,
 *    `action: 'browse'` pointing at an SCS-specific Nextcloud share link. Tenant-bespoke
 *    content, same exclusion class as `member-menu`/`sport-menu`.
 *  - `fibu` and `budget` — both live docs, both `action: 'divider'`, both `tenants: ['scs']`,
 *    both labelled "tbd: ..." (placeholders for unbuilt screens). `divider` is not even a
 *    member of `MenuSpec['action']`.
 *
 * DEAD LINK found and NOT invented around (report, don't fix): the `accounting/
 * :accountingTenantId` route's own default child redirects to `journal/journal-context`
 * (`app.routes.ts`), i.e. it names a `:contextMenuName` of `journal-context` — and NO live
 * `menuItems` doc by that name exists. Verified twice, by two query shapes: a name-equality
 * `IN` query returned zero hits, and a full 352-document dump of the collection masked to
 * `name`/`url`/`action` contains no `journal-context` anywhere. The live tenant-authored
 * entries (`scsf_journal`/`gssf_journal`) navigate to `.../journal/c-journal` instead and
 * work. So the redirect target is a real dead context menu: landing on bare
 * `/accounting/<tid>` renders BookingList with an empty action sheet. `c-journal` is
 * catalogued below (it is the wrapper the working urls use); the redirect is copied verbatim
 * into the route fragment, not "corrected", per the mirror rule.
 */
const finance: FeatureBlock = {
  id: 'finance',
  bundle: 'finance',
  label: '@tenant/util.feature.finance.label',
  icon: 'invoice',
  defaultAvailability: 'ga',
  dependsOn: ['subject', 'pdf-template', 'task'],
  // Every `*Collection` constant in `@okr/shared-models` reachable from this domain, in
  // subdomain order. The first seventeen are referenced by a `libs/finance/**` service
  // (AccountCollection, AccountingConfigCollection, AssetCollection, AssetCategoryCollection,
  // AssetMovementCollection, BillCollection, BookingCollection, BookingLineCollection,
  // ExchangeRateCollection, ExpenseCollection, ExpenseDocumentCollection, InvoiceCollection,
  // OcrRuleCollection, PaymentCollection, PaymentOrderCollection, PeriodCollection,
  // VatCodeCollection — grepped, not guessed).
  // `budget-versions` / `budget-lines` (BudgetVersionCollection, BudgetLineCollection) followed
  // with BudgetService (spec 1.65 phase 2).
  //
  // The last two have NO client-side reference and are listed deliberately, because this
  // array is what a later retention pass acts on and an omission there is silent data
  // retained forever:
  //  - `invoice-positions` (`InvoicePositionCollection`) — written by the Bexio replication
  //    path, and the privacy subject-data-map already treats it as personal data
  //    (`apps/functions/src/privacy/subject-data-map.ts:431` queries it by `personKey`; it
  //    carries `firstName`/`lastName`/`anonymizedAt`). Unambiguously finance's.
  //  - `ocr-results` (`OcrResultCollection`) — written and read only by Cloud Functions
  //    (`apps/functions/src/ocr/index.ts`, `apps/functions/src/booking/index.ts`, which
  //    reference it as a string literal `OCR_RESULT_COLLECTION`, which is why a grep for the
  //    shared-models constant misses it). Holds scanned-bill OCR payloads keyed by
  //    `bookingKey`/`correlationKey` — finance's, not a shared infrastructure collection.
  //
  // Since the finance split (2026-11-10, plan 2 Task 7b) the cost-accounting, expense and asset
  // collections are listed on their own blocks (`costAccounting`, `expense`, `asset` below).
  // `ocr-results` stays HERE: it is keyed by `bookingKey` and read by the booking/bill OCR path
  // (`apps/functions/src/booking/index.ts`), which is Buchhaltung, not Spesen.
  collections: [
    'accounts', 'accounting-configs',
    'bank-import-rows', 'bank-profiles', 'bank-rules',
    'bills', 'bookings', 'booking-lines', 'exchange-rates',
    'invoices', 'invoice-positions', 'ocr-results', 'payments', 'payment-orders',
    'periods', 'vat-codes',
    // spec 1.177: balances per books and year, recomputed from bookings/booking-lines by the `ledger` function
    'ledger-balances',
  ],
  menu: [
    // «Finanzen»: finance's other rows under it are tenant-bespoke (see `financeMenuParent`).
    financeMenuParent([
      // Jahresrechnungen: closed years of the app's DEFAULT books, for every member — hence no @BOOKS@ (= the selected books).
      { key: 'annual-accounts', name: 'annual-accounts', url: '/annual-accounts', action: 'navigate', roleNeeded: 'registered', icon: 'chart', label: '@item.annual-accounts' },
    ]),
    // The context wrappers below are catalogued even though NO catalogued `navigate` url points
    // at them — every live url that does is one of the excluded tenant-bespoke `scsf_*`/
    // `gssf_*` entries. They are required all the same: each is the `:contextMenuName`
    // segment of a route this block owns (`accounting/:tid/journal/:contextMenuName`,
    // `.../invoice/:listId/:contextMenuName`, `.../bill/:listId/:contextMenuName`,
    // `.../account/:contextMenuName`; `ocr-rule-context` moved to `expense` in the 2026-11-10 split). Without
    // them the tenant is never added to their `tenants[]`, `MenuService.read` returns
    // nothing, and every accounting list renders with an empty action sheet — the exact p13
    // failure mode. Note the context-wrapper test in `@okr/tenant-routes` structurally CANNOT
    // catch this class: it walks `navigate` urls for `c-*` segments, and these wrappers are
    // reachable only through a route parameter. Same precedent as `c-yearlyevents` on the `calevent` block.
    { key: 'c-journal', name: 'c-journal', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'journal-add', name: 'journal-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add', label: '@item.journal-add' },
      { key: 'journal-saldo', name: 'journal-saldo', url: 'toggleSaldo', action: 'toggle', roleNeeded: 'treasurer', icon: 'eye-on', iconAlt: 'eye-off', label: '@item.journal-saldo', labelAlt: '@item.journal-saldo_alt' },
      { key: 'journal-month-groups', name: 'journal-month-groups', url: 'toggleMonthGroups', action: 'toggle', roleNeeded: 'treasurer', icon: 'calendar', iconAlt: 'calendar', label: '@item.journal-month-groups', labelAlt: '@item.journal-month-groups_alt' },
      { key: 'journal-divider', name: 'journal-divider', url: '', action: 'divider', roleNeeded: 'treasurer', icon: 'help-circle', label: '' },
      { key: 'journal-export', name: 'journal-export', url: 'export', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.journal-export' },
      { key: 'journal-import-bexio', name: 'journal-import-bexio', url: 'importBexio', action: 'call', roleNeeded: 'treasurer', icon: 'upload', label: '@item.journal-import-bexio' },
      { key: 'journal-import-bank', name: 'journal-import-bank', url: 'importBank', action: 'call', roleNeeded: 'treasurer', icon: 'upload', label: '@item.journal-import-bank' },
    ] },
    { key: 'c-invoice', name: 'c-invoice', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'invoice-add', name: 'invoice-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add-circle', label: '@item.invoice-add' },
      { key: 'invoice-export-raw', name: 'invoice-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.invoice-export-raw' },
      { key: 'invoice-open-items', name: 'invoice-open-items', url: 'openItems', action: 'call', roleNeeded: 'treasurer', icon: 'checkmark', label: '@item.invoice-open-items' },
    ] },
    { key: 'c-bill', name: 'c-bill', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'bill-add', name: 'bill-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add', label: '@item.bill-add' },
      { key: 'bill-scan', name: 'bill-scan', url: 'scan', action: 'call', roleNeeded: 'treasurer', icon: 'scan', label: '@item.bill-scan' },
      { key: 'bill-upload', name: 'bill-upload', url: 'upload', action: 'call', roleNeeded: 'treasurer', icon: 'upload', label: '@item.bill-upload' },
      { key: 'bill-export-raw', name: 'bill-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.bill-export-raw' },
      { key: 'bill-open-items', name: 'bill-open-items', url: 'openItems', action: 'call', roleNeeded: 'treasurer', icon: 'checkmark', label: '@item.bill-open-items' },
    ] },
    { key: 'c-account', name: 'c-account', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      // Shared leaf (see `c-contentpage`): view mode navigates, edit mode opens the row's action sheet.
      { key: 'editmode-toggle', name: 'editmode-toggle', url: 'toggleEditMode', action: 'toggle', roleNeeded: 'registered', icon: 'edit', label: '@item.editmode-toggle' },
      { key: 'account-toggle-accounts', name: 'account-toggle-accounts', url: 'toggleAccounts', action: 'toggle', roleNeeded: 'treasurer', icon: 'eye-on', iconAlt: 'eye-off', label: '@item.account-toggle-accounts', labelAlt: '@item.account-toggle-accounts_alt' },
      { key: 'account-toggle-groups', name: 'account-toggle-groups', url: 'toggleGroups', action: 'toggle', roleNeeded: 'treasurer', icon: 'eye-on', iconAlt: 'eye-off', label: '@item.account-toggle-groups', labelAlt: '@item.account-toggle-groups_alt' },
      { key: 'account-toggle-cost-centers', name: 'account-toggle-cost-centers', url: 'toggleCostCenters', action: 'toggle', roleNeeded: 'treasurer', icon: 'eye-on', iconAlt: 'eye-off', label: '@item.account-toggle-cost-centers', labelAlt: '@item.account-toggle-cost-centers_alt' },
      { key: 'account-create', name: 'account-create', url: 'create', action: 'call', roleNeeded: 'treasurer', icon: 'edit', label: '@item.account-create' },
      { key: 'account-import', name: 'account-import', url: 'import', action: 'call', roleNeeded: 'treasurer', icon: 'upload', label: '@item.account-import' },
      { key: 'account-export', name: 'account-export', url: 'export', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.account-export' },
    ] },
    { key: 'c-period', name: 'c-period', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'period-create', name: 'period-create', url: 'create', action: 'call', roleNeeded: 'treasurer', icon: 'add', label: '@item.period-create' },
    ] },
    { key: 'bank-import-context', name: 'bank-import-context', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'bank-import-file', name: 'bank-import-file', url: 'import', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.bank-import-file' },
      { key: 'bank-import-apply-rules', name: 'bank-import-apply-rules', url: 'applyRules', action: 'call', roleNeeded: 'treasurer', icon: 'sync', label: '@item.bank-import-apply-rules' },
      { key: 'bank-import-post', name: 'bank-import-post', url: 'post', action: 'call', roleNeeded: 'treasurer', icon: 'checkmark', label: '@item.bank-import-post' },
    ] },
    { key: 'bank-rule-context', name: 'bank-rule-context', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'bank-rule-add', name: 'bank-rule-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add-circle', label: '@item.bank-rule-add' },
    ] },
    { key: 'bank-profile-context', name: 'bank-profile-context', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'bank-profile-add', name: 'bank-profile-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add-circle', label: '@item.bank-profile-add' },
    ] },
    // Jahresrechnungen: `/annual-accounts` has no `:contextMenuName` param, AnnualAccountsPage hardcodes this name.
    { key: 'c-annual-accounts', name: 'c-annual-accounts', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'annual-accounts-export', name: 'annual-accounts-export', url: 'exportCsv', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.annual-accounts-export' },
      { key: 'annual-accounts-pdf', name: 'annual-accounts-pdf', url: 'exportPdf', action: 'call', roleNeeded: 'registered', icon: 'document', label: '@item.annual-accounts-pdf' },
    ] },
    // Bilanz + Erfolgsrechnung share one context menu; `url` is the page method name (`onPopoverDismiss`).
    { key: 'c-report', name: 'c-report', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'report-export-csv', name: 'report-export-csv', url: 'exportCsv', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.report-export-csv' },
      { key: 'report-export-pdf', name: 'report-export-pdf', url: 'exportPdf', action: 'call', roleNeeded: 'treasurer', icon: 'document', label: '@item.report-export-pdf' },
      { key: 'report-toggle-zero', name: 'report-toggle-zero', url: 'toggleZero', action: 'call', roleNeeded: 'treasurer', icon: 'eye-on', label: '@item.report-toggle-zero' },
    ] },
    // The accounting submenu (spec 1.100): eight work areas. Each row opens the area's first
    // segment; the other screens are segments on the page (ACCOUNTING_AREAS in
    // @okr/finance-accounting-util), so they need no menu row. The 20 former rows keep their
    // documents (labels stay in the bundle) but are no longer children — migrate-accounting-menu.mjs.
    accountingMenuParent([
      // the books switcher (SCS | GSS), first in the accordion; renders only with several sets of books
      { key: 'accounting-books', name: 'accounting-books', url: '', action: 'books', roleNeeded: 'treasurer', icon: 'money', label: '@item.accounting-books' },
      { key: 'accounting-overview', name: 'accounting-overview', url: '/accounting/@BOOKS@/overview', action: 'navigate', roleNeeded: 'treasurer', icon: 'checkmark', label: '@item.accounting-overview' },
      { key: 'accounting-journal', name: 'accounting-journal', url: '/accounting/@BOOKS@/journal/c-journal', action: 'navigate', roleNeeded: 'treasurer', icon: 'list', label: '@item.accounting-journal' },
      { key: 'accounting-bills', name: 'accounting-bills', url: '/accounting/@BOOKS@/bill/all/c-bill', action: 'navigate', roleNeeded: 'treasurer', icon: 'invoice', label: '@item.accounting-bills' },
      { key: 'accounting-invoices', name: 'accounting-invoices', url: '/accounting/@BOOKS@/invoice/all/c-invoice', action: 'navigate', roleNeeded: 'treasurer', icon: 'invoice', label: '@item.accounting-invoices' },
      { key: 'accounting-reports', name: 'accounting-reports', url: '/accounting/@BOOKS@/balance/c-report', action: 'navigate', roleNeeded: 'treasurer', icon: 'chart', label: '@item.accounting-reports' },
      { key: 'accounting-closing', name: 'accounting-closing', url: '/accounting/@BOOKS@/periods/c-period', action: 'navigate', roleNeeded: 'treasurer', icon: 'calendar', label: '@item.accounting-closing' },
      { key: 'accounting-master-data', name: 'accounting-master-data', url: '/accounting/@BOOKS@/account/c-account', action: 'navigate', roleNeeded: 'treasurer', icon: 'settings', label: '@item.accounting-master-data' },
    ]),
  ],
};

/**
 * THE FINANCE SPLIT (owner decision 2026-11-10, plan 2 Task 7b): Buchhaltung, Kostenrechnung,
 * Spesen/OCR and Anlagen are separately sellable paid options (`ADD_ON_BLOCKS` in
 * `@okr/business-metering-util`), so each needs its own block. The three below were carved out of
 * `finance` with their routes, menu rows and collections; all three `dependsOn: ['finance']` (they
 * live in the treasurer's books — the accounting shell, accounts, bookings). Existing tenants with
 * `finance` in `enabledFeatures` get all three added by `scripts/migrate-finance-split.mjs`.
 *
 * `cost-accounting` — Kostenrechnung (spec 1.65): `libs/finance/cost-center` and `libs/finance/budget`
 * — cost centres, budget versions and the Soll-Ist comparison, Umlagen, and «Meine Kostenstellen».
 * The `costCenterId` on booking lines stays with the ledger (`finance`); this block is the screens and
 * their collections.
 */
const costAccounting: FeatureBlock = {
  id: 'cost-accounting',
  bundle: 'finance',
  label: '@tenant/util.feature.cost-accounting.label',
  icon: 'target',
  defaultAvailability: 'ga',
  dependsOn: ['finance'],
  collections: ['budget-lines', 'budget-versions', 'cost-allocations', 'cost-centers'],
  menu: [
    financeMenuParent([
      // «Meine Kostenstellen» (spec 1.65 §7.4): every member; the callable decides what they see.
      // @BOOKS@ = the app's default books (AppConfig.defaultAccountingTenantId, never the tenant id); only the
      // default books get this row — a second set of books (gss) has no member finance rows.
      { key: 'my-cost-centers', name: 'my-cost-centers', url: '/my-cost-centers/@BOOKS@', action: 'navigate', roleNeeded: 'registered', icon: 'moneybag', label: '@item.my-cost-centers' },
    ]),
    // Kostenstellen list (spec 1.65): *add* plus the two one-off migrations (§6.4); edit/archive live on the row's action sheet.
    { key: 'c-cost-center', name: 'c-cost-center', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'cost-center-add', name: 'cost-center-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add-circle', label: '@item.cost-center-add' },
      { key: 'cost-center-migrate-free-text', name: 'cost-center-migrate-free-text', url: 'migrate-free-text', action: 'call', roleNeeded: 'treasurer', icon: 'sync', label: '@item.cost-center-migrate-free-text' },
      { key: 'cost-center-migrate-backfill', name: 'cost-center-migrate-backfill', url: 'migrate-backfill', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.cost-center-migrate-backfill' },
    ] },
    // Budget version list (spec 1.65 phase 2): a first version of a fiscal year, and the Soll-Ist comparison; the rest lives on the row's action sheet.
    { key: 'c-budget', name: 'c-budget', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'budget-add', name: 'budget-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add-circle', label: '@item.budget-add' },
      { key: 'budget-compare', name: 'budget-compare', url: 'compare', action: 'call', roleNeeded: 'treasurer', icon: 'swap-horizontal', label: '@item.budget-compare' },
    ] },
    // Umlagen (spec 1.65 D24): the list's context menu
    { key: 'c-allocation', name: 'c-allocation', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'allocation-add', name: 'allocation-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add-circle', label: '@item.allocation-add' },
    ] },
    // The «Kostenrechnung» row of the accounting accordion (spec 1.100) opens the cost area.
    accountingMenuParent([
      { key: 'accounting-cost', name: 'accounting-cost', url: '/accounting/@BOOKS@/cost-center/c-cost-center', action: 'navigate', roleNeeded: 'treasurer', icon: 'target', label: '@item.accounting-cost' },
    ]),
  ],
};

/**
 * `expense` — Spesen/OCR: `libs/finance/expense` (members submit receipts, the treasurer approves and
 * exports) and `libs/finance/ocr-rule` (rules that pre-fill a scanned receipt). Its screen opens the
 * `task` feature's modal (`expense.store.ts`), an edge `finance` already declares.
 */
const expense: FeatureBlock = {
  id: 'expense',
  bundle: 'finance',
  label: '@tenant/util.feature.expense.label',
  icon: 'expense',
  defaultAvailability: 'ga',
  dependsOn: ['finance'],
  collections: ['expenses', 'expense-documents', 'ocr-rules'],
  menu: [
    financeMenuParent([
      { key: 'expenses', name: 'expenses', url: '/expense/my/c-expense', action: 'navigate', roleNeeded: 'registered', icon: 'expense', label: '@item.expenses' },
      { key: 'expenses-all', name: 'expenses-all', url: '/expense/all/c-expense', action: 'navigate', roleNeeded: 'treasurer', icon: 'expense', label: '@item.expenses-all' },
    ]),
    { key: 'c-expense', name: 'c-expense', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'expense-add', name: 'expense-add', url: 'add', action: 'call', roleNeeded: 'registered', icon: 'add-circle', label: '@item.expense-add' },
      // Live-data note: this doc's stale `index` string reads `a:callFunction`, but its
      // `action` FIELD — the authoritative one, and the only one `MenuSpec` models — is
      // `call`. `index` is regenerated from `name`/`action`/`okey` on every write
      // (`menuIndex` in `menu-seed.util.ts`), so the drift self-heals; mirrored off `action`.
      { key: 'expense-export', name: 'expense-export', url: 'export', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.expense-export' },
    ] },
    // Not named `c-…` — the live doc really is `ocr-rule-context` (same naming outlier class
    // as `forms-context`/`contextMenuChat`). Copied verbatim; renaming it would orphan the
    // live doc.
    { key: 'ocr-rule-context', name: 'ocr-rule-context', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'ocr-rule-add', name: 'ocr-rule-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add-circle', label: '@item.ocr-rule-add' },
      { key: 'ocr-rule-export', name: 'ocr-rule-export', url: 'export', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.ocr-rule-export' },
    ] },
  ],
};

/**
 * `asset` — Anlagen (spec 1.100): `libs/finance/asset` — the asset register and the depreciation
 * run, both segments of the «Abschluss» area of the accounting shell (no menu row of their own).
 */
const asset: FeatureBlock = {
  id: 'asset',
  bundle: 'finance',
  label: '@tenant/util.feature.asset.label',
  icon: 'invoice',
  defaultAvailability: 'ga',
  dependsOn: ['finance'],
  collections: ['assets', 'asset-categories', 'asset-movements'],
  menu: [
    // Anlagen (spec 1.100): the register's «…» menu; the route keeps its url, the list names the menu itself
    { key: 'c-asset', name: 'c-asset', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'asset-add', name: 'asset-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add-circle', label: '@item.asset-add' },
      { key: 'asset-export', name: 'asset-export', url: 'export', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.asset-export' },
    ] },
  ],
};

/**
 * `trainer-billing` — Trainer-Abrechnung (spec 1.167): `libs/finance/trainer-billing` — agreements with self-employed
 * trainers, their work entries, the monthly trainer invoice (PDF) and its Kreditor. The treasurer's page «Trainer»
 * is a child of `finance`'s accounting shell (`accounting/:accountingTenantId/trainers/…`, gated by
 * `data.featureBlock: 'trainer-billing'`); the trainer's «Meine Abrechnung» (`/trainer-billing/me`) is this
 * block's own top-level route. Its collections are written through the rules and the trainer-billing callables; the
 * catalogue change needs a functions deploy (`FEATURE_BLOCKS` is baked into `applyFeatureSelection`).
 */
const trainerBilling: FeatureBlock = {
  id: 'trainer-billing',
  bundle: 'finance',
  label: '@tenant/util.feature.trainer-billing.label',
  icon: 'invoice',
  defaultAvailability: 'ga',
  dependsOn: ['finance'],
  collections: ['trainer-agreements', 'trainer-invoices', 'trainer-profiles', 'work-entries'],
  menu: [
    // «Meine Abrechnung» (spec 1.167 §7.2–§7.4): every member; the page shows an empty state without an agreement.
    financeMenuParent([
      { key: 'my-trainer-billing', name: 'my-trainer-billing', url: '/trainer-billing/me', action: 'navigate', roleNeeded: 'registered', icon: 'invoice', label: '@item.my-trainer-billing' },
    ]),
    // The treasurer's page «Trainer»: agreements and trainer invoices of the selected books.
    accountingMenuParent([
      { key: 'accounting-trainers', name: 'accounting-trainers', url: '/accounting/@BOOKS@/trainers/all/c-trainers', action: 'navigate', roleNeeded: 'treasurer', icon: 'people', label: '@item.accounting-trainers' },
    ]),
    { key: 'c-trainers', name: 'c-trainers', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'trainer-agreement-add', name: 'trainer-agreement-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add-circle', label: '@item.trainer-agreement-add' },
    ] },
  ],
};

/**
 * `libs/relationship/membership/{data-access,feature,ui,util}` — the generalized member-fee
 * screen (`MemberFees`, `/accounting/{books}/member-fees/:contextMenuName`), reworked from the
 * scs-only `scsf_memberfees`/`c-scsfees` original per
 * `planning/specs/2026-09-17-member-fees-generic-design.md`.
 *
 * Its own block, not folded into `relationship` or `finance`: the screen READS memberships
 * (owned by `relationship`) and WRITES invoices (owned by `finance`). Attaching it to either
 * block alone would be dishonest — a tenant with `relationship` but not `finance` would get a
 * menu row that cannot work — so `dependsOn: ['relationship', 'finance']` instead.
 *
 * Menu: no menu row — since spec 1.100 the member-fee screen is the Mitgliederbeiträge segment
 * of Debitoren (the `accounting-invoices` area). Only its own
 * `c-memberfees` context-menu wrapper (`reload`/`totals`/`export`/`archive`), same pattern as
 * `finance`'s other `c-*` wrappers.
 */
const memberFee: FeatureBlock = {
  id: 'member-fee',
  bundle: 'finance',
  label: '@tenant/util.feature.member-fee.label',
  icon: 'invoice',
  defaultAvailability: 'ga',
  dependsOn: ['relationship', 'finance'],
  collections: ['member-fees'],
  menu: [
    { key: 'c-memberfees', name: 'c-memberfees', url: '', action: 'context', roleNeeded: 'treasurer', icon: 'help-circle', label: '', children: [
      { key: 'memberfees-reload', name: 'memberfees-reload', url: 'reload', action: 'call', roleNeeded: 'treasurer', icon: 'sync', label: '@item.memberfees-reload' },
      { key: 'memberfees-totals', name: 'memberfees-totals', url: 'totals', action: 'call', roleNeeded: 'treasurer', icon: 'chart', label: '@item.memberfees-totals' },
      { key: 'memberfees-export', name: 'memberfees-export', url: 'export', action: 'call', roleNeeded: 'treasurer', icon: 'download', label: '@item.memberfees-export' },
      { key: 'memberfees-archive', name: 'memberfees-archive', url: 'archive', action: 'call', roleNeeded: 'treasurer', icon: 'trash', label: '@item.memberfees-archive' },
    ] },
  ],
};

/**
 * `libs/content/esign/{data-access,feature,util}` — send a PDF out for electronic signature
 * (upload → field scan → invite signees → webhook-driven status), backed by the
 * `apps/functions/src/esign/*` callables.
 *
 * `dependsOn: []` — the task brief asked for `dependsOn: ['finance']` ONLY if signing is
 * genuinely unreachable except from finance documents. It is NOT, and the reasoning is
 * evidence-based rather than assumed:
 *  1. The route is a standalone top-level `/esign` (`isPrivilegedGuard`) rendering
 *     `EsignList` — it is not nested under `accounting/:accountingTenantId` and takes no
 *     finance parameter.
 *  2. Grepping every importer of `@okr/content-esign-feature` / `-data-access` / `-util` across
 *     `libs/` and `apps/` returns only esign's own five files plus `app.routes.ts`. No
 *     finance (or document, or cms) component opens an esign modal.
 *  3. The reverse direction is empty too: a case-insensitive grep for "esign" across
 *     `libs/finance`, `libs/pdf-template` and `libs/document` matches nothing but unrelated
 *     German/French/Spanish i18n strings containing the substring ("Design", "designa").
 *  4. `EsignSendDocumentModal` uploads an arbitrary user-picked file to Storage and scans it
 *     for form fields; nothing in its inputs references an invoice, bill or booking.
 *  5. Its own imports are `@okr/shared-*` only — no cross-domain dependency at all.
 * Signing a finance PDF is a plausible USE of the feature, but the code does not wire the
 * two together, and a dependency the code does not have would wrongly force `finance` on for
 * a tenant that only wants contracts signed.
 *
 * Live menu: a single `navigate` doc (`/esign`, `roleNeeded: contentAdmin`, icon `shield`,
 * label "E-Signature"), a CHILD of the shared root-level `docs-menu` parent since spec 1.185
 * (it used to hang under `cms-menu`). Nested via `docsMenuParent()`, not declared top-level.
 */
const esign: FeatureBlock = {
  id: 'esign',
  bundle: 'finance',
  label: '@tenant/util.feature.esign.label',
  icon: 'shield',
  defaultAvailability: 'ga',
  dependsOn: [],
  // `EsignCollection` = 'esignList' (client, `esign.service.ts`) and `EsignAuditCollection` =
  // 'esignAudit' (Cloud Functions only, `apps/functions/src/esign/esign-delete.ts` — an
  // append-only tombstone trail that must outlive the record it describes, so it is listed
  // here explicitly for the retention pass rather than left implicit).
  collections: ['esignList', 'esignAudit'],
  menu: [
    docsMenuParent([
      { key: 'esign', name: 'esign', url: '/esign', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'shield', label: '@item.esign' },
    ]),
  ],
};

/**
 * `libs/content/pdf-template/{data-access,feature,ui,util}` — Handlebars PDF templates plus the
 * headless-Chrome rendering callable (`apps/functions/src/pdf/*`), used for invoices,
 * bills, QR payment slips and CMS page exports.
 *
 * `dependsOn: []` deliberately, in the direction that surprises: pdf-template is a
 * DEPENDENCY of other blocks (`finance` declares it above; `@okr/cms-page-feature`'s
 * `page.store.ts` and `@okr/security-*-feature` also import it) and depends on nothing
 * outside `@okr/shared-*` itself. Enabling it alone is meaningful — the `/templates` admin
 * screen stands on its own.
 *
 * Live menu: a single `navigate` doc (`/templates`, `roleNeeded: contentAdmin`, icon `form`,
 * label "Templates"), a CHILD of the shared root-level `docs-menu` parent since spec 1.185
 * (it used to hang under `cms-menu`) — nested via `docsMenuParent()`, not top-level.
 */
const pdfTemplate: FeatureBlock = {
  id: 'pdf-template',
  bundle: 'finance',
  label: '@tenant/util.feature.pdf-template.label',
  icon: 'form',
  defaultAvailability: 'ga',
  dependsOn: [],
  // `TemplateCollection` = 'templates' (client, `template.service.ts`) and
  // `DocGenerationCollection` = 'docGenerations' (Cloud Functions only,
  // `apps/functions/src/pdf/generate-document.ts` — the per-render audit record). Both from
  // `@okr/shared-models`.
  collections: ['templates', 'docGenerations'],
  menu: [
    docsMenuParent([
      { key: 'templates', name: 'templates', url: '/templates', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'form', label: '@item.templates' },
    ]),
  ],
};

/**
 * `libs/content/document/{data-access,feature,ui,util}` — the tenant's file library. `DocumentList`
 * browses a folder tree of uploaded files (`/document/:listId/:contextMenuName`);
 * `DocumentsAccordion` is the embedded attachments panel that person/org/calevent/
 * membership/ownership/personal-rel edit modals render; plus the revisions modal and the
 * image picker used by CMS sections. Owns TWO collections: `docs` (`DocumentCollection =
 * 'docs'`, `document.service.ts`) and — since the 2026-08-04 merge described below —
 * `folders` (`FolderCollection = 'folders'`, `folder.service.ts`). Nothing beyond those two:
 * document revisions are an array field ON `DocumentModel`, not a collection
 * (`document-revisions.modal.ts` reads `DocumentStore`, touches no collection of its own),
 * and the file bytes live in Cloud Storage, not Firestore. Cross-checked against
 * `apps/functions/src/privacy/subject-data-map.ts`, which knows exactly these two:
 * `docs` at :549 (by `authorKey`) and `folders` at :684 (by `ownerKey`).
 *
 * `folder` WAS A SEPARATE BLOCK UNTIL 2026-08-04 AND IS NOW PART OF THIS ONE — repo owner's
 * ruling ("merge into `document`"). `libs/content/folder/{data-access,feature,ui,util}` still exists
 * and still owns the folder tree documents are filed into (`FolderModel`, the per-folder
 * `membersMayUpload` permission, breadcrumb navigation); what was removed is the separate
 * catalogue SKU, which could never be switched off independently. The evidence behind the
 * ruling, gathered in tasks 16-17 and still true:
 *  - `folder` shipped no route (`app.routes.ts` has no `folder` path) and no live `menuItems`
 *    doc of its own, and `FolderList` — its only list screen — is exported from
 *    `@okr/content-folder-feature` but imported by no component anywhere in `libs/` or `apps/` (only
 *    `whiteboard-list.ts` mentions it, in a comment, as a structural precedent). A tenant
 *    enabling `folder` alone got no user-visible surface whatsoever.
 *  - the one live wrapper carrying folder ACTIONS (`c-folder`) is dispatched by `DocumentList`
 *    and was therefore already catalogued here rather than on `folder` — see the note on that
 *    spec below.
 *  - this block declared `dependsOn: ['folder']`, so `resolveWithDeps` forced the two on
 *    together for every tenant regardless.
 *  - CONSUMER SWEEP (task 17 fix round 1 — the finding the ruling rests on): exactly THREE
 *    files outside `libs/folder` and `libs/document` import a `@okr/content-folder-*` lib —
 *    `rag-section.store.ts:17` (`cms/section`), `addresses.store.ts:22` (`subject/address`)
 *    and `group-view.page.ts:10,16` (`subject/group`) — and every one of the three imports
 *    `@okr/content-document-*` in the SAME file (`rag-section.store.ts:15-16`, `addresses.store.ts:21`,
 *    `group-view.page.ts:15,19`). The number of consumers of `folder` without `document` is
 *    ZERO. `folder` is a real API surface, but never was an independently usable feature.
 * The code coupling that made the old edge "hard, not decorative" is unchanged and now runs
 * inside one block: `document-list.ts` renders `FolderBreadcrumb` (`@okr/content-folder-ui`) in its
 * permanent toolbar and gates on `canEditFolder` (`@okr/content-folder-util`); `document.store.ts`
 * injects `FolderService`, calls `newFolderModel`, and dynamically loads `FolderEditModal`
 * out of the folder feature lib for the `addFolder` action. `DocumentList` cannot draw its own
 * header without folder code.
 *
 * `libs/folder` consequently carries a `NON_BLOCK_DOMAINS` entry in
 * `feature-catalogue.non-blocks.ts`. That is not bookkeeping: the completeness test flags any
 * `libs/<domain>/feature` directory that is neither a catalogue block nor a listed non-block,
 * and `libs/content/folder/feature` exists. `folders` moved into this block's `collections` (a plain
 * `string[]` — nothing requires a 1:1 domain↔block mapping) because that array is what the
 * retention pass acts on, and `document` is now the block gating both collections' screens.
 *
 * `dependsOn: []` — `folder` was the only entry and is now the same block. NO `activity` EDGE
 * is owed either, a finding inherited from the deleted block and still true: `folder.service.ts:11`
 * imports `ActivityService` (`@okr/activity-data-access`) and does nothing with it but
 * `activityService.log('folder', …)` at lines 36/47/54 — audit-trail writes whose effect is
 * invisible on this block's own surface. No route and no menu row here breaks without
 * `activity`, which is the settled "no edge" case (same as `finance` and `chat`).
 *
 * NOT declared although they ARE real runtime imports — `avatar` and `cms`:
 * `document.store.ts` injects `UploadService`
 * (`@okr/avatar-data-access`),
 * and `document-list.ts` renders `Menu` (`@okr/cms-menu-feature`). Both targets are
 * `core: true`, i.e. unconditionally effective for every tenant, and NO block in this
 * catalogue declares a core dependency (no core block names a non-core dependency either, except the
 * pre-existing `vcard` → `subject`/`relationship`, allowlisted in `feature-blocks.spec.ts`) —
 * following that convention rather than inventing an exception here. Declaring `avatar`
 * would additionally create a dependsOn CYCLE, because `avatar`'s own `upload.service.ts`
 * imports `DocumentService`/`buildDocumentModel` back out of this domain
 * (`resolveWithDeps` terminates on cycles, so it would not crash — it would just be an
 * unreadable statement of a mutual, always-satisfied relationship).
 *
 * MENU/ROUTE ROLE MISMATCH — RESOLVED by owner ruling R-6 (2026-08-05). This was the first
 * instance of the class to be written down: the live `document-all` doc's `roleNeeded` is
 * `contentAdmin`, while the route it navigates to was guarded by `isPrivilegedGuard`, and
 * `hasRole` (`auth.util.ts`) satisfies `privileged` from `['privileged', 'admin']` only —
 * `contentAdmin` is NOT in that list — so a contentAdmin-but-not-admin user saw the "Dokumente"
 * entry and was bounced. R-6 swapped that route guard to `isContentAdminGuard()`, so the doc's
 * declared role is now the role the route enforces, and the hygiene flag is discharged: nothing
 * is left for whoever owns menuItems data to decide here.
 *
 * ⚠️ R-6 was an ACCESS REDUCTION, not a tidy-up: `privileged` and `contentAdmin` are disjoint
 * apart from `admin`, so a privileged-only user LOST the document list. The owner was offered a
 * union guard that would have kept both and chose the swap. If someone reports that regression
 * as a bug, it is the ruling working as intended — see the guard's own comment in the route
 * catalogue (`@okr/tenant-routes`).
 */
// Named `documentBlock`, not `document`: a module-scope `const document` would shadow the
// DOM global of that name for the whole file.
const documentBlock: FeatureBlock = {
  id: 'document',
  bundle: 'documents',
  label: '@tenant/util.feature.document.label',
  icon: 'documents',
  defaultAvailability: 'ga',
  // Was `['folder']`; emptied by the owner's 2026-08-04 merge ruling — see the block comment.
  dependsOn: [],
  // `docs` + `folders` — the second arrived with the `folder` merge (2026-08-04).
  collections: ['docs', 'folders'],
  menu: [
    // Since spec 1.185 `document-all` hangs under the root-level `docs-menu` («Dokumente»)
    // (`docsMenuParent()`), no longer under `cms-menu`.
    docsMenuParent([
      // The file browser at the tenant's VIRTUAL root folder (spec 1.189): the top-level folders
      // plus every file in no existing folder, navigable down the tree with list/grid, breadcrumb
      // and filters. `root` is a listId of the existing `document/:listId/:contextMenuName` route
      // (no folders document behind it), so no new route and no new guard.
      //
      // RETIRED here 2026-12-01 (spec 1.189 phase 4, owner decision Q6): `document-all` («Alle Dokumente»,
      // the flat list, `/document/all/c-documents`) and `folder-all` («Ordner», `/folder/c-folders`). The file
      // browser covers both: «Ordner ändern» on a folder opens the same FolderEditModal (the only UI for
      // `membersMayUpload`), and `folder-add` is now in `c-documents` / `c-files`. Their routes stay for old
      // links and for elab's fork `document-all_elab` (roleNeeded `registered`, in `main_elab`), which is the
      // tenant's own row. `scripts/seed-file-browser-1189.mjs --only retire-old-rows` takes the two names out
      // of the live `docs-menu`; the documents themselves stay (the picker never deletes).
      { key: 'document-root', name: 'document-root', url: '/document/root/c-documents', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'folder-open', label: '@item.document-root' },
    ]),
    // The `:contextMenuName` wrapper `folder-all` points at. Named `c-folders` (plural) — NOT
    // `c-folder`, which is a DIFFERENT live document: the group view's "Dateien" segment hoists
    // that one from code (`group-view.page.ts`) onto a DocumentList, and its children are
    // document actions, not folder actions. Reusing the name would put the wrong action sheet
    // on both screens.
    { key: 'c-folders', name: 'c-folders', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      // The SAME shared `folder-add` document `c-folder` declares below — field-identical on
      // purpose. `FolderList.onPopoverDismiss` used to dispatch `'add'`, which would have
      // needed a second doc under the same name with a different url; it was changed to
      // `'addFolder'` instead, so one document serves both screens. Editing and deleting a
      // folder are on the per-row ActionSheet, not here.
      { key: 'folder-add', name: 'folder-add', url: 'addFolder', action: 'call', roleNeeded: 'registered', icon: 'folder', label: '@item.folder-add' },
    ] },
    // The `:contextMenuName` wrapper `document-all`'s own url points at. Verified live,
    // all 16 tenants: `action: context`, `roleNeeded: contentAdmin`, children
    // `[document-add, document-export-raw, filter-toggle]`, all generic (no tenant literal
    // in any field). NOTE the doc is named `c-documents`, NOT `c-docs` — `document-list.ts:60`
    // has a stale code comment calling it "the c-docs addFiles menu item"; no `menuItems`
    // doc named `c-docs` exists (checked two ways: a name-equality `IN` query returned
    // nothing, and an ordered range scan of every doc whose `name` sorts in [`c-d`, `c-g`)
    // returned exactly `c-documents`, `c-expense`, `c-folder`).
    { key: 'c-documents', name: 'c-documents', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      // Same shared `editmode-toggle` doc `c-contentpage` declares. `DocumentList` opens read-only
      // (tap a folder → navigate, tap a file → viewer overlay); this flips it to the action sheets.
      { key: 'editmode-toggle', name: 'editmode-toggle', url: 'toggleEditMode', action: 'toggle', roleNeeded: 'registered', icon: 'edit', label: '@item.editmode-toggle' },
      // multi-file upload, no edit modal — same shared `files-add` doc `c-folder` declares.
      // Its label→input Safari workaround keys off the NAME `files-add` (menu.ts:137), so this
      // must not be renamed. Replaced `document-add` (single doc via the edit modal), 2026-08-18.
      { key: 'files-add', name: 'files-add', url: 'addFiles', action: 'call', roleNeeded: 'registered', icon: 'upload', label: '@item.files-add' },
      // the shared `folder-add` doc (also in `c-folder`/`c-folders`): with «Ordner» retired (1.189 phase 4)
      // this is where a folder is created; `DocumentList` dispatches 'addFolder' into the folder on screen
      { key: 'folder-add', name: 'folder-add', url: 'addFolder', action: 'call', roleNeeded: 'registered', icon: 'folder', label: '@item.folder-add' },
      { key: 'document-export-raw', name: 'document-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.document-export-raw' },
      // Same ACTIVE (non-archived) `filter-toggle` doc the `calevent` block already
      // declares — field-identical here on purpose (two live docs share this name; the
      // `isArchived: true` one must not be catalogued, rule 10). See the long note on
      // `c-calevents` above.
      { key: 'filter-toggle', name: 'filter-toggle', url: 'toggleFilter', action: 'toggle', roleNeeded: 'registered', icon: 'eye-on', label: '@item.filter-toggle' },
      { key: 'maint-divider', name: 'maint-divider', url: '', action: 'divider', roleNeeded: 'admin', icon: 'help-circle', label: '@item.maint-divider' },
      { key: 'document-orphans', name: 'document-orphans', url: '/document/orphans', action: 'navigate', roleNeeded: 'admin', icon: 'document', label: '@item.document-orphans' },
    ] },
    // The context menu of a saved file view (spec 1.189 §3.6): a page of type `files`, reached by a
    // tenant-owned row `/private/<page>/c-files` that «Als Ansicht veröffentlichen» writes. Same shared
    // children as `c-documents` (field-identical), plus `files-view-edit`, which the document list hands up
    // to `FilesPage` (`hostAction`). Wrapper `contentAdmin`: members read the view, they do not change it.
    { key: 'c-files', name: 'c-files', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'files-view-edit', name: 'files-view-edit', url: 'editView', action: 'call', roleNeeded: 'contentAdmin', icon: 'settings', label: '@item.files-view-edit' },
      { key: 'editmode-toggle', name: 'editmode-toggle', url: 'toggleEditMode', action: 'toggle', roleNeeded: 'registered', icon: 'edit', label: '@item.editmode-toggle' },
      { key: 'files-add', name: 'files-add', url: 'addFiles', action: 'call', roleNeeded: 'registered', icon: 'upload', label: '@item.files-add' },
      // the shared `folder-add` doc (also in `c-folder`/`c-folders`): with «Ordner» retired (1.189 phase 4)
      // this is where a folder is created; `DocumentList` dispatches 'addFolder' into the folder on screen
      { key: 'folder-add', name: 'folder-add', url: 'addFolder', action: 'call', roleNeeded: 'registered', icon: 'folder', label: '@item.folder-add' },
      { key: 'document-export-raw', name: 'document-export-raw', url: 'exportRaw', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.document-export-raw' },
      { key: 'filter-toggle', name: 'filter-toggle', url: 'toggleFilter', action: 'toggle', roleNeeded: 'registered', icon: 'eye-on', label: '@item.filter-toggle' },
    ] },
    // `c-folder` is catalogued HERE, on `document`, despite its name — and it is catalogued
    // at all despite NO catalogued (or live) `navigate` url pointing at it and no route
    // naming it. Both decisions are evidence-based:
    //
    //  - WHY IT MUST BE CATALOGUED: it is referenced only from application CODE —
    //    `group-view.page.ts:253` (`case 'files': return 'c-folder';`) hoists it as the
    //    context menu of the group view's "Dateien" segment, which renders
    //    `<okr-document-list contextMenuName="disable">` and delegates the action sheet to
    //    the group toolbar. The wrapper-coverage test in `@okr/tenant-routes` structurally
    //    cannot see this: it walks `navigate` urls for `c-*` segments, and nothing here is
    //    a url or a route parameter. The live doc exists on `tenants: ['scs']` ONLY, so
    //    every other tenant's group "Dateien" tab already renders an empty action menu
    //    today — the exact p13 failure mode this catalogue exists to prevent. Same
    //    precedent as `c-yearlyevents` (`calevent`) and the five accounting wrappers
    //    (`finance`), both catalogued for the same reason.
    //  - WHY IT SITS ON `document` DESPITE THE NAME: decided in task 16, when `folder` was
    //    still a separate block — moot as a placement question since the 2026-08-04 merge
    //    (there is nowhere else to put it), but kept because the dispatching evidence is what
    //    a reader needs. All three children are dispatched by `DocumentList.onPopoverDismiss`
    //    (`document-list.ts:293-299`: `addFolder` → `store.addFolder()`, `addFiles` → toolbar
    //    label→input, `toggleFilter` → local signal). `FolderList` dispatches the same
    //    `addFolder` value from its own wrapper `c-folders` (added when the folder list
    //    finally got a route); the two screens share this one child document.
    { key: 'c-folder', name: 'c-folder', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'editmode-toggle', name: 'editmode-toggle', url: 'toggleEditMode', action: 'toggle', roleNeeded: 'registered', icon: 'edit', label: '@item.editmode-toggle' },
      { key: 'folder-add', name: 'folder-add', url: 'addFolder', action: 'call', roleNeeded: 'registered', icon: 'folder', label: '@item.folder-add' },
      { key: 'files-add', name: 'files-add', url: 'addFiles', action: 'call', roleNeeded: 'registered', icon: 'upload', label: '@item.files-add' },
      { key: 'filter-toggle', name: 'filter-toggle', url: 'toggleFilter', action: 'toggle', roleNeeded: 'registered', icon: 'eye-on', label: '@item.filter-toggle' },
    ] },
  ],
};

/**
 * `libs/chat/{data-access,feature,ui,util}` — the club chat, backed by a HOSTED MATRIX
 * homeserver (etke.cc), not by Firestore. `MatrixChatService` talks to `matrix-js-sdk`
 * directly and swaps a Firebase ID token for Matrix credentials through the
 * `apps/functions/src/matrix-simple/*` callables.
 *
 * NO ROUTE OF ITS OWN — verified, not assumed. `app.routes.ts` has no `chat` path and
 * imports no `@okr/chat-*` lib. The chat SCREEN is a CMS page: the live `chat` menu doc
 * navigates to `/private/chat/contextMenuChat`, i.e. cms's `private/:id/:contextMenuName`
 * route → `PageDispatcher` → `page.dispatcher.ts:53` `@case ('chat')` → `ChatPage`
 * (`libs/cms/page/feature/chat.page.ts`) → `MatrixChat` (`@okr/chat-feature`). So this
 * block's `FEATURE_ROUTES` entry is `routes: () => []` and its menu url resolves against the
 * `cms` block's route table. That is also why it declares no dependency on `cms`: `cms` is
 * `core: true`, hence unconditionally effective, and no block in this catalogue declares a
 * core dependency (same convention as the `document` block's `avatar`/`cms` note).
 *
 * `contextMenuChat` IS CATALOGUED HERE AND THE TEST CANNOT SEE IT. Three independent reasons
 * it must be, none of which the wrapper-coverage test in `@okr/tenant-routes` can catch —
 * that test walks `navigate` urls looking for segments starting with `c-`, and this doc's
 * name does not carry the `c-` prefix at all (same naming-outlier class as `forms-context`
 * below and `ocr-rule-context` on `finance`):
 *  1. it is the `:contextMenuName` segment of the live `chat` doc's own url;
 *  2. `page.dispatcher.ts:161` HOISTS it in component code as the default whenever the route
 *     carries no `:contextMenuName` (`case 'chat': return this.contextMenuName() ??
 *     'contextMenuChat'`) — the same class of code-hoisted wrapper as `c-folder` on the
 *     `document` block (task 16);
 *  3. `group-view.page.ts` reaches it through that same hoist for the group's "Chat" segment —
 *     which is why the `subject` block CO-DECLARES this same wrapper (field-identical) in its
 *     own `menu` rather than depending on `chat`. See the note there; the two copies must be
 *     kept in step.
 * Rooms are created via the ＋ button in the room list (1.95); the former `chat-room-add` row
 * was removed from the live wrapper and archived on 2026-11-23.
 *
 * WHO REACHES INTO CHAT, AND WHO DECLARES AN EDGE. Exactly 14 files outside `libs/chat` import
 * a `@okr/chat-*` lib (re-derived, fix round 1 — the first pass said "nine", which was simply
 * miscounted): 11 non-spec files under `libs/`, 2 `.spec.ts` files (`menu.store.spec.ts`,
 * `section.store.spec.ts`), and `apps/scs-app/src/app/app.config.ts:142`. NOBODY declares an
 * edge to `chat`; read this list together with the comments on the blocks named, none of which
 * tells the whole story alone:
 *  - `subject` — does NOT declare an edge; CO-DECLARES `contextMenuChat` instead. Its group
 *    view embeds `PageDispatcher` (core), not a chat component, so only a menu doc crosses the
 *    boundary. `person.store.ts:425` additionally navigates to the chat page, which is cms's
 *    route. Full argument on that block.
 *  - `relationship` — does NOT (navigates to `/private/chat/c-contentpage`, i.e. cms's own
 *    always-on wrapper).
 *  - `calevent` — does NOT (`sendMessage` only, no screen, no menu doc).
 *  - `cms` (`page`, `section`, `menu` subdomains) — `core: true`, so by the settled convention
 *    it never declares a non-core edge; note `cms/page` is the block that physically renders
 *    `MatrixChat`.
 *  - `aoc` — no longer reaches in at all: its admin screen `/aoc/chat` moved into this lib as
 *    Chat-Wartung (`/chat/maintenance`, the `chat-maintenance` row of `contextMenuChat`, spec
 *    1.101 phase 4).
 * (`avatar` is deliberately NOT in this list — fix round 1 corrected a reversed direction. No
 * `libs/avatar/**` file imports `@okr/chat-*`; the import runs the other way, see below.)
 *
 * `dependsOn: []`. `matrix-chat.service.ts:14` imports `ActivityService`
 * (`@okr/activity-data-access`) for audit-trail writes and `libs/chat/feature` imports
 * `@okr/avatar-data-access`; neither is an edge under the settled dividing line — `avatar` is
 * core, and `ActivityService.log` is a write whose effect is invisible on chat's own surface
 * (no screen and no menu row of chat's breaks without it). Fix round 1: that reading has since
 * been adopted as the convention, and the correspondingly over-broad `activity` TODOs on
 * `finance` and on the then-separate `folder` block (merged into `document` on
 * 2026-08-04) were removed.
 *
 * PRIVACY — checked, not fixed (task 17 gate): chat transfers personal data (identity,
 * message content, avatars) to a third party, and it IS already registered:
 * `PROCESSOR_CATALOGUE` (`libs/security/processing/util/.../processor-catalogue.ts`) carries
 * `key: 'matrix'` — etke.cc / Etke Lda (PT), role `processor`, `transferMechanism:
 * 'adequacyDecision'`, `dpaUrl: ''` (deliberately empty; the register's check 5 reports the
 * gap). No entry was added or invented. ONE COUPLING WORTH A DECISION, reported not acted
 * on: that entry's `enabledWhen` is `byIntegration('matrix')`, i.e. it keys off
 * `app-config.integrations.matrix`, NOT off this block being enabled — so a tenant can end up
 * with the `chat` block on and Matrix missing from its Bearbeitungsverzeichnis, or vice
 * versa. Wiring the two together is a `security` change, out of scope for a cataloguing task.
 *
 * `defaultAvailability: 'ga'` — RULED BY THE REPO OWNER on 2026-08-04 ("keep at ga"), after
 * task 17 flagged it rather than decided it. What was flagged: this is the one block in the
 * catalogue whose operation requires a self-hosted external server, a per-tenant Matrix account
 * namespace and a signed processor relationship that does not yet have a DPA, and `'internal'`
 * was the defensible alternative. THE OWNER REVIEWED THE `dpaUrl: ''` GAP DESCRIBED ABOVE ON
 * THAT DATE AND ACCEPTED IT, keeping the block generally available. Read the empty DPA as a
 * known, accepted gap — not as an unnoticed oversight — but note that it is still a real gap:
 * privacy-audit check 5 keeps reporting it, and nothing here suppresses that. Closing it means
 * filling in `dpaUrl` in `PROCESSOR_CATALOGUE`, not changing this line.
 */
const chat: FeatureBlock = {
  id: 'chat',
  bundle: 'communication',
  label: '@tenant/util.feature.chat.label',
  icon: 'chatbubbles',
  defaultAvailability: 'ga',
  dependsOn: [],
  // Genuinely empty: rooms, memberships, messages, receipts and polls all live on the Matrix
  // homeserver. Verified three ways — no `*Collection` constant from `@okr/shared-models` is
  // referenced anywhere under `libs/chat`; the `matrix-simple` Cloud Functions READ
  // collections other blocks own (`users`, `persons`, `avatars`, `groups`, memberships) and
  // write back only `groups.matrixRoomId` (`matrix-simple/shared.ts:465`, a room-id cache on
  // a `subject`-owned doc — fix round 1: the first pass said "only READ", which was false)
  // plus the `users/{uid}/fcmTokens` subcollection; and `apps/functions/src/privacy/
  // subject-data-map.ts` has no chat entry at all — consistent with the processor entry's own
  // `memberNoticeDe`, which warns members that a deletion request cannot reach chat content.
  // Writing one field onto another block's collection does not make it chat's: `collections`
  // records OWNERSHIP, and `groups` is owned (and retention-governed) by `subject`.
  collections: [],
  menu: [
    // Live root child of BOTH `main_scs` and `main_test` (not nested under any submenu), on
    // all 16 tenants — mirrored as a top-level `navigate` spec accordingly.
    { key: 'chat', name: 'chat', url: '/private/chat/contextMenuChat', action: 'navigate', roleNeeded: 'registered', icon: 'chatbubbles', label: '@item.chat' },
    // Opens the tenant's hidden club-chat group `<tenant>_all` (2.174). `@TID@` is the app tenant; the room is created on first open.
    { key: 'chat-club', name: 'chat-club', url: '/private/chat/contextMenuChat?selectedRoom=@TID@_all', action: 'navigate', roleNeeded: 'registered', icon: 'chatbubbles', label: '@item.chatClub' },
    // Not named `c-…`; see the long note above for why the wrapper-coverage test structurally
    // cannot reach this one and why it must be catalogued regardless. CO-DECLARED, verbatim,
    // on the `subject` block as well (the group view's "Chat" segment hoists this key) — the
    // supported shared-declaration pattern, folded into one Firestore write by
    // `planMenuOpsForBlocks`. Keep the two copies field-identical; the cross-block identity
    // test in `feature-catalogue.completeness.spec.ts` enforces it.
    // `registered`, not `admin`: every member may pin a room (`chat-room-pin` below), so the
    // popover itself must be reachable for them. The room-management entry keeps its own
    // `admin` gate — gate 3 of the menu skill is per row, so a member sees only the pin toggle.
    // (`chat-room-add` is gone, 1.95: rooms are created via the ＋ button in the room list.)
    { key: 'contextMenuChat', name: 'contextMenuChat', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'chat-room-edit', name: 'chat-room-edit', url: 'editRoom', action: 'call', roleNeeded: 'admin', icon: 'edit', label: '@item.chat-room-edit' },
      { key: 'chat-room-settings', name: 'chat-room-settings', url: 'editHiddenGroupChat', action: 'call', roleNeeded: 'admin', icon: 'settings', label: '@item.chat-room-settings' },
      { key: 'chat-room-pin', name: 'chat-room-pin', url: 'togglePin', action: 'toggle', roleNeeded: 'registered', icon: 'star-outline', iconAlt: 'star', label: '@item.chat-room-pin', labelAlt: '@item.chat-room-unpin' },
      { key: 'maint-divider', name: 'maint-divider', url: '', action: 'divider', roleNeeded: 'admin', icon: 'help-circle', label: '@item.maint-divider' },
      { key: 'chat-maintenance', name: 'chat-maintenance', url: '/chat/maintenance', action: 'navigate', roleNeeded: 'admin', icon: 'settings', label: '@item.chat-maintenance' },
    ] },
  ],
};

/**
 * `libs/video/*` — video calls (spec 1.187): ad-hoc calls between people and from chat rooms, on
 * the Jitsi server of spec 1.184. Paid add-on `videokonferenzen` (`ADD_ON_BLOCKS`). The gate is
 * FAIL-CLOSED (`isVideoEnabledIn` in `@okr/video-util`): on only when `enabledFeatures` lists
 * `video`, unlike the catalogue default that lets a legacy config run every block. Kiosk calls
 * (Matrix, Logbuch) stay free and are not gated by this block. Menu rows follow in a later task.
 */
const video: FeatureBlock = {
  id: 'video',
  bundle: 'communication',
  label: '@tenant/util.feature.video.label',
  icon: 'videocam',
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: ['calls'],
  menu: [],
};

/**
 * `libs/social-feed/{data-access,feature,ui}` — a three-file, four-class stub: a
 * `SocialFeedService`, a `SocialFeedList`, a `SocialPost` presentational component and a
 * `social-feed.routes.ts`.
 *
 * IT IS NOT WIRED INTO ANYTHING TODAY, and every part of that claim was checked:
 *  - `app.routes.ts` has no `feed` (or `social`) path and imports no `@okr/social-feed-*` lib;
 *  - a grep for `@okr/social-feed` across all of `libs/` and `apps/` returns ZERO hits outside
 *    `libs/social-feed` itself — no component, no store, no route table consumes it;
 *  - its own `social-feed.routes.ts` exports a `routes` array (`/feed` → `SocialFeedList`)
 *    that no application registers;
 *  - `social-feed.service.ts` fetches `http://localhost:3333/api/feed` over plain
 *    `HttpClient` — a hard-coded dev-loopback URL, not a configured backend. There is no
 *    Firestore access and no `SocialPostCollection` in `@okr/shared-models` (only the
 *    `SocialPostModel` type), hence `collections: []`.
 * It is catalogued because the completeness test requires every `libs/<domain>/feature` to be
 * either a block or an explicit non-block, and because the brief names it as one of this
 * bundle's three domains. It is a real (if unfinished) product feature rather than
 * infrastructure, so `NON_BLOCK_DOMAINS` would be the wrong home.
 *
 * `defaultAvailability: 'disabled'` — DELIBERATE, RULED BY THE REPO OWNER on 2026-08-04, NOT
 * an oversight and NOT a kill-switch pulled after a regression. If you have landed here because
 * you found a `disabled` block in the catalogue and wondered whether someone forgot to
 * flip it back: they did not. (There are TWO such blocks, both ruled on the same day — see
 * `games`, whose case differs in one respect worth reading: it owns a live route.) The ruling,
 * in the owner's terms, was that this is a
 * not-yet-completed feature that is not really used and should not appear among the features a
 * tenant can select — the evidence above (no app route, zero importers, a hard-coded
 * `http://localhost:3333/api/feed`) is exactly why. FINISH THE FEATURE FIRST, THEN RAISE THE
 * VALUE — do not raise it to make a picker row appear.
 *
 * WHY `'disabled'` AND NOT `'internal'`, which is the more obvious choice for something
 * unfinished: `resolveAvailability` (`feature-rollout.util.ts:35-40`) short-circuits `'disabled'`
 * to `offered: false` for EVERYONE, whereas `'internal'` still offers the block to any tenant an
 * operator lists in a `feature-rollout/{blockId}` doc's `allowTenants`. The owner wants it
 * unselectable, not selectively available. A rollout doc can still override this later
 * (`:29` prefers `rollout.availability` over the catalogue default in BOTH directions), so the
 * value here is a default, not a lock — it is the right shape for "not ready yet".
 *
 * D-BB-10 INTERACTION, checked rather than assumed, because it is the one way a `disabled`
 * block could leak: `effectiveFeatures` (`:55-57`) treats a legacy config (`enabled ===
 * undefined`) as "every non-`internal` block", which by construction DOES put this block into
 * `requested` and, via `resolveWithDeps`, into `withDeps`. It is `wanted` at `:63` and then
 * dropped at `:64-65`, where the `resolveAvailability` gate returns `offered: false` off this
 * very default. So the block never reaches a tenant — but note the gate at `:65`, not the
 * `requested` filter at `:56`, is the ONLY thing standing between a `disabled` default and every
 * legacy tenant on first deploy. Nothing pinned that until task 17 fix round 2; FOUR tests in
 * `feature-rollout.util.spec.ts` now do — one on `resolveAvailability` (the verdict off a
 * catalogue default, allow-list or not) and three on `effectiveFeatures` (the legacy
 * `undefined` config, an explicit enable, and a dependency drag), all three of which go red if
 * the `:65` gate is removed. Do not "simplify" the `:56` filter to cover `disabled` too without
 * reading them.
 */
const socialFeed: FeatureBlock = {
  id: 'social-feed',
  bundle: 'communication',
  label: '@tenant/util.feature.social-feed.label',
  icon: 'news',
  // Owner ruling 2026-08-04 — see the block comment above before changing this.
  defaultAvailability: 'ga', // ga for every tenant since 2026-12-11
  dependsOn: [],
  collections: [],
  // No live `menuItems` doc under any feed-related name. Verified with TWO query shapes, per
  // the `c-yearlyevents` lesson: a name-equality `IN` query over
  // [feed, social-feed, c-feed, ...] returned zero hits, AND two ordered range scans of the
  // whole collection — every doc whose `name` sorts in ['f','g') and in ['s','t') — contain
  // no feed/social entry (the ['f','g') scan is also what confirms there is exactly one
  // `forms-all`/`forms-context`/`forms-add` doc each, below).
  menu: [],
};

/**
 * `libs/forms/{data-access,feature,ui,util}` — the form BUILDER (`FormDefinitionList`,
 * `FormBuilderEditor`, the field-type library) plus the renderer the CMS `form` section
 * embeds. A published form is submitted through the `submitForm` callable
 * (`apps/functions/src/forms/index.ts`), which spam-checks it, optionally encrypts file
 * uploads, and writes the record to the target named on the form definition.
 *
 * `dependsOn: []` — the judgement call, argued rather than assumed. `libs/forms` imports
 * nothing outside `@okr/shared-*` except `@okr/cms-menu-feature` (the `Menu` component in
 * `form-definition-list.ts`), and `cms` is `core: true`, so by the settled convention no edge
 * is declared for it. The interesting case is the SUBMISSION TARGET, which points OUT of this
 * block: `FORM_MAPPINGS` (`libs/forms/util/src/lib/form-mappings.ts`) currently has exactly
 * two entries, `applications.default` and `applications.junior`, and BOTH write into the
 * `applications` collection — which the `subject` block owns, and whose only screen is
 * `subject`'s `/applications` route. Not declared as an edge, because the criterion is
 * "X's own routes and menus are broken without Y's", and forms' are not: the builder, the
 * `/forms` list and the rendered CMS section all work standalone, and a form definition may
 * equally use the `kind: 'url'` target, which involves `subject` not at all. STATE THE
 * CONSEQUENCE PLAINLY instead of hiding it: a tenant that enables `forms` without `subject`
 * can publish an application form whose submissions land in `applications` with no screen in
 * the app able to read them. That is a product decision (should the mapping picker be gated
 * on the target block?), flagged in the task-17 report, not silently encoded here.
 *
 * The callable additionally READS `sections`/`formDefinitions`/`responsibilities` and writes
 * `tasks` and `activities` for the notification path — `responsibilities` belongs to
 * `relationship`, `tasks`/`activities` to the still-uncatalogued `task`/`activity` domains.
 * Those are Cloud-Function-side effects with no screen of forms' behind them, so they are
 * likewise not edges; noted so a later reader does not mistake the omission for an oversight.
 *
 * GUARD/MENU ROLE MISMATCH — RESOLVED by owner ruling R-5 (2026-08-05). The live `forms-all`
 * doc's `roleNeeded` is `contentAdmin`, while the `/forms` route required `admin`, and
 * `hasRole` (`auth.util.ts`) does not satisfy `admin` from `contentAdmin` — so a
 * contentAdmin-but-not-admin user saw the "Formulare" entry and was bounced. R-5 swapped the
 * route guard to `isContentAdminGuard()`, so the doc's declared role is the role the route
 * enforces and the hygiene flag is discharged. No one lost access: `admin` satisfies
 * `contentAdmin` in the same allow-list.
 *
 * SEPARATE AND STILL TRUE in the live app: `app.routes.ts` writes that guard as an UNCALLED
 * factory, which enforces nothing, so `/forms` — the whole form builder, including every form
 * definition's field config and encryption setup — is open to any authenticated user until the
 * composed route table replaces that file. The route fragment in `@okr/tenant-routes` has it
 * written called; see the comment there.
 */
const forms: FeatureBlock = {
  id: 'forms',
  bundle: 'communication',
  label: '@tenant/util.feature.forms.label',
  icon: 'form',
  defaultAvailability: 'ga',
  dependsOn: [],
  // `FormDefinitionCollection` = 'formDefinitions' (`@okr/shared-models`, used by
  // `form-definition.service.ts`) is the only collection the client touches.
  //
  // `rateLimits` has NO client-side reference and is listed deliberately, on the same
  // reasoning as `ocr-results` on the `finance` block: this array is what a later retention
  // pass acts on, and an omission there is data retained forever in silence. It is written
  // ONLY by `submitForm`'s `checkRateLimit` (`apps/functions/src/forms/index.ts:166` — the
  // sole reference to this name anywhere in the repo; the unrelated `_rateLimits` collection,
  // with a leading underscore, belongs to the PDF and public-API limiters). Each doc holds a
  // hashed IP and user agent plus an `expiresAt`, i.e. pseudonymised personal data with a
  // self-expiry — but the expiry is a field, not an enforced TTL policy, so it belongs on
  // forms' ledger rather than nobody's.
  //
  // Submission records themselves are NOT listed: they are written into whatever collection
  // the form definition's target names (today always `applications`, owned by `subject` — see
  // the block comment), so listing them here would claim ownership of another block's data.
  collections: ['formDefinitions', 'rateLimits'],
  menu: [
    // Verified live: `forms-all` is a CHILD of the shared `cms-menu` parent doc — its
    // `menuItems` array reads `[..., 'templates', 'forms-all', 'esign']`. Nested via
    // `cmsMenuParent()` accordingly, never top-level (rule 2: mirror the live TREE SHAPE).
    // Present on all 16 tenants.
    cmsMenuParent([
      { key: 'forms-all', name: 'forms-all', url: '/forms/all/forms-context', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'list', label: '@main.cms.forms' },
    ]),
    // The `:contextMenuName` wrapper `forms-all`'s own url points at. Not named `c-…`, so the
    // wrapper-coverage test does not see it either (same outlier class as `contextMenuChat`
    // above and `ocr-rule-context` on `finance`); catalogued explicitly. Verified live on all
    // 16 tenants: `action: context`, `roleNeeded: privileged`, exactly one child.
    { key: 'forms-context', name: 'forms-context', url: '', action: 'context', roleNeeded: 'privileged', icon: 'help-circle', label: '', children: [
      { key: 'forms-add', name: 'forms-add', url: 'add', action: 'call', roleNeeded: 'privileged', icon: 'add-circle', label: '@context.forms.add' },
    ] },
  ],
};

// consent: judged CORE, not `members`. The cookie notice (`@okr/consent-ui`'s CookieBanner +
// `@okr/consent-data-access`) is wired into every tenant app's root (`okr-root.ts`) and can reach
// every visitor — including anonymous, pre-login. Whether it shows, and what it says, is NOT this
// block's switch: since Google Analytics was removed (2026-11-19) the banner is a notice the
// tenant admin turns on and words in AOC «Datenschutz» (`app-config.cookieBannerEnabled`,
// `cookieBannerText`; default off). The block stays core so that setting is always reachable.
// It owns no Firestore collection (the acknowledgement lives in `localStorage` via CONSENT_KEY)
// and no route (a banner component plus the AOC card's operation, not a routable screen).
const consent: FeatureBlock = {
  id: 'consent',
  bundle: 'core',
  label: '@tenant/util.feature.consent.label',
  icon: 'lock-closed',
  core: true,
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: [],
  menu: [],
};

/**
 * `libs/activity/{data-access,feature,util}` — the tenant's AUDIT TRAIL. `ActivityService.log`
 * appends one `ActivityModel` row per meaningful mutation; `ActivityList` (`/activity`,
 * admin-only) is the screen that reads them back, and `ActivityViewModal` renders a single
 * entry.
 *
 * `dependsOn: []`, and — the point worth understanding — NOTHING DEPENDS ON IT EITHER, by the
 * settled rule rather than by omission. THIRTY-FIVE files under `libs/` outside `libs/activity`
 * import `@okr/activity-data-access` (34 sources + `menu.store.spec.ts`), spread over twelve
 * domains: auth, calevent, chat, cms, finance, folder, instruments, relationship, resource,
 * subject, task, user. Counted and re-derived rather than eyeballed, and so is the next claim:
 * `ActivityService` is the ONLY symbol any of them imports from the lib, and across all 35 files
 * it is called in exactly two ways — `activityService.log(…)` (95 call sites) and
 * `activityService.logAuth(…)` (6: five in `auth`, plus `libs/cms/menu/feature`'s
 * `menu.store.ts:305`, the log-out entry in the main menu). COUNT THEM THE SAME WAY IF YOU
 * RECHECK, or you will get different numbers and think the comment rotted: both figures EXCLUDE
 * `libs/tenant`, whose only hits are prose in this very file — a bare
 * `grep -rn "activityService\.log(" libs` returns 97, of which two are the comment you are
 * reading and the folder-service note on the `document` block further up (it moved there with
 * the 2026-08-04 merge; the hit count is unchanged). Neither verb has a single call in a
 * `.spec.ts`. BOTH VERBS are audit-trail WRITES whose effect is invisible on the calling block's
 * own surface, which is the "no edge" side of the dividing line recorded in the series
 * conventions. That holds for the one non-`auth` `logAuth` site too: it records a log-out from
 * the main menu, gates nothing, and `cms` is `core: true` in any case.
 * Two `TODO`s claiming an edge was owed (on `finance` and on the then-separate `folder` block,
 * since merged into `document`) were retracted in task 17 for exactly this reason; cataloguing
 * this block does not reopen them.
 *
 * STATE THE CONSEQUENCE PLAINLY rather than let the empty `dependsOn` imply the opposite: this
 * block gates the SCREEN, never the logging. `ActivityService` ships in every bundle and keeps
 * writing to `activities` whatever a tenant selects, so a tenant with `activity` switched off
 * accumulates an audit trail it has no screen to read. That is the correct trade (an audit
 * trail a tenant can silently disable would be worse than useless), but it means `collections`
 * below is load-bearing for the retention pass even for tenants that never enable the block.
 *
 * SECOND WAY THE DATA IS REACHABLE WITHOUT THIS BLOCK, checked rather than assumed:
 * `activities-section.store.ts:14` (`libs/cms/section/feature`) imports `ActivityViewModal`
 * from `@okr/activity-feature` — a COMPONENT crossing the boundary, which for any non-core
 * block would be an edge. `cms` is `core: true`, so by the settled convention it declares no
 * non-core dependency (see the long note on the `cms` block), and the CMS `activities` section
 * therefore renders activity entries on a content page for every tenant regardless. Flagged as
 * a product question — should a tenant without `activity` be offered that section? — not
 * silently encoded as a dependency.
 */
const activity: FeatureBlock = {
  id: 'activity',
  bundle: 'special',
  label: '@tenant/util.feature.activity.label',
  icon: 'history',
  defaultAvailability: 'ga',
  dependsOn: [],
  // `ActivityCollection` = 'activities' (`@okr/shared-models`, `activity.model.ts:43`), written
  // by `activity.service.ts` and read by `activity.store.ts`. The only collection this domain
  // touches — grepped, not assumed.
  collections: ['activities'],
  // No context wrapper is owed: `/activity` takes no `:contextMenuName` segment and
  // `ActivityList` binds no `okr-menu` at all (verified — no `contextMenuName`/`menuName`
  // anywhere under `libs/activity`).
  //
  // Spec 1.101 phase 5: `activity-all` left `aoc-menu` and the catalogue — System-Aktivitäten is a
  // card on the AOC hub (Betrieb), which links /activity directly. A top-level row is not an
  // option: `rootNavKeys` would append an admin log screen to every tenant's sidebar.
  menu: [],
};

/**
 * `libs/project/task/{data-access,feature,ui,util}` — the shared todo list. `TaskList` renders both the
 * tenant-wide list (`/task/all/c-tasks`) and a member's own (`/task/my/c-tasks`), and is ALSO
 * embedded, un-routed, in two other places: the group view's "Aufgaben" segment
 * (`group-view.page.ts:18`) and, through `TaskEditModal`, finance's expense screen
 * (`expense.store.ts:123`) and the CMS `tasks` section (`tasks-section.store.ts:14`).
 *
 * `dependsOn: []` — verified by listing every `@okr/*` import under `libs/project/task`: `@okr/project-task-*`,
 * `@okr/shared-*`, `@okr/comment-feature`, `@okr/cms-menu-feature`, `@okr/avatar-*` (three
 * `core: true` blocks, which by the settled convention are never declared) and
 * `@okr/activity-data-access` (`task.service.ts` — `ActivityService.log`, the settled no-edge
 * class). Since spec 1.88 `task-feature` (`task-edit.modal.ts`) also imports the core
 * `@okr/system-workflow-*` libs (approval decision card, `ApprovalService`) — the workflow libs are
 * core, so no block edge is needed. Notably NO `@okr/subject-*` import, which is what makes the reverse edge safe.
 *
 * WHO DEPENDS ON THIS BLOCK, and who deliberately does not — read together, none tells the
 * whole story alone:
 *  - `subject` — DOES (task 18). Its group view embeds `TaskList` itself. Full argument on that
 *    block; acyclic precisely because of the empty `dependsOn` above.
 *  - `finance` — DOES (task 18), discharging the TODO left there in task 15: the expense screen
 *    opens `TaskEditModal` out of this block's feature lib.
 *  - `cms` (`section`) — does NOT, and this is the interesting one: `tasks-section.store.ts`
 *    imports `TaskService`, `TaskEditModal` AND `isTask`, i.e. it both reads tasks and opens
 *    task's edit modal. That is unambiguously an edge by the dividing line — but `cms` is
 *    `core: true`, and a core block declaring a non-core dependency would drag `task` into
 *    every tenant through `resolveWithDeps` and destroy its switchability, buying nothing (the
 *    classes ship in the bundle either way). Same reasoning, same shape, as `cms` withholding
 *    its `document` edge. CONSEQUENCE, stated rather than hidden: a tenant with
 *    `task` disabled can still be given a CMS page carrying a `tasks` section, and that section
 *    will list and edit tasks with no `/task` route and no todo menu row anywhere. A product
 *    decision (should the section picker be gated on the owning block?), flagged in the task-18
 *    report — the same open question `forms` raises about its `applications` submission target.
 *  - `geo`, `relationship`, `subject/application`, `aoc` — do NOT: `trip.store.ts:15`,
 *    `membership.store.ts:20` and `application.service.ts:25` inject `TaskService` (a
 *    data-access service, the settled no-edge class — they create follow-up tasks as a side
 *    effect), and `aoc-hub.store.ts:38` imports pure helpers from `@okr/project-task-util`. No screen
 *    of theirs renders a task component. (`geo` is core anyway.)
 *
 * MENU TREE SHAPE — no generic parent exists, so both entries are TOP-LEVEL here, following the
 * `logbuch` (geo) and `invitation-all` (relationship) precedent rather than inventing a
 * grouping. Verified live: every parent that lists `task-all` is tenant-bespoke — `board-menu`
 * (`tenants: ['scs']`, label `@main.board.title`), `event-menu-scs` (`['scs']`, name embeds the
 * tenant), and `event-menu` (`['test']`); `task-my` sits only under `event-menu-scs`. The
 * ENTRIES themselves are generic (no tenant or org key in name, url or label), which is exactly
 * the `logbuch` shape: catalogue the entry, exclude the bespoke parent. A fresh tenant gets both
 * as root nav rows via `rootNavKeys()`; scs's existing curation is untouched, because
 * `planMenuOps` appends children and never replaces them.
 *
 * LIVE-DATA DEFECT FOUND, reported not worked around (and NOT the known `resource-menu` /
 * `filter-toggle` pair): TWO `menuItems` documents carry the same `name: 'event-menu'` —
 * `menuItems/event-menu` and `menuItems/info_menu` — with byte-identical content down to the
 * stale `index` string. Neither is archived. It is a third instance of the duplicate-`name`
 * class that currently makes the seeding callable throw for every tenant, and it is inert for
 * THIS catalogue only because `event-menu` is tenant-bespoke and therefore excluded. Handed to
 * the dedicated de-duplication task; nothing here works around it.
 */
const task: FeatureBlock = {
  id: 'task',
  bundle: 'special',
  label: '@tenant/util.feature.task.label',
  icon: 'todo',
  defaultAvailability: 'ga',
  dependsOn: [],
  // `TaskCollection` = 'tasks' (`@okr/shared-models`, `task.model.ts:37`) — the only collection
  // this domain touches (`task.service.ts` + `task.store.ts`, grepped). Note the `submitForm`
  // callable also writes `tasks` for its notification path (`apps/functions/src/forms/index.ts`,
  // see the `forms` block) — a Cloud-Function write into THIS block's collection, which is why
  // it is listed here and not there: `collections` records ownership, and the retention pass
  // must find `tasks` exactly once.
  collections: ['tasks', 'projects'],
  menu: [
    // Both verbatim off the live docs. `task-all` is `tenants: ['test','scs']`, `task-my`
    // `['scs']` — so most tenants have neither row today.
    // Nested under «Termine und Aufgaben» since 2026-11-21 — see `calendarTasksMenuParent`.
    calendarTasksMenuParent([
      { key: 'task-all', name: 'task-all', url: '/task/all/c-tasks', action: 'navigate', roleNeeded: 'privileged', icon: 'todo', label: '@item.task-all' },
      { key: 'task-my', name: 'task-my', url: '/task/my/c-tasks', action: 'navigate', roleNeeded: 'registered', icon: 'todo', label: '@item.task-my' },
    ]),
    // spec 3.14 — the project list (staff only, like `task-all`) and its context menu.
    // Live, `project-all` hangs in «Finanzen» (`finance-menu*`, 2026-10-10, scripts/migrate-books-token.mjs) for
    // every tenant whose root reaches finance-menu; a picker save finds it reachable there and does not
    // append it to the root again. It cannot be catalogued as a finance-menu child too (a key is never both
    // a child and a top-level spec), and kwa — no finance block — needs it owned by this block.
    { key: 'project-all', name: 'project-all', url: '/projects/all/c-projects', action: 'navigate', roleNeeded: 'privileged', icon: 'folder', label: '@item.project-all' },
    { key: 'c-projects', name: 'c-projects', url: '', action: 'context', roleNeeded: 'privileged', icon: 'help-circle', label: '', children: [
      { key: 'project-add', name: 'project-add', url: 'add', action: 'call', roleNeeded: 'privileged', icon: 'add-circle', label: '@item.project-add' },
      // budget comparison of the project list (spec 1.65 D25)
      { key: 'project-budget-view', name: 'project-budget-view', url: 'toggleBudget', action: 'toggle', roleNeeded: 'privileged', icon: 'moneybag', iconAlt: 'list', label: '@item.project-budget-view', labelAlt: '@item.project-budget-view_alt' },
    ] },
    // `c-tasks` — catalogued here, on the block whose `TaskList.onPopoverDismiss` dispatches all
    // three children (`add`, `export`, `toggleFilter`), exactly as `c-folder` sits on the
    // `document` block that dispatches it rather than on the folder domain it is named after.
    // It is reached THREE ways, only the first of which any test can see:
    // as the `:contextMenuName` segment of both urls above; hoisted in application code by the
    // group view's toolbar (`group-view.page.ts`, `case 'tasks': return 'c-tasks'`) for the
    // embedded "Aufgaben" segment; and through `subject`'s `dependsOn: [… 'task']`, which is what
    // gets this doc onto a tenant that runs member management. Unlike `c-folder`, it is NOT
    // broken in production: the live doc is already on all 16 tenants — an uncatalogued doc, not
    // an outage.
    //
    // ROLE SPREAD IS REAL, not a transcription slip: the wrapper is `privileged` while both
    // action children are `registered` (a member may add their own todo and export the list from
    // a popover they can only open in a context that already grants it). Copied verbatim.
    { key: 'c-tasks', name: 'c-tasks', url: '', action: 'context', roleNeeded: 'privileged', icon: 'help-circle', label: '', children: [
      { key: 'task-add', name: 'task-add', url: 'add', action: 'call', roleNeeded: 'registered', icon: 'add-circle', label: '@item.task-add' },
      // Live-data note, same class as `expense-export` on `finance`: this doc's stale `index`
      // string reads `a:callFunction k:test-export` (with a typo'd key), but its `action` FIELD —
      // the authoritative one, and the only one `MenuSpec` models — is `call`. `index` is
      // regenerated from `name`/`action`/`okey` on every write (`menuIndex`, `menu-seed.util.ts`),
      // so the drift self-heals; mirrored off `action`.
      { key: 'task-export', name: 'task-export', url: 'export', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.task-export' },
      // The same ACTIVE (non-archived) `filter-toggle` doc `c-calevents` and `c-documents`
      // already declare — field-identical here on purpose (two live docs share this name; the
      // `isArchived: true` one must not be catalogued, rule 10). See the long note on
      // `c-calevents`. `TaskList` binds it through `[toggleStates]="{ toggleFilter: showFilter() }"`
      // (`task-list.ts:72`), so the `toggle` action and the `toggleFilter` url are both load-bearing.
      { key: 'filter-toggle', name: 'filter-toggle', url: 'toggleFilter', action: 'toggle', roleNeeded: 'registered', icon: 'eye-on', label: '@item.filter-toggle' },
      // spec §10 — the archived-tasks toggle. `registered` (like
      // `filter-toggle`): any member may show/hide their own archived todos, same reach as
      // `task-add`/`task-export` above. `TaskList` binds it through
      // `[toggleStates]="{ toggleFilter: showFilter(), toggleArchived: store.showArchived() }"`.
      { key: 'task-archived', name: 'task-archived', url: 'toggleArchived', action: 'toggle', roleNeeded: 'registered', icon: 'history', label: '@item.task-archived' },
      // spec 1.72 §8.2/§9 — the AppConfig task settings (taskArchiveDays),
      // admin-only: `TaskList.onPopoverDismiss` case 'settings' opens
      // `TaskSettingsModal` via `TaskStore.editSettings()`.
      { key: 'task-settings', name: 'task-settings', url: 'settings', action: 'call', roleNeeded: 'admin', icon: 'settings', label: '@item.task-settings' },
    ] },
  ],
};

/**
 * Container domain for `libs/instruments/{data-access,feature,ui,util}` plus
 * `libs/instruments/whiteboard/{data-access,feature,ui,util}` — ONE block over TWO top-level
 * route paths (`/instruments`, `/whiteboard`), per the container-level granularity ruling, the
 * same shape as `resource` and `finance`.
 *
 * Two related strategy primitives: an INSTRUMENT is a declarative grid of ranked topic cards
 * (`InstrumentType` = `swot` | `pestel` | `bmc` | `eisenhower` — one collection, one renderer,
 * discriminated by `type`); a WHITEBOARD is the free canvas of stickers and labels the
 * instrument model's own doc comment deliberately keeps separate from it.
 *
 * `dependsOn: []` — every `@okr/*` import under `libs/instruments` is `@okr/instruments-*`,
 * `@okr/shared-*`, `@okr/cms-menu-feature` (`core: true`) or `@okr/activity-data-access` (the
 * settled no-edge class). ONE near-miss worth naming so a later reader does not re-open it:
 * `InstrumentTopic` carries a polymorphic `sourceType`/`sourceKey` pair documented as
 * `'task' | 'objective' | 'risk'`, i.e. a topic card may LINK to a task. That is not an edge and
 * not even a code dependency — the primitive renders a source chip from display data handed to
 * it and emits an intent; it imports nothing from `@okr/project-task-*` (grepped).
 *
 * NOTHING DEPENDS ON IT either: before this task, the only files outside `libs/instruments`
 * naming an `@okr/instruments-*` alias at all were `apps/scs-app/src/app/app.routes.ts` and the
 * two shared models (`instrument.model.ts`, `whiteboard.model.ts`, in doc comments) — plus, from
 * now on, this block's route fragment in `@okr/tenant-routes`. No other block embeds an
 * instrument or whiteboard component.
 */
const instruments: FeatureBlock = {
  id: 'instruments',
  bundle: 'instruments',
  label: '@tenant/util.feature.instruments.label',
  icon: 'target',
  defaultAvailability: 'ga',
  dependsOn: [],
  // `InstrumentCollection` = 'instruments' (`instrument.model.ts:77`) and `WhiteboardCollection`
  // = 'whiteboards' (`whiteboard.model.ts:71`), one per subdomain, both from `@okr/shared-models`
  // and both referenced by their own service + store (grepped). Topic cards and canvas items are
  // EMBEDDED arrays on those documents, not subcollections — stated explicitly in both models'
  // doc comments — so there is no third collection.
  collections: ['instruments'], // 'whiteboards' moved to the `whiteboard` block 2026-12-21
  // NO LIVE `menuItems` DOC EXISTS FOR EITHER SUBDOMAIN, and neither list screen has a context
  // wrapper — verified with two query shapes per the `c-yearlyevents` lesson, because a
  // single-shape "no doc" claim has been wrong here before:
  //  - a name-equality `IN` query over [quiz, games, instruments-all, instrument-all,
  //    whiteboard-all, c-instruments, c-whiteboards, c-whiteboard, c-instrument] returned zero
  //    hits;
  //  - three ordered range scans over the whole collection — every doc whose `name` sorts in
  //    ['i','j'), in ['w','x') and in ['c-i','c-z') — returned 11, 4 and 26 documents
  //    respectively (each well under the query's 40-60 doc limit, so none was truncated), none
  //    of them instrument- or whiteboard-related.
  // So this is genuinely `menu: []`, not an oversight. CONSEQUENCE, reported and deliberately
  // not invented around: both list routes take a `:contextMenuName` segment and `WhiteboardList`
  // renders `<okr-menu [menuName]="contextMenuName()">` from it, so until someone authors those
  // docs the screens have no add/export action and are reachable only by typing a URL.
  // (Since 2026-12-21 the four instrument lists and the whiteboard are blocks of their own —
  // `swot`, `pestel`, `bmc`, `eisenhower` and `whiteboard` below — each with its own Tools row;
  // the whiteboard block also catalogues the `c-whiteboards` context menu.) Authoring
  // them is a data change (and the values would be guesses); cataloguing invented docs would
  // seed them into all 16 tenants.
  //
  // The one exception is the Rechner (spec 1.81, 2026-10-03): `/calculator` needs no context
  // wrapper and no data, so its row is catalogued — every tenant with `instruments` enabled
  // gets it on the next picker save (after a functions deploy, FEATURE_BLOCKS is baked into
  // `applyFeatureSelection`). Any logged-in member may use it, matching `isAuthenticatedGuard`.
  //
  // The Lupe (idea `2026-10-31-lupe-idea.md`, entry `instruments/lupe`) belongs here too, by
  // owner ruling 2026-11-01: Rechner and Lupe stay INSIDE this block rather than becoming
  // blocks of their own. Same shape as the Rechner: `/lupe`, no data, no context wrapper.
  // The QR-Code generator (spec 2.29 slice 1, `/qr-code`) joins them the same way: no data, the
  // code is encoded on the device.
  //
  // ONE `tools-menu` SUBMENU, NOT FLAT ROWS (owner ruling 2026-11-02). Every instrument row
  // hangs under the «Tools» accordion so the main menu gains one row, not one per tool;
  // `rootNavKeys` attaches only the top-level `tools-menu` to `main_<tenantId>`. A new
  // instrument is one more child here. The planner never REMOVES root rows, so tenants that
  // already carried the old flat rows (bka, bkg, okr on 2026-11-02) need those keys trimmed
  // from their root by hand after the first picker save that creates `tools-menu`.
  menu: [
    toolsMenuParent([
      {
        key: 'calculator', name: 'calculator', url: '/calculator',
        action: 'navigate', roleNeeded: 'registered', icon: 'calculator', label: '@item.calculator',
      },
      {
        key: 'lupe', name: 'lupe', url: '/lupe',
        action: 'navigate', roleNeeded: 'registered', icon: 'search', label: '@item.lupe',
      },
      {
        key: 'translator', name: 'translator', url: '/translator',
        action: 'navigate', roleNeeded: 'registered', icon: 'globe', label: '@item.translator',
      },
      {
        key: 'qr-code', name: 'qr-code', url: '/qr-code',
        action: 'navigate', roleNeeded: 'registered', icon: 'qrcode', label: '@item.qrCode',
      },
    ]),
  ],
};

/**
 * THE FOUR GRID INSTRUMENTS, ONE BLOCK EACH (owner ruling 2026-12-21, spec 2.24) — SWOT,
 * PESTEL, Business Model Canvas, Eisenhower-Matrix. Each one is installable on its own and puts
 * one row into the «Tools» accordion (`tools-menu`), next to Rechner, Lupe and Übersetzer.
 *
 * This narrows the 2026-11-01 ruling «tools stay inside the `instruments` block» for these four
 * only: Rechner, Lupe and Übersetzer stay in `instruments`. Same shape as the per-game split:
 * `instruments` is the umbrella (it keeps the `instruments` + `whiteboards` collections, the
 * board route `/instruments/board/:key` and the whiteboard), and every instrument block has
 * `dependsOn: ['instruments']`, so ticking one closes the umbrella over.
 *
 * ONE COLLECTION, FOUR BLOCKS. All four types live in the one `instruments` collection,
 * discriminated by `type` (`InstrumentType`), so `collections: []` here — the collection is the
 * umbrella's. Each block owns its list route `/instruments/<type>/:contextMenuName` in
 * `FEATURE_ROUTES` (the generic `:listId` list route is gone), so a type that is switched off is
 * unreachable by url as well, not only hidden from the menu.
 *
 * `roleNeeded: 'privileged'` matches the list route's `isPrivilegedGuard`; a row a member could
 * see would open a screen that refuses them. The `:contextMenuName` segment is `none`:
 * `InstrumentList` renders no `<okr-menu>` (it adds through its own FAB), so the segment only
 * satisfies the route shape. Deliberately not a `c-*` name — that would claim a context menu
 * the catalogue does not declare (the context-wrapper coverage spec refuses it).
 */
function instrumentRow(type: 'swot' | 'pestel' | 'bmc' | 'eisenhower', icon: string): MenuSpec {
  return {
    key: `instrument-${type}`, name: `instrument-${type}`, url: `/instruments/${type}/none`,
    action: 'navigate', roleNeeded: 'privileged', icon, label: `@item.instrument-${type}`,
  };
}

const swot: FeatureBlock = {
  id: 'swot',
  bundle: 'instruments',
  label: '@tenant/util.feature.swot.label',
  icon: 'grid',
  defaultAvailability: 'ga',
  dependsOn: ['instruments'],
  collections: [],
  menu: [toolsMenuParent([instrumentRow('swot', 'grid')])],
};

const pestel: FeatureBlock = {
  id: 'pestel',
  bundle: 'instruments',
  label: '@tenant/util.feature.pestel.label',
  icon: 'globe',
  defaultAvailability: 'ga',
  dependsOn: ['instruments'],
  collections: [],
  menu: [toolsMenuParent([instrumentRow('pestel', 'globe')])],
};

const bmc: FeatureBlock = {
  id: 'bmc',
  bundle: 'instruments',
  label: '@tenant/util.feature.bmc.label',
  icon: 'company',
  defaultAvailability: 'ga',
  dependsOn: ['instruments'],
  collections: [],
  menu: [toolsMenuParent([instrumentRow('bmc', 'company')])],
};

const eisenhower: FeatureBlock = {
  id: 'eisenhower',
  bundle: 'instruments',
  label: '@tenant/util.feature.eisenhower.label',
  icon: 'time',
  defaultAvailability: 'ga',
  dependsOn: ['instruments'],
  collections: [],
  menu: [toolsMenuParent([instrumentRow('eisenhower', 'time')])],
};

/**
 * 2.24.1 WHITEBOARD (BLANK CANVAS) as a block of its own (owner request 2026-12-21), same shape as
 * the four grid instruments above: `dependsOn: ['instruments']`, bundle «Instrumente», one
 * privileged row in the «Tools» accordion. Unlike them it owns its data and its route: the
 * `whiteboards` collection and the `/whiteboard` paths moved here from the `instruments`
 * umbrella, so switching the whiteboard off locks its screens too.
 *
 * `WhiteboardList` adds boards only through its context menu (`onPopoverDismiss` handles
 * `add`), and no live `c-whiteboards` doc existed (see the `instruments` comment), so the
 * context menu is catalogued here: one `call` child `whiteboard-add`. The list ignores
 * `:listId`; `all` only fills the segment. `roleNeeded: 'privileged'` on row and context menu
 * matches the list route's `isPrivilegedGuard`.
 */
const whiteboard: FeatureBlock = {
  id: 'whiteboard',
  bundle: 'instruments',
  label: '@tenant/util.feature.whiteboard.label',
  icon: 'easel',
  defaultAvailability: 'ga',
  dependsOn: ['instruments'],
  collections: ['whiteboards'],
  menu: [
    toolsMenuParent([
      {
        key: 'whiteboard', name: 'whiteboard', url: '/whiteboard/all/c-whiteboards',
        action: 'navigate', roleNeeded: 'privileged', icon: 'easel', label: '@item.whiteboard',
      },
    ]),
    { key: 'c-whiteboards', name: 'c-whiteboards', url: '', action: 'context', roleNeeded: 'privileged', icon: 'help-circle', label: '', children: [
      { key: 'whiteboard-add', name: 'whiteboard-add', url: 'add', action: 'call', roleNeeded: 'privileged', icon: 'add-circle', label: '@item.whiteboard-add' },
    ] },
  ],
};

/**
 * 1.250 MINDMAP as a block of its own, same shape as `whiteboard`: `dependsOn: ['instruments']`, one privileged row in
 * the «Tools» accordion and the context menu that adds a map. The map itself (`/mindmap/:mindmapKey`) opens for every
 * signed-in user the rules let read it, so a shared map can be linked.
 */
const mindmap: FeatureBlock = {
  id: 'mindmap',
  bundle: 'instruments',
  label: '@tenant/util.feature.mindmap.label',
  icon: 'branch',
  defaultAvailability: 'ga',
  dependsOn: ['instruments'],
  collections: ['mindmaps'],
  menu: [
    toolsMenuParent([
      {
        key: 'mindmap', name: 'mindmap', url: '/mindmap/all/c-mindmaps',
        action: 'navigate', roleNeeded: 'privileged', icon: 'branch', label: '@item.mindmap',
      },
    ]),
    { key: 'c-mindmaps', name: 'c-mindmaps', url: '', action: 'context', roleNeeded: 'privileged', icon: 'help-circle', label: '', children: [
      { key: 'mindmap-add', name: 'mindmap-add', url: 'add', action: 'call', roleNeeded: 'privileged', icon: 'add-circle', label: '@item.mindmap-add' },
    ] },
  ],
};

/**
 * 1.239 VEKTORZEICHNUNG as a block of its own, same shape as `whiteboard`: `dependsOn: ['instruments']`,
 * bundle «Instrumente», one row «Zeichnungen» in the «Tools» accordion. It owns the `drawings` collection
 * and the `/drawing` paths (`FEATURE_ROUTES`), so switching it off locks its screens too; the `vector`
 * section type, the whiteboard item kind and the «Zeichnungen» document filter follow the block.
 *
 * `DrawingList` adds drawings only through its context menu (`onPopoverDismiss` handles `add`), so the
 * context menu `c-drawings` is catalogued here with one `call` child `drawing-add`. The list ignores
 * `:listId`; `all` only fills the segment. `roleNeeded: 'contentAdmin'` on row and context menu matches the
 * list route's `isContentAdminGuard` (ruling R2); the editor checks each drawing's own rights.
 */
const vectordraw: FeatureBlock = {
  id: 'vectordraw',
  bundle: 'instruments',
  label: '@tenant/util.feature.vectordraw.label',
  icon: 'edit',
  defaultAvailability: 'ga',
  dependsOn: ['instruments'],
  collections: ['drawings'],
  menu: [
    toolsMenuParent([
      {
        key: 'drawing', name: 'drawing', url: '/drawing/all/c-drawings',
        action: 'navigate', roleNeeded: 'contentAdmin', icon: 'edit', label: '@item.drawing',
      },
    ]),
    { key: 'c-drawings', name: 'c-drawings', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'drawing-add', name: 'drawing-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.drawing-add' },
    ] },
  ],
};

/**
 * `libs/instruments/presentation/*` — «Präsentation» (spec 2.175): a zoomable canvas with a path of stops
 * (Prezi-like), edited at `/presentation/edit/:key`, played at `/presentation/:key`, with a presenter view and
 * a print page. A block of its own under the shared «Tools» accordion, like `whiteboard`.
 *
 * Any logged-in member may open the list and play a presentation (`isAuthenticatedGuard` on the fragment);
 * the context menu `c-presentations` (one `call` child `presentation-add`) is for `contentAdmin`, matching the
 * editor and presenter routes' `isContentAdminGuard()`. The list ignores `:listId`; `all` only fills the
 * segment. Icon `easel` is shared with `whiteboard`: no better name could be verified against the DB-backed set.
 */
const presentation: FeatureBlock = {
  id: 'presentation',
  bundle: 'instruments',
  label: '@tenant/util.feature.presentation.label',
  icon: 'presentation',
  defaultAvailability: 'ga',
  dependsOn: ['instruments'],
  collections: ['presentations'],
  menu: [
    toolsMenuParent([
      {
        key: 'presentation', name: 'presentation', url: '/presentation/all/c-presentations',
        action: 'navigate', roleNeeded: 'registered', icon: 'presentation', label: '@item.presentation',
      },
    ]),
    { key: 'c-presentations', name: 'c-presentations', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'presentation-add', name: 'presentation-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.presentation-add' },
    ] },
  ],
};

/**
 * `libs/instruments/clock/*` — «Uhr» (spec 3.65): Weltuhr, Wecker, Stoppuhr and Timer on one page
 * `/clock/:segment`. A block OF ITS OWN (owner ruling 2026-12-21), not a row of `instruments`: unlike Rechner,
 * Lupe and Übersetzer it reads data (the tenant's locations for the Weltuhr) and calls a paid API (Google Time
 * Zone through `getTimezone`), so a tenant may want it — or not — on its own. Its one row still hangs under the
 * shared «Tools» accordion (`toolsMenuParent`, field-identical with the other owners).
 *
 * `bundle: 'instruments'` lists it under «Tools» in the picker. `dependsOn: ['geo']`: a Weltuhr row IS a
 * `LocationModel`, picked with the location selector. No collection: every list (Weltuhr, Messprotokoll,
 * «Zuletzt») is in the device's local storage (Decisions 2). Any logged-in member may use it, matching
 * `isAuthenticatedGuard`. The context menu `c-clock` carries the page's actions as `call` rows whose url is the
 * page method. The catalogue reaches `applyFeatureSelection` only with a functions deploy.
 */
const clock: FeatureBlock = {
  id: 'clock',
  bundle: 'instruments',
  label: '@tenant/util.feature.clock.label',
  icon: 'time',
  defaultAvailability: 'ga',
  dependsOn: ['geo'],
  collections: [],
  menu: [
    toolsMenuParent([
      { key: 'clock', name: 'clock', url: '/clock', action: 'navigate', roleNeeded: 'registered', icon: 'time', label: '@item.clock' },
    ]),
    { key: 'c-clock', name: 'c-clock', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'clock-add-place', name: 'clock-add-place', url: 'addWorldClock', action: 'call', roleNeeded: 'registered', icon: 'location', label: '@item.clock-add-place' },
      { key: 'clock-add-alarm', name: 'clock-add-alarm', url: 'addAlarm', action: 'call', roleNeeded: 'registered', icon: 'alarm', label: '@item.clock-add-alarm' },
      { key: 'clock-log', name: 'clock-log', url: 'showMeasurementLog', action: 'call', roleNeeded: 'registered', icon: 'list', label: '@item.clock-log' },
      { key: 'clock-log-export', name: 'clock-log-export', url: 'exportMeasurementLog', action: 'call', roleNeeded: 'registered', icon: 'download', label: '@item.clock-log-export' },
    ] },
  ],
};

/**
 * THE `games` DOMAIN, SPLIT PER GAME (owner ruling 2026-09-27) — read this before adding a game.
 *
 * `libs/games` is a container domain with no `libs/games/feature` of its own: every game is a
 * subdomain (`quiz`, `zip`, …). Until 2026-09-27 one `games` block covered all of it, per the
 * one-block-per-container-domain ruling. That ruling is now overridden FOR THIS DOMAIN ONLY,
 * because games are independently sellable in a way finance subdomains are not: a tenant wants
 * Zip without the quiz, and the next game must not arrive as a silent addition to a SKU someone
 * already bought. `geo`/`trip` is the existing precedent for a container domain spanning more
 * than one block.
 *
 * The shape, and the ONLY thing adding a game requires:
 *
 *   games   umbrella  — no route, no menu, no collection; the group switch
 *     quiz  dependsOn ['games']  → /quiz   + one child row under `games-menu`
 *     zip   dependsOn ['games']  → /zip    + one child row under `games-menu`
 *     muehle, battleship, bimaru, hearing-quiz, jasstafel, tetris, mampf, wordle, chess — same shape (added 2026-09-28/29)
 *     sudoku, memory, backgammon, klondike — same shape (added 2026-10-03)
 *     mahjong — same shape (added 2026-10-30)
 *     murdoku — same shape (added 2026-10-30)
 *
 * Every game block carries `bundle: 'games'` (since 2026-09-29), so the picker lists them
 * together under «Spiele» instead of scattering them through «Spezial».
 *
 * Game #3 is a block here, a route fragment in `FEATURE_ROUTES`, one child row in its own
 * `gamesMenuParent([...])`, and its `feature.<id>.label` + `@item.game-<id>` strings. Nothing
 * structural changes, and no other block is touched.
 *
 * COMPLETENESS STILL PASSES because `games` remains a block id:
 * `feature-catalogue.completeness.spec.ts` resolves `libs/<domain>/feature` at the TOP level
 * (`libs/games/zip/feature` reports as `games`), so the umbrella is what classifies the domain.
 * Deleting the umbrella in favour of `games-quiz`/`games-zip` ids would fail that test and
 * rename an immutable SKU key — do not.
 */
/**
 * The Spiele UMBRELLA. It ships no route, no collection and no menu of its own — its whole
 * job is to group the games and to be the thing a tenant switches off to remove all of them
 * at once. Each individual game is its own block (`quiz`, `zip`, …) with
 * `dependsOn: ['games']`, so ticking a game closes this one over automatically and this one
 * cannot be switched off while a game is still running (`holdersOf` → the picker's `required`
 * state).
 *
 * WHY THE ID STAYS `games` THOUGH ITS MEANING CHANGED. Until 2026-09-27 this block WAS the
 * quiz — one block for the whole `libs/games` container domain, per the one-block-per-domain
 * ruling, with `label` "Quiz". Splitting per game could have renamed it to `quiz`, but `id` is
 * an immutable SKU key (D-BB-5), so the id stays and the quiz moved to a NEW `quiz` block
 * instead. Repurposing it is safe rather than merely legal: the block has been `disabled`
 * since 2026-08-04, and an `app-config` query on 2026-09-27 (`enabledFeatures
 * array-contains 'games'`) returned zero documents, so no tenant has ever carried this SKU.
 *
 * This block deliberately declares NO menu. The `games-menu` parent is declared by each GAME
 * block instead (the shared-parent pattern, see `cms-menu`/`aoc-menu` above) — declaring it
 * here too would append an empty "Spiele" accordion to the root nav of any tenant that has
 * the umbrella on but no game enabled.
 */
const games: FeatureBlock = {
  id: 'games',
  bundle: 'games',
  label: '@tenant/util.feature.games.label',
  icon: 'play',
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: [],
  menu: [],
};

/**
 * The `games-menu` parent — the "Spiele" row in the main menu, one `sub` accordion holding one
 * row per ENABLED game.
 *
 * Every game block re-declares this node field-identically, differing only in `children`. That
 * is the documented shared-parent pattern (`cmsMenuParent`/`aocMenuParent` above) and all three
 * moving parts are already built for it: `planMenuOpsForBlocks` folds the copies into ONE
 * Firestore write, `blockOwnersOfMenuKey` resolves the parent's visibility to "ANY owning block
 * effective" so it renders as soon as one game is on, and `rootNavKeys` looks only at a block's
 * TOP-LEVEL specs, so the parent reaches `main_<tenantId>` while the children stay nested under
 * it. `feature-catalogue.completeness.spec.ts` asserts every re-declaration is field-identical —
 * if you edit one copy, edit both.
 *
 * `roleNeeded: 'registered'`: both games sit behind `isAuthenticatedGuard` and neither reads
 * tenant data, so any signed-in member may play.
 */
function gamesMenuParent(children: MenuSpec[]): MenuSpec {
  return {
    key: 'games-menu', name: 'games-menu', url: '', action: 'sub',
    roleNeeded: 'registered', icon: 'play', label: '@item.games-menu', children,
  };
}

/**
 * `libs/games/quiz/feature` — `QuizPage` + `QuizStore` at `/quiz`.
 *
 * `defaultAvailability: 'disabled'` — THE 2026-08-04 OWNER RULING STANDS, and the 2026-09-27
 * split is what finally lets it stand on its own. That ruling ("disabled — remove it") was
 * about this screen specifically: a hard-coded "NgRx Quiz" demonstration of Signal-Store state
 * management whose questions are a literal in `quiz.state.ts`, with no service, no Firestore
 * and nothing a tenant can author. It was recorded on the old whole-domain `games` block only
 * because there was no finer unit to record it on; now there is, and it lives here while the
 * umbrella and `zip` go GA. Do not read the umbrella's `'ga'` as a reversal of it.
 *
 * `dependsOn: ['games']` — the umbrella owns the Spiele grouping this block's menu row hangs in.
 */
const quiz: FeatureBlock = {
  id: 'quiz',
  bundle: 'games',
  label: '@tenant/util.feature.quiz.label',
  icon: 'help-circle',
  // Owner ruling 2026-08-04, re-affirmed at the 2026-09-27 split — see the block comment.
  defaultAvailability: 'ga', // ga for every tenant since 2026-12-11
  dependsOn: ['games'],
  // Structurally empty: no Firestore access anywhere in the domain and no `*Collection`
  // constant for it in `@okr/shared-models`.
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-quiz', name: 'game-quiz', url: '/quiz', action: 'navigate', roleNeeded: 'registered', icon: 'help-circle', label: '@item.game-quiz' },
  ])],
};

/**
 * `libs/games/zip` — `ZipPage` + `ZipStore` at `/zip`, over the pure `@okr/games-zip-util`.
 *
 * Connect the numbered cells in order with one path that fills the board; size (3-6) and
 * checkpoint count (4-10) are chosen in the page itself, so there is nothing tenant-side to
 * configure and no seed doc to write. State is in memory only — no service, no Firestore, no
 * `*Collection` constant, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'` (owner ruling 2026-09-27): unlike the quiz this is a finished
 * game rather than a state-management demo, so it is offered to every tenant.
 */
const zip: FeatureBlock = {
  id: 'zip',
  bundle: 'games',
  label: '@tenant/util.feature.zip.label',
  icon: 'game-zip',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-zip', name: 'game-zip', url: '/zip', action: 'navigate', roleNeeded: 'registered', icon: 'game-zip', label: '@item.game-zip' },
  ])],
};

/**
 * `libs/games/hearing-quiz/{data-access,feature,ui,util}` — Hörtraining for hearing-impaired
 * people (spec `2026-09-28-hearing-quiz-spec.md`, TOC 1.64): a tenant-authored tree of topics,
 * trainings and questions with recorded clips, and the listening exercise itself.
 *
 * Unlike the other games it OWNS DATA: `hearingQuizNodes` (the content, written by content
 * admins) and `hearingQuizResults` (each user's own results — health data, owner-only in
 * firestore.rules, no admin view).
 *
 * `defaultAvailability: 'beta'` + a `feature-rollout/hearing-quiz` doc with
 * `allowTenants: ['okr']`: it is built as a showcase for a prospective client (an audiology
 * practice) and lives in the demo tenant until that client has a tenant of its own. Widening it
 * is one rollout-doc edit, no code.
 *
 * `c-hearing-quiz` re-declares the SHARED `editmode-toggle` leaf field-identically (same doc as
 * `c-contentpage`, `c-docs`, …); the page only offers the context menu to content admins.
 */
const hearingQuiz: FeatureBlock = {
  id: 'hearing-quiz',
  bundle: 'games',
  label: '@tenant/util.feature.hearing-quiz.label',
  icon: 'music',
  defaultAvailability: 'ga', // ga for every tenant since 2026-12-11
  dependsOn: ['games'],
  collections: ['hearingQuizNodes', 'hearingQuizResults'],
  menu: [
    gamesMenuParent([
      { key: 'game-hearing-quiz', name: 'game-hearing-quiz', url: '/hearing-quiz/all/c-hearing-quiz', action: 'navigate', roleNeeded: 'registered', icon: 'music', label: '@item.game-hearing-quiz' },
    ]),
    { key: 'c-hearing-quiz', name: 'c-hearing-quiz', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'editmode-toggle', name: 'editmode-toggle', url: 'toggleEditMode', action: 'toggle', roleNeeded: 'registered', icon: 'edit', label: '@item.editmode-toggle' },
      { key: 'hq-add', name: 'hq-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.hq-add' },
    ] },
  ],
};

/**
 * `libs/games/crossword/{data-access,feature,ui,util}` — Kreuzworträtsel: a tenant-authored tree
 * of topics and crosswords (spec `2026-09-29-crossword-spec.md`), and the solving exercise itself.
 *
 * Unlike `zip`/`muehle`/`battleship` it OWNS DATA, like `hearingQuiz`: `crosswordTopics` (the
 * content, written by content admins). Modelled directly on `hearingQuiz` for that reason.
 *
 * `defaultAvailability: 'beta'` — this ships unproven, and the first tenant should opt in
 * deliberately rather than every tenant finding it switched on.
 *
 * `c-crossword` re-declares the SHARED `editmode-toggle` leaf field-identically (same doc as
 * `c-hearing-quiz`, `c-contentpage`, `c-docs`, …); the page only offers the context menu to
 * content admins.
 */
const crossword: FeatureBlock = {
  id: 'crossword',
  bundle: 'games',
  label: '@tenant/util.feature.crossword.label',
  icon: 'game-crossword',
  defaultAvailability: 'ga', // ga for every tenant since 2026-12-11
  dependsOn: ['games'],
  collections: ['crosswordTopics'],
  menu: [
    gamesMenuParent([
      { key: 'game-crossword', name: 'game-crossword', url: '/crossword/all/c-crossword', action: 'navigate', roleNeeded: 'registered', icon: 'game-crossword', label: '@item.game-crossword' },
    ]),
    { key: 'c-crossword', name: 'c-crossword', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'grid', label: '', children: [
      { key: 'editmode-toggle', name: 'editmode-toggle', url: 'toggleEditMode', action: 'toggle', roleNeeded: 'registered', icon: 'edit', label: '@item.editmode-toggle' },
      { key: 'cw-add', name: 'cw-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.cw-add' },
    ] },
  ],
};

/**
 * `libs/games/muehle` — `MuehlePage` + `MuehleStore` at `/muehle`, over the pure
 * `@okr/games-muehle-util` (rules engine + negamax computer opponent).
 *
 * Mühle (Nine Men's Morris) against the computer at three levels, or two people at one device.
 * Opponent and colour are chosen on the page and remembered per browser in `localStorage`;
 * the game itself is in memory only — no service, no Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `zip`: a finished game, nothing tenant-side to configure.
 */
const muehle: FeatureBlock = {
  id: 'muehle',
  bundle: 'games',
  label: '@tenant/util.feature.muehle.label',
  icon: 'game-muehle',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-muehle', name: 'game-muehle', url: '/muehle', action: 'navigate', roleNeeded: 'registered', icon: 'game-muehle', label: '@item.game-muehle' },
  ])],
};

/**
 * `libs/games/battleship` — `BattleshipPage` + `BattleshipStore` at `/battleship`, over the pure
 * `@okr/games-battleship-util` (fleet placement, firing, three computer levels).
 *
 * Schiffli versenken against the computer. The rule options (ships may touch, shoot again after
 * a hit) and the level are set on the page per game; state is in memory only, hence
 * `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `zip`: a finished game, nothing tenant-side to configure.
 */
const battleship: FeatureBlock = {
  id: 'battleship',
  bundle: 'games',
  label: '@tenant/util.feature.battleship.label',
  icon: 'boat',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-battleship', name: 'game-battleship', url: '/battleship', action: 'navigate', roleNeeded: 'registered', icon: 'boat', label: '@item.game-battleship' },
  ])],
};

/**
 * `libs/games/bimaru` — `BimaruPage` + `BimaruStore` at `/bimaru`, over the pure
 * `@okr/games-bimaru-util` (fleet placement, a solver that proves each board has one solution,
 * hints and error check).
 *
 * Bimaru (Battleship solitaire): find the hidden fleet from the row and column counts. The board
 * size is chosen on the page per game; state is in memory only, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `battleship`: nothing tenant-side to configure.
 */
const bimaru: FeatureBlock = {
  id: 'bimaru',
  bundle: 'games',
  label: '@tenant/util.feature.bimaru.label',
  icon: 'game-bimaru',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-bimaru', name: 'game-bimaru', url: '/bimaru', action: 'navigate', roleNeeded: 'registered', icon: 'game-bimaru', label: '@item.game-bimaru' },
  ])],
};

/**
 * `libs/games/sudoku` — `SudokuPage` + `SudokuStore` at `/sudoku`, over the pure
 * `@okr/games-sudoku-util` (a generator that proves each puzzle has one solution, three
 * difficulty levels, notes, hints and error check).
 *
 * The running game is kept in `localStorage` only, so a reload resumes it — no service, no
 * Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `bimaru`: nothing tenant-side to configure.
 */
const sudoku: FeatureBlock = {
  id: 'sudoku',
  bundle: 'games',
  label: '@tenant/util.feature.sudoku.label',
  icon: 'game-sudoku',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-sudoku', name: 'game-sudoku', url: '/sudoku', action: 'navigate', roleNeeded: 'registered', icon: 'game-sudoku', label: '@item.game-sudoku' },
  ])],
};

/**
 * `libs/games/murdoku` — `MurdokuPage` + `MurdokuStore` at `/murdoku`, over the pure
 * `@okr/games-murdoku-util` (a seeded case generator that proves each floor plan has exactly one
 * placement, three board sizes, hints, a guide and solving tips).
 *
 * The running case is kept in `localStorage` only (seed + moves), so a reload resumes it — no
 * service, no Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `sudoku`: nothing tenant-side to configure.
 */
const murdoku: FeatureBlock = {
  id: 'murdoku',
  bundle: 'games',
  label: '@tenant/util.feature.murdoku.label',
  icon: 'game-murdoku',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-murdoku', name: 'game-murdoku', url: '/murdoku', action: 'navigate', roleNeeded: 'registered', icon: 'game-murdoku', label: '@item.game-murdoku' },
  ])],
};

/**
 * `libs/games/memory` — `MemoryPage` + `MemoryStore` at `/memory`, over the pure
 * `@okr/games-memory-util` (deal, turn rules, one or two players on one device).
 *
 * Pairs: turn two cards at a time and find the matching faces. Shown as «Paare finden», never
 * as «Memory», which is a Ravensburger trademark; `memory` is only the internal id. Settings and
 * the best solo result per size live in `localStorage` — no Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `bimaru`: nothing tenant-side to configure.
 */
const memory: FeatureBlock = {
  id: 'memory',
  bundle: 'games',
  label: '@tenant/util.feature.memory.label',
  icon: 'copy',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-memory', name: 'game-memory', url: '/memory', action: 'navigate', roleNeeded: 'registered', icon: 'copy', label: '@item.game-memory' },
  ])],
};

/**
 * `libs/games/backgammon` — `BackgammonPage` + `BackgammonStore` at `/backgammon`, over the pure
 * `@okr/games-backgammon-util` (rules engine with the use-all-dice rule, gammon/backgammon
 * scoring, and a computer opponent at three levels).
 *
 * Against the computer or two players on one device. Only the chosen opponent and colour are
 * kept in `localStorage` — no Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `muehle`: nothing tenant-side to configure.
 */
const backgammon: FeatureBlock = {
  id: 'backgammon',
  bundle: 'games',
  label: '@tenant/util.feature.backgammon.label',
  icon: 'game-backgammon',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-backgammon', name: 'game-backgammon', url: '/backgammon', action: 'navigate', roleNeeded: 'registered', icon: 'game-backgammon', label: '@item.game-backgammon' },
  ])],
};

/**
 * `libs/games/schieber` — `SchieberPage` + `SchieberStore` at `/schieber`, over the pure
 * `@okr/games-schieber-util` (German-Swiss deck, Schieber rules, Weis/Stöck, computer players).
 *
 * The person and a computer partner against two computers. The running game is kept in
 * `localStorage`; a finished game goes into the Jasstafel history (also `localStorage`) —
 * no Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `backgammon`: nothing tenant-side to configure.
 */
const schieber: FeatureBlock = {
  id: 'schieber',
  bundle: 'games',
  label: '@tenant/util.feature.schieber.label',
  icon: 'game-jasstafel',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-schieber', name: 'game-schieber', url: '/schieber', action: 'navigate', roleNeeded: 'registered', icon: 'game-jasstafel', label: '@item.game-schieber' },
  ])],
};

/**
 * `libs/games/kringdog` — `KringDogPage` + `KringDogStore` at `/kringdog`, over the pure
 * `@okr/games-kringdog-util` (Dog/Tock marble game: board, cards, engine, computer players).
 *
 * Solo: the person and a computer partner against two computers. The running game is kept in
 * `localStorage`. Live play (modes 2 and 3) syncs through `kringdog-tables` (with its `hands` and
 * `actions` sub-collections); `provideKringDogInvites()` shows the invitations.
 *
 * `defaultAvailability: 'ga'`, like every other game: offered in the feature picker, where a tenant
 * switches it on. Not `'disabled'` — that is the kill switch and withholds the block from every
 * tenant («nicht verfügbar»).
 */
const kringdog: FeatureBlock = {
  id: 'kringdog',
  bundle: 'games',
  label: '@tenant/util.feature.kringdog.label',
  icon: 'game-kringdog',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: ['kringdog-tables'],
  menu: [gamesMenuParent([
    { key: 'game-kringdog', name: 'game-kringdog', url: '/kringdog', action: 'navigate', roleNeeded: 'registered', icon: 'game-kringdog', label: '@item.game-kringdog' },
  ])],
};

/**
 * `libs/games/klondike` — `KlondikePage` + `KlondikeStore` at `/klondike`, over the pure
 * `@okr/games-klondike-util` (deal, Klondike move rules, draw 1 or 3, auto-finish).
 *
 * Shown as «Patience», never as «Solitaire», which is close to Microsoft's product name;
 * `klondike` is only the internal id. The running game and the best time per draw rule live in
 * `localStorage` — no Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `bimaru`: nothing tenant-side to configure.
 */
const klondike: FeatureBlock = {
  id: 'klondike',
  bundle: 'games',
  label: '@tenant/util.feature.klondike.label',
  icon: 'game-klondike',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-klondike', name: 'game-klondike', url: '/klondike', action: 'navigate', roleNeeded: 'registered', icon: 'game-klondike', label: '@item.game-klondike' },
  ])],
};

/**
 * `libs/games/mahjong` — `MahjongPage` + `MahjongStore` at `/mahjong`, over the pure
 * `@okr/games-mahjong-util` (three layouts, always-solvable deals, solvable reshuffle, hints).
 *
 * The running game, the best time per layout and the «dim blocked tiles» switch live in
 * `localStorage` — no Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `klondike`: nothing tenant-side to configure.
 */
const mahjong: FeatureBlock = {
  id: 'mahjong',
  bundle: 'games',
  label: '@tenant/util.feature.mahjong.label',
  icon: 'game-mahjong',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-mahjong', name: 'game-mahjong', url: '/mahjong', action: 'navigate', roleNeeded: 'registered', icon: 'game-mahjong', label: '@item.game-mahjong' },
  ])],
};

/**
 * `libs/games/jasstafel` — `JasstafelPage` + `JasstafelStore` at `/jasstafel`, over the pure
 * `@okr/games-jasstafel-util` (Schieber, Büter, Coiffeur, Differenzler scoring).
 *
 * A scoreboard for a real card game on one device. Running game, settings and the last 20
 * finished games live in `localStorage` — no service, no Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `muehle`: nothing tenant-side to configure.
 */
const jasstafel: FeatureBlock = {
  id: 'jasstafel',
  bundle: 'games',
  label: '@tenant/util.feature.jasstafel.label',
  icon: 'game-jasstafel',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-jasstafel', name: 'game-jasstafel', url: '/jasstafel', action: 'navigate', roleNeeded: 'registered', icon: 'game-jasstafel', label: '@item.game-jasstafel' },
  ])],
};

/**
 * `libs/games/tetris` — `TetrisPage` + `TetrisStore` at `/tetris`, over the pure
 * `@okr/games-tetris-util` (7-bag, SRS rotation with wall kicks, lock delay, hold, scoring).
 *
 * Falling blocks, shown as «Blöckli»: the name "Tetris" is a trademark of The Tetris Company and
 * stays out of every user-visible string; the code id `tetris` is internal. Best score and a
 * paused game live in `localStorage` — no service, no Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like `muehle`: nothing tenant-side to configure.
 */
const tetris: FeatureBlock = {
  id: 'tetris',
  bundle: 'games',
  label: '@tenant/util.feature.tetris.label',
  icon: 'game-tetris',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-tetris', name: 'game-tetris', url: '/tetris', action: 'navigate', roleNeeded: 'registered', icon: 'game-tetris', label: '@item.game-tetris' },
  ])],
};

/**
 * `libs/games/mampf` — `MampfPage` + `MampfStore` at `/mampf`, over the pure
 * `@okr/games-mampf-util` (maze, fixed-step engine, ghost AI).
 *
 * A maze-chase arcade game under its own name, maze, art and sounds (spec 1.69). High score and
 * the two toggles live in `localStorage` — no Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like the other finished games.
 */
const mampf: FeatureBlock = {
  id: 'mampf',
  bundle: 'games',
  label: '@tenant/util.feature.mampf.label',
  icon: 'game-mampf',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-mampf', name: 'game-mampf', url: '/mampf', action: 'navigate', roleNeeded: 'registered', icon: 'game-mampf', label: '@item.game-mampf' },
  ])],
};

/**
 * `libs/games/wordle` — `WordlePage` + `WordleStore` at `/wordle`, over the pure
 * `@okr/games-wordle-util` (scoring, own German word catalogue, daily word, statistics).
 *
 * Word of the day (the same for everybody) or endless rounds; word length 4-7 and the number of
 * tries are the player's choice. Settings, rounds and statistics live in `localStorage` — no
 * Firestore, hence `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like the other finished games.
 */
const wordle: FeatureBlock = {
  id: 'wordle',
  bundle: 'games',
  label: '@tenant/util.feature.wordle.label',
  icon: 'game-wordle',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-wordle', name: 'game-wordle', url: '/wordle', action: 'navigate', roleNeeded: 'registered', icon: 'game-wordle', label: '@item.game-wordle' },
  ])],
};

/**
 * `libs/games/chess` — `ChessPage` + `ChessStore` at `/chess`, over the pure
 * `@okr/games-chess-util` (rules engine, notation, alpha-beta computer opponent, clock).
 *
 * Chess against the computer at three levels, or two people at one device. The computer searches
 * in a Web Worker. Settings and the one running game live in `localStorage` — no Firestore, hence
 * `collections: []`.
 *
 * `defaultAvailability: 'ga'`, like the other finished games.
 */
const chess: FeatureBlock = {
  id: 'chess',
  bundle: 'games',
  label: '@tenant/util.feature.chess.label',
  icon: 'game-chess',
  defaultAvailability: 'ga',
  dependsOn: ['games'],
  collections: [],
  menu: [gamesMenuParent([
    { key: 'game-chess', name: 'game-chess', url: '/chess', action: 'navigate', roleNeeded: 'registered', icon: 'game-chess', label: '@item.game-chess' },
  ])],
};

/**
 * Every feature block's METADATA the platform ships. Adding a block here is HALF of what
 * makes a feature reachable — the matching Angular route fragment must also be added to
 * `FEATURE_ROUTES` in `@okr/tenant-routes` (`feature-catalogue.ts`), joined by `id`.
 * `feature-catalogue.sync.spec.ts` (in `@okr/tenant-routes`) fails CI if the two ever
 * drift apart; `feature-catalogue.spec.ts` fails if a declared menu url ships no route.
 * Tasks 12-18 filled in the blocks, one bundle each; the first two exist because they are
 * p13's bug. The catalogue is now COMPLETE: `feature-catalogue.completeness.spec.ts` (in
 * `@okr/tenant-routes`) fails on any `libs/<domain>/feature` domain that is neither listed here nor
 * in `NON_BLOCK_DOMAINS`, with no escape hatch — `PENDING_CLASSIFICATION` was drained and
 * DELETED in task 18. A new domain must therefore be classified, not deferred.
 */
/**
 * `libs/business/*` — the self-hosting **partner channel** (spec 1.25): the partner registry,
 * metering ingest + commission ledger, and the 3LS escalation queue (the prospect pool is the `crm` block since spec 1.209).
 *
 * **One block for the whole container, not one per subdomain** (owner ruling 2026-08-08, and the
 * same rule `finance` follows). The three subdomains are one commercial decision — bkaiser either
 * runs a partner channel or does not — and metering without a partner registry is meaningless, so
 * splitting them would mint SKUs nobody can buy independently.
 *
 * `defaultAvailability: 'internal'` is load-bearing, not caution: these screens are bkaiser's own
 * back office. A *tenant* must never be offered them — the partner-facing surface is the callable
 * API their installation pushes to, never this UI. The block exists in the catalogue so the
 * collections below are covered by the retention/audit pass, which is exactly what an
 * unregistered domain would silently escape.
 *
 * `collections` lists the four the channel owns (`prospects` moved to `crm`). `meteringRecords` carries a
 * contact-of-record; `tickets` carries the classifier's uid and
 * a partner's redacted free text (C4 §6.1). All three are personal data with a retention duty —
 * 24 months for the prospects (C5 §7) and for the escalation queue (C4 §6.1, `LOG_24M`), which is
 * exactly what an unregistered domain would silently escape.
 */
const business: FeatureBlock = {
  id: 'business',
  bundle: 'special',
  label: '@tenant/util.feature.business.label',
  icon: 'org',
  defaultAvailability: 'internal',
  dependsOn: ['subject', 'crm'],   // a partner IS an Org (C1 §3); the registry references it by `orgKey`; `crm` keeps the lead pool (spec 1.209 §4.10)
  collections: ['partners', 'meteringRecords', 'commissionEntries', 'tickets'],
  menu: [
    // Top-level, not nested: `kring` has no back-office parent menu to hang this under, and the
    // only tenant that ever renders it is `kring` itself.
    { key: 'partner-all', name: 'partner-all', url: '/partner/all/partner-context', action: 'navigate', roleNeeded: 'admin', icon: 'org', label: '@business/partner/util.plural' },
    { key: 'metering-all', name: 'metering-all', url: '/metering', action: 'navigate', roleNeeded: 'admin', icon: 'chart', label: '@business/metering/util.records.plural' },
    // `ticket-all` (the escalation queue, under `aoc-menu`) left the catalogue with spec 1.101
    // phase 5: Eskalationen is a card on the AOC hub (Betrieb, kring), which links /ticket/all.
  ],
};

/**
 * `libs/business/prospect/*` — the CRM: leads and their sales pipeline (spec 1.192, 1.209 §4.10). Own block so a
 * tenant can run its own lead list without the partner channel; opt-in (`beta`). The platform-only parts
 * (claim/partner, agent actions, Versand, newsletter line, milestone tenant select, user chart) show only in
 * the platform tenant (`isPlatform` in `ProspectStore`). `business` depends on `crm`, so `kring` keeps everything.
 *
 * `prospects` carries a lead's contact details and has a 24-month retention duty (C5 §7).
 */
const crm: FeatureBlock = {
  id: 'crm',
  bundle: 'special',
  label: '@tenant/util.feature.crm.label',
  icon: 'target',
  defaultAvailability: 'ga', // ga for every tenant since 2026-12-11
  dependsOn: ['subject'],
  collections: ['prospects'],
  menu: [
    { key: 'prospect-all', name: 'prospect-all', url: '/prospect', action: 'navigate', roleNeeded: 'admin', icon: 'target', label: '@business/prospect/util.plural' },
  ],
};

/**
 * `libs/calendar/meeting/{data-access,feature,ui,util}` — agenda, attendance and minutes of a
 * board or commission meeting (spec 2.7, roadmap A4). Owns one collection, `meetings`; the
 * agenda is an embedded array on the document, not a subcollection.
 *
 * `dependsOn: ['subject', 'relationship', 'task']` — `subject` for the person avatars of
 * chair/secretary/attendees, `relationship` because both the visibility filter and the
 * attendee seed read group memberships (`MembershipService`), and `task` because an action
 * item IS a `TaskModel` carrying `relatedModelType: 'meeting'` / `relatedKey:
 * 'meeting.<okey>'`. `document`/`pdf-template` are NOT declared: the minutes PDF is a later
 * phase (see the spec's out-of-scope section), and declaring the edge before the code exists
 * would be cataloguing an intention.
 */
const meeting: FeatureBlock = {
  id: 'meeting',
  bundle: 'documents',
  label: '@tenant/util.feature.meeting.label',
  icon: 'meeting',
  defaultAvailability: 'ga',
  dependsOn: ['subject', 'relationship', 'task'],
  collections: ['meetings'],
  menu: [
    { key: 'meeting-all', name: 'meeting-all', url: '/meeting/all/meeting-context', action: 'navigate', roleNeeded: 'registered', icon: 'meeting', label: '@calendar/meeting/feature.plural' },
  ],
};

/**
 * `journal` — the travel journal (spec 1.113): co-edited offline on iPads, map-first overview and
 * story pages. Its routes are mounted by the app BEFORE the app-ready gate (offline cold start); the
 * catalogue entry gives it the menu row and the feature switch.
 */
const journal: FeatureBlock = {
  id: 'journal',
  bundle: 'special',
  label: '@tenant/util.feature.journal.label',
  icon: 'map',
  defaultAvailability: 'ga', // ga for every tenant since 2026-12-11
  dependsOn: [],
  collections: ['journals', 'journal-changes', 'reactions'],
  menu: [
    travelMenuParent([
      { key: 'journal', name: 'journal', url: '/journal', action: 'navigate', roleNeeded: 'registered', icon: 'map', label: '@item.journal' },
    ]),
  ],
};

/**
 * `libs/content/diary/{data-access,feature,ui,util}` — the author's private day notes (spec
 * 1.34). Owns `diaries` and `diaryImports`; the Orte/Personen repair page (`DiaryImport`,
 * `/diary/import`, row `diary-import`) lives here too; this block is the READING and WRITING surface.
 *
 * `defaultAvailability: 'beta'` + a `feature-rollout/diary` doc with `allowTenants: ['bka']`:
 * the spec calls it a product feature for every tenant, prototyped in `bka` — beta is the
 * catalogue's word for exactly that. Widening it is one rollout-doc edit, no code.
 *
 * `dependsOn: ['geo', 'subject']` by import evidence: the location picker
 * (`@okr/location-data-access`, `LocationSelectModal`) and the person picker. Deliberately NOT
 * `trip`: the diary reads its travel trips through its own service so that enabling the diary
 * does not switch the Logbuch on for a tenant that never asked for it (`bka` has it off).
 */
const diary: FeatureBlock = {
  id: 'diary',
  bundle: 'special',
  label: '@tenant/util.feature.diary.label',
  icon: 'document',
  defaultAvailability: 'beta',
  dependsOn: ['geo', 'subject'],
  collections: ['diaries', 'diaryImports', 'diaryAlbums'],
  menu: [
    travelMenuParent([
      { key: 'diary', name: 'diary', url: '/diary/all/c-diary', action: 'navigate', roleNeeded: 'registered', icon: 'document', label: '@item.diary' },
    ]),
    { key: 'c-diary', name: 'c-diary', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'diary-add', name: 'diary-add', url: 'add', action: 'call', roleNeeded: 'registered', icon: 'add', label: '@item.diary-add' },
      { key: 'diary-albums', name: 'diary-albums', url: 'albums', action: 'call', roleNeeded: 'registered', icon: 'images', label: '@item.diary-albums' },
      // spec 1.106 §1.1 — month accordions on/off; `DiaryList` passes the state via `toggleStates`
      // and flips it in `onPopoverDismiss` case 'toggleMonthGroups'.
      { key: 'diary-month-groups', name: 'diary-month-groups', url: 'toggleMonthGroups', action: 'toggle', roleNeeded: 'registered', icon: 'calendar', iconAlt: 'list', label: '@item.diary-month-groups', labelAlt: '@item.diary-month-groups-off' },
      // spec 1.245: the entry of the day and the nearest place by themselves; opens a dialog
      { key: 'diary-automation', name: 'diary-automation', url: 'automation', action: 'call', roleNeeded: 'registered', icon: 'time', label: '@item.diary-automation' },
      { key: 'maint-divider', name: 'maint-divider', url: '', action: 'divider', roleNeeded: 'admin', icon: 'help-circle', label: '@item.maint-divider' },
      { key: 'diary-import', name: 'diary-import', url: '/diary/import', action: 'navigate', roleNeeded: 'admin', icon: 'download', label: '@item.diary-import' },
      // spec 1.34 «Drive-Export»: the year-by-year backlog run (`exportDiaryBacklog`, owner-only on the server)
      { key: 'diary-export-archive', name: 'diary-export-archive', url: 'exportArchive', action: 'call', roleNeeded: 'admin', icon: 'upload', label: '@item.diary-export-archive' },
    ] },
  ],
};

/**
 * `libs/system/alias/*` — der generische Alias-Resolver (Spec 2026-08-22, TOC 3.21).
 *
 * Der Kern ist `(space, alias) → target`; der URL-Shortener ist nur sein erster Konsument.
 * Deshalb sitzt der Block im `special`-Bundle und nicht bei `cms` — er ist Infrastruktur, die
 * andere Features benutzen, kein Inhaltstyp.
 *
 * `defaultAvailability: 'ga'`: das Feature ist tenant-unabhängig und ohne Einrichtung nutzbar,
 * sobald ein Admin einen Space angelegt hat. Es gibt nichts daran, was nur für bkaiser Sinn
 * ergäbe — anders als `business`.
 *
 * `collections` listet alle vier, auch die beiden, die erst Teilprojekt 4 schreibt. Genau das
 * ist der Punkt: eine nicht eingetragene Collection entkommt still dem Retention- und
 * Audit-Durchgang, und `aliasEvents` trägt gehashte IP und uid.
 *
 * `dependsOn: []` ist bewusst leer. Ein Alias zeigt auf eine URL oder auf einen `targetKey`,
 * und beides ist ein String — der Resolver kennt die Zielmodelle nicht und lädt keine ihrer
 * Libs. Ein `dependsOn: ['subject']` wäre eine erfundene Abhängigkeit.
 */
const alias: FeatureBlock = {
  id: 'alias',
  bundle: 'special',
  label: '@tenant/util.feature.alias.label',
  icon: 'link',
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: ['aliases', 'aliasSpaces', 'aliasStats', 'aliasEvents'],
  // No menu rows (spec 1.185): the alias screens are reached from the AOC hub cards (plan task 2),
  // not from the main menu. The old `alias-all` / `alias-spaces` docs are retired by the migration.
  menu: [],
};


/**
 * Weather widgets (`libs/geo/weather/*`) plus the scheduled fetch.
 *
 * Its own block rather than part of `geo`: `geo` is `core: true` and therefore on for every
 * tenant unconditionally, which would make the licence remark below unreachable — you cannot
 * warn someone at the moment they enable something that was never switchable.
 *
 * `dependsOn: ['geo']` because a weather location IS a `LocationModel`; there is no separate
 * place model.
 */
const weather: FeatureBlock = {
  id: 'weather',
  bundle: 'special',
  label: '@tenant/util.feature.weather.label',
  icon: 'sunny',
  defaultAvailability: 'ga',
  dependsOn: ['geo'],
  collections: ['weather'],
  // Open-Meteo's free tier excludes commercial use. We deliberately do not hold a licence on
  // the tenant's behalf — they take one out themselves — so the obligation has to be stated
  // at the moment they turn the feature on.
  remarks: '@tenant/util.feature.weather.remarks',
  // «Wetter» under «Reisen» (`travelMenuParent`, owner ruling 2026-12-21); before that a hand-made root row of
  // bka only. The page `weather` is a shared shell on the `'system'` sentinel (seed below), empty until a content
  // admin adds weather sections — the first edit forks it to `weather_<tenantId>`, which `PageService.read`
  // prefers (bka's content lives there, `scripts/migrate-weather-menu.mjs`). The sections are location-bound,
  // so the shell carries none. Since the weather page (same day) the row opens `/weather/c-weather`: one segment
  // per place of the user (`users/{uid}.weatherLocationKeys`, «Orte ändern»), the page's sections inside; the CMS
  // page itself stays reachable for content admins through «Abschnitte bearbeiten».
  menu: [
    travelMenuParent([
      { key: 'weather', name: 'weather', url: '/weather/c-weather', action: 'navigate', roleNeeded: 'registered', icon: 'sunny', label: '@item.weather' },
    ]),
    { key: 'c-weather', name: 'c-weather', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'weather-locations', name: 'weather-locations', url: 'editLocations', action: 'call', roleNeeded: 'registered', icon: 'location', label: '@item.weather-locations' },
      { key: 'weather-sections', name: 'weather-sections', url: '/private/weather/c-contentpage', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'edit', label: '@item.weather-sections' },
    ] },
  ],
  seed: [
    { collection: 'pages', okey: 'weather', data: {
      name: 'Wetter', title: 'Wetter', subTitle: '', abstract: '', type: 'content', state: 'draft', isPrivate: true,
      sections: [], tenants: ['system'], isArchived: false, tags: '', notes: '', meta: [],
      bannerUrl: '', bannerAltText: '', logoUrl: '', logoAltText: '', locationKey: '', blogType: 'minimal',
      index: 'n:Wetter k:weather tt:wetter',
    } },
  ],
};

/**
 * Energiesituation (`libs/energy/*`, spec 2026-11-04 §6.2) — the municipal energy figures, shown
 * by an `energy` CMS section and kept in the `energy-figures` collection.
 *
 * Its own block rather than part of `geo`: `geo` is `core: true` and therefore on for every
 * tenant unconditionally, so a feature riding on it could never be switched on or off per tenant.
 * Most tenants are clubs with no use for municipal energy figures; the ones that do tick it in
 * the picker. It owns no menu row (the figures live in a section inside an ordinary page), so
 * the backfill cannot infer it from menu evidence either — see `feature-backfill.util.spec.ts`.
 *
 * `dependsOn: ['geo']` because an energy municipality IS a `LocationModel`; there is no separate
 * municipality model, and `geo` is what makes locations available.
 */
const energy: FeatureBlock = {
  id: 'energy',
  bundle: 'special',
  label: '@tenant/util.feature.energy.label',
  icon: 'bulb',
  defaultAvailability: 'ga',
  dependsOn: ['geo'],
  collections: ['energy-figures'],
  menu: [],
};

/**
 * `libs/business/contract/*` — Vertragsverwaltung (spec 1.5 §9): the staff list of every contract
 * (`/contract/all/c-contracts`), the member's own list (`/contract/my/c-contracts-my`) and the
 * dossier page (`/contract/detail/:contractKey`).
 *
 * WHO SEES THE STAFF LIST, AND WHY IT IS TWO ROWS. The route guard `isContractReaderGuard` admits
 * treasurer OR privileged OR auditor. A menu row carries ONE `roleNeeded`, and `hasRole` is not a
 * hierarchy: `privileged` is satisfied by `['privileged', 'admin']` only, `treasurer` by
 * `['treasurer', 'admin']` only. So one row cannot reach both a treasurer and a board member.
 *  - `contract-all` (privileged) — top level, the board's entry point.
 *  - `contract-all-treasurer` (treasurer) — nested under the shared `accounting-menu`, where a
 *    treasurer already works. Same url and label. An admin (and a privileged treasurer) sees
 *    both, in two different places, which is the price of a single-role gate.
 *  - auditor: NO row. No catalogued row anywhere is gated `auditor` (it would add a third copy
 *    for every admin); an auditor reaches the list by url, which the guard admits.
 * Co-declaring `accounting-menu` means a tenant with `contracts` on and `finance` off still
 * renders that accordion (gate 2 is "ANY owning block") — holding just this one row.
 *
 * CONTEXT MENUS. `c-contracts` is gated `registered`, not `privileged`: a context root's own
 * `roleNeeded` decides whether the popover renders at all, and it must render for treasurers and
 * auditors too. Its children carry the real gates — `contract-add-from-template` (the wizard of
 * spec 1.246, whose route has the same gate) and `contract-add` treasurer (only treasurers write
 * contracts, spec 1.5 §5.1; `ContractList` re-checks `canEdit()`), `contract-reload` registered.
 * `c-contracts-my` reuses the SAME `contract-reload` doc (field-identical).
 *
 * `dependsOn: ['subject']` — parties are persons/orgs (`@okr/subject-*` pickers and avatars).
 * `ga` since 2026-12-11: offered to every tenant (the live `feature-rollout/contracts` doc says the same).
 *
 * `subscription-cost` («Plattformkosten», admin) sits in the AOC submenu (`aocMenuParent`), since 2026-12-18.
 */
const contracts: FeatureBlock = {
  id: 'contracts',
  bundle: 'documents',
  label: '@tenant/util.feature.contracts.label',
  icon: 'contract',
  defaultAvailability: 'ga',
  dependsOn: ['subject'],
  collections: ['contracts', 'contract-documents', 'cost-entries'],
  menu: [
    // Both rows hang under the shared root-level `docs-menu` («Dokumente») since 2026-12-11.
    docsMenuParent([
      { key: 'contract-all', name: 'contract-all', url: '/contract/all/c-contracts', action: 'navigate', roleNeeded: 'privileged', icon: 'contract', label: '@item.contract-all' },
      { key: 'contract-my', name: 'contract-my', url: '/contract/my/c-contracts-my', action: 'navigate', roleNeeded: 'registered', icon: 'contract', label: '@item.contract-my' },
    ]),
    accountingMenuParent([
      { key: 'contract-all-treasurer', name: 'contract-all-treasurer', url: '/contract/all/c-contracts', action: 'navigate', roleNeeded: 'treasurer', icon: 'contract', label: '@item.contract-all' },
    ]),
    // «Plattformkosten» (spec 1.198, the `/subscription-cost` route of this block): an admin tool, so it hangs
    // under the shared `aoc-menu` (co-declared here, gate 2 is «ANY owning block»), not the main menu.
    // It was a bkg main-menu row from scripts/seed-subscription-cost-menu.mjs until 2026-12-18; the live move is
    // scripts/move-subscription-cost-menu.mjs (release first: the label is new).
    aocMenuParent([
      { key: 'subscription-cost', name: 'subscription-cost', url: '/subscription-cost', action: 'navigate', roleNeeded: 'admin', icon: 'chart', label: '@item.subscription-cost' },
    ]),
    { key: 'c-contracts', name: 'c-contracts', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'contract-add-from-template', name: 'contract-add-from-template', url: 'addFromTemplate', action: 'call', roleNeeded: 'treasurer', icon: 'document', label: '@item.contract-add-from-template' },
      { key: 'contract-add', name: 'contract-add', url: 'add', action: 'call', roleNeeded: 'treasurer', icon: 'add-circle', label: '@item.contract-add' },
      { key: 'contract-reload', name: 'contract-reload', url: 'reload', action: 'call', roleNeeded: 'registered', icon: 'sync', label: '@item.contract-reload' },
    ] },
    { key: 'c-contracts-my', name: 'c-contracts-my', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'contract-reload', name: 'contract-reload', url: 'reload', action: 'call', roleNeeded: 'registered', icon: 'sync', label: '@item.contract-reload' },
    ] },
  ],
};

/**
 * `libs/content/file-transfer/*` — Schnellübertragung von Dateien (spec 1.115): large files to
 * groups, members and outside email addresses, with lifetime, limits and a permanent access log.
 *
 * `defaultAvailability: 'ga'` is forced by the public link page, not a rollout preference: the
 * route feature gate decides an anonymous visitor on catalogue defaults alone, and a `beta`
 * block is never offered without a readable rollout doc — every outside recipient would bounce
 * to the tenant's rootUrl. A tenant still has to TICK the block (or carry a legacy config with
 * no `enabledFeatures`) before anything shows.
 *
 * `dependsOn: ['subject']` — recipients are persons and groups (`MODEL_SELECTOR` person/group
 * pickers in the send form). NOT `chat`: the group-room card is posted by the server, and the
 * monitor's «Absender kontaktieren» lazy-loads the chat service only when used (same reasoning
 * as `calevent` on `MatrixChatService`).
 *
 * Menu (owner ruling 2026-11-02): «Datei-Transfer» for every registered member, nested under the
 * shared «Tools» accordion (`toolsMenuParent`). «Transfer-Überwachung» is no longer a main-menu
 * row but the one entry of the list's admin-only «…» context menu `c-file-transfers`; the child
 * keeps its `navigate` url, so the live `file-transfer-monitor` doc is reused unchanged. The
 * planner never removes root rows: tenants that carried the old top-level `file-transfer` /
 * `file-transfer-monitor` keys need them trimmed from `main_<tenantId>` by hand.
 */
const fileTransfer: FeatureBlock = {
  id: 'file-transfer',
  bundle: 'communication',
  label: '@tenant/util.feature.file-transfer.label',
  icon: 'send',
  defaultAvailability: 'ga',
  dependsOn: ['subject'],
  collections: ['file-transfers', 'file-transfer-events'],
  menu: [
    toolsMenuParent([
      { key: 'file-transfer', name: 'file-transfer', url: '/private/file-transfer', action: 'navigate', roleNeeded: 'registered', icon: 'send', label: '@item.file-transfer' },
    ]),
    { key: 'c-file-transfers', name: 'c-file-transfers', url: '', action: 'context', roleNeeded: 'admin', icon: 'help-circle', label: '', children: [
      { key: 'file-transfer-monitor', name: 'file-transfer-monitor', url: '/private/file-transfer-monitor', action: 'navigate', roleNeeded: 'admin', icon: 'shield', label: '@item.file-transfer-monitor' },
    ] },
  ],
};

/**
 * `libs/content/external-doc/*` — Google-Dokumente (plan 2026-12-12 external office integration): a member
 * connects their Google account, picks Docs/Sheets/Slides/PDFs with the Google Picker (`drive.file` scope)
 * and links each to a folder; the server snapshots it as a PDF document, on demand or on every change.
 *
 * `defaultAvailability: 'beta'`: offered to the tenants of the `feature-rollout/externalDocs` doc only, while
 * the OAuth verification of the Google app is pending. `dependsOn: ['document']` — the snapshots are folder
 * documents. Both collections are written by the server only (`externalDoc` callable, Drive webhook).
 *
 * Menu: «Google-Dokumente» for every registered member under the shared «Tools» accordion. The catalogue
 * change reaches `applyFeatureSelection` only with a functions deploy (FEATURE_BLOCKS is baked at build).
 */
const externalDocs: FeatureBlock = {
  id: 'externalDocs',
  bundle: 'documents',
  label: '@tenant/util.feature.externalDocs.label',
  icon: 'link',
  defaultAvailability: 'beta',
  dependsOn: ['document'],
  collections: ['provider-connections', 'external-docs'],
  menu: [
    toolsMenuParent([
      { key: 'external-docs', name: 'external-docs', url: '/private/external-docs', action: 'navigate', roleNeeded: 'registered', icon: 'link', label: '@item.external-docs' },
    ]),
  ],
};

/**
 * `libs/content/learning/*` — Lernräume (spec 1.115 part 2): media-first rooms over a folder, with
 * topics, curators, ratings, comments and an optional publication to the website.
 *
 * A room is a CMS page of type `learning` and is reached through the `cms` routes and a menu entry
 * the tenant makes in the menu editor (or as the «Dateien» segment of a group). This block owns
 * only the item page, the room configuration page and its admin row — rooms keep rendering when
 * the block is off (PageDispatcher knows the type); uploads and edits still go through the
 * learning callables.
 *
 * `defaultAvailability: 'ga'` like the other content blocks (`document`, `meeting`): nothing here
 * is reached anonymously (the public view of a published room runs on the `cms` routes), so the
 * anonymous-gate reason of `file-transfer` does not apply; a tenant still has to tick the block.
 *
 * `dependsOn: ['document']` — rooms are folders of `docs`; comments, pages and sections are core.
 *
 * Menu: «Lernräume» for contentAdmin, nested under the shared `cms-menu` parent next to
 * `document-all`/`folder-all` (rule 2: content administration lives there).
 */
const learningBlock: FeatureBlock = {
  id: 'learning',
  bundle: 'documents',
  label: '@tenant/util.feature.learning.label',
  icon: 'school',
  defaultAvailability: 'ga',
  dependsOn: ['document'],
  collections: ['ratings'],
  menu: [
    cmsMenuParent([
      { key: 'learning-rooms', name: 'learning-rooms', url: '/private/learning-rooms', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'school', label: '@item.learning-rooms' },
    ]),
  ],
};

/**
 * `libs/social/news-center/*` — NewsCenter (design 2026-11-08): videos, podcasts, articles and
 * webcams from sources the club chose, fetched through the `newsCenter` relay callable.
 *
 * `defaultAvailability: 'ga'` like `file-transfer` and `learning`: the block is offered to every
 * tenant, but nothing shows until a tenant admin ticks it at `/tenant/features` (design §10:
 * «ships off»). No anonymous route, so the `file-transfer` gate reason does not apply.
 *
 * `dependsOn: []` — channels, subscriptions and suggestions are its own collections; the page
 * needs only the core menu and the signed-in user.
 *
 * Menu: «Nachrichten» for every registered member, nested under the shared «Kommunikation» accordion
 * (`commMenuParent`), pointing at the video tab. The page's fixed «…» context menu
 * `c-news-center` has one `call` row «Einstellungen» (url `settings`), which the page handles in
 * `onPopoverDismiss`. Icon `news`: the brief's `newspaper` is not in the DB icon set.
 */
const newsCenter: FeatureBlock = {
  id: 'news-center',
  bundle: 'communication',
  label: '@tenant/util.feature.news-center.label',
  icon: 'news',
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: ['news-channels', 'news-subscriptions', 'news-channel-requests'],
  menu: [
    commMenuParent([
      { key: 'news-center', name: 'news-center', url: '/private/news-center/video', action: 'navigate', roleNeeded: 'registered', icon: 'news', label: '@item.news-center' },
    ]),
    { key: 'c-news-center', name: 'c-news-center', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'news-center-settings', name: 'news-center-settings', url: 'settings', action: 'call', roleNeeded: 'registered', icon: 'settings', label: '@item.news-center-settings' },
    ] },
  ],
};

/**
 * `libs/social/marketplace/*` — Marktplatz (spec 1.183 phase A): boards of listings (offer, wanted, giveaway)
 * with inquiries, readable by every member of the tenant.
 *
 * `defaultAvailability: 'ga'` like `news-center`: offered to every tenant, nothing shows until a tenant admin
 * ticks it at `/tenant/features`. `dependsOn: []` — boards, listings and inquiries are its own collections.
 *
 * Menu: «Marktplatz» and «Meine Inserate» for every registered member under the shared «Kommunikation» accordion. The
 * pages' fixed «…» context menu `c-marketplace` holds five `call` rows the list page handles; the board-admin
 * rows (`editBoard`, `reviewQueue`) are left out by name in the list, because the board admin check is not a
 * role (see `MARKETPLACE_CONTEXT_ITEMS` in `@okr/social-marketplace-feature`).
 */
const marketplace: FeatureBlock = {
  id: 'marketplace',
  bundle: 'communication',
  label: '@tenant/util.feature.marketplace.label',
  icon: 'cart',
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: ['marketplace-boards', 'marketplace-listings', 'marketplace-inquiries', 'marketplace-subscriptions'],
  menu: [
    commMenuParent([
      { key: 'marketplace', name: 'marketplace', url: '/private/marketplace', action: 'navigate', roleNeeded: 'registered', icon: 'cart', label: '@item.marketplace' },
      { key: 'marketplace-mine', name: 'marketplace-mine', url: '/private/marketplace/mine', action: 'navigate', roleNeeded: 'registered', icon: 'person', label: '@item.marketplace-mine' },
    ]),
    { key: 'c-marketplace', name: 'c-marketplace', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'c-marketplace-add', name: 'c-marketplace-add', url: 'addListing', action: 'call', roleNeeded: 'registered', icon: 'add', label: '@item.c-marketplace-add' },
      { key: 'c-marketplace-mine', name: 'c-marketplace-mine', url: 'myListings', action: 'call', roleNeeded: 'registered', icon: 'person', label: '@item.c-marketplace-mine' },
      { key: 'c-marketplace-notify', name: 'c-marketplace-notify', url: 'editSubscription', action: 'call', roleNeeded: 'registered', icon: 'notifications', label: '@item.c-marketplace-notify' },
      { key: 'c-marketplace-board', name: 'c-marketplace-board', url: 'editBoard', action: 'call', roleNeeded: 'registered', icon: 'edit', label: '@item.c-marketplace-board' },
      { key: 'c-marketplace-review', name: 'c-marketplace-review', url: 'reviewQueue', action: 'call', roleNeeded: 'registered', icon: 'checkbox-circle', label: '@item.c-marketplace-review' },
    ] },
  ],
};

/**
 * `libs/social/uhu/*` — «Users help users» (spec 1.188 phase A): members of different clubs help each other with
 * the app; helper profiles, requests with a Matrix DM on accept, thanks and anonymous ratings.
 *
 * `defaultAvailability: 'ga'` and free (not in `ADD_ON_BLOCKS`): offered to every tenant, nothing shows until a
 * tenant admin ticks it at `/tenant/features`. `dependsOn: ['chat']` — accepting a request opens a DM.
 *
 * Menu: «UHU (Users Help Users)» and «Meine Anfragen» for every registered member under «Kommunikation»; the page's
 * context menu `c-uhu` (`uhu-profile` «Mein Helferprofil»; the page builds its own action sheet today).
 * `uhu-moderation` (`/private/uhu/moderation`) is gated `roleNeeded: 'uhuModerator'`: only a user with that role
 * sees it (the operator also reaches the page via the AOC hub's «Betrieb» card, which points to the same URL); the page
 * itself checks `isUhuModerator`. The route itself belongs to the core `aoc` block, so it exists where UHU is off. `defaultOn: true` — a tenant's first feature save switches the block on.
 */
const uhu: FeatureBlock = {
  id: 'uhu',
  bundle: 'communication',
  label: '@tenant/util.feature.uhu.label',
  icon: 'owl',
  defaultAvailability: 'ga',
  defaultOn: true,
  dependsOn: ['chat'],
  collections: ['uhu-helpers', 'uhu-requests', 'uhu-ratings', 'uhu-reports'],
  menu: [
    commMenuParent([
      { key: 'uhu', name: 'uhu', url: '/private/uhu', action: 'navigate', roleNeeded: 'registered', icon: 'owl', label: '@item.uhu' },
      { key: 'uhu-requests', name: 'uhu-requests', url: '/private/uhu/requests', action: 'navigate', roleNeeded: 'registered', icon: 'chatbubbles', label: '@item.uhu-requests' },
      { key: 'uhu-library', name: 'uhu-library', url: '/private/uhu/library', action: 'navigate', roleNeeded: 'registered', icon: 'library', label: '@item.uhu-library' },
      { key: 'uhu-moderation', name: 'uhu-moderation', url: '/private/uhu/moderation', action: 'navigate', roleNeeded: 'uhuModerator', icon: 'flag', label: '@item.uhu-moderation' },
    ]),
    { key: 'c-uhu', name: 'c-uhu', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'uhu-profile', name: 'uhu-profile', url: 'profile', action: 'call', roleNeeded: 'registered', icon: 'person', label: '@item.uhu-profile' },
    ] },
  ],
};

/**
 * `libs/security/vault/*` — Tresor (spec 1.196): an end-to-end encrypted store for passwords, notes and
 * documents, personal and per office (responsibility).
 *
 * `bundle: 'documents'` — the vault keeps secrets and encrypted files, next to `document` and `learning`.
 * `defaultAvailability: 'ga'` like the other content blocks: offered to every tenant, nothing shows until a
 * tenant admin ticks it at `/tenant/features`.
 *
 * `dependsOn: ['relationship']` — office vaults follow the responsibilities (`onResponsibilityDocWritten`
 * keeps their members), and the responsibility rows offer the office's vault.
 *
 * Icon `lock-closed`: `lock` exists only in the `models` set, so a menu row would render blank.
 *
 * Menu: «Tresor» for every registered member, nested under the shared «Tools» accordion
 * (`toolsMenuParent`). Setup, the trustees page and the recovery list are reached from the vault page and
 * Profil › Sicherheit, not from the menu. A catalogue change needs a functions deploy (FEATURE_BLOCKS is
 * baked into `applyFeatureSelection`).
 */
const vault: FeatureBlock = {
  id: 'vault',
  bundle: 'documents',
  label: '@tenant/util.feature.vault.label',
  icon: 'lock-closed',
  defaultAvailability: 'ga',
  dependsOn: ['relationship'],
  collections: ['vaults', 'userKeys', 'vaultBackupKeys', 'vaultRecoveries'],
  menu: [
    toolsMenuParent([
      { key: 'vault', name: 'vault', url: '/vault', action: 'navigate', roleNeeded: 'registered', icon: 'lock-closed', label: '@item.vault' },
    ]),
  ],
};

/**
 * `libs/relationship/newsletter/*` — the newsletter as its own feature (spec 1.213). It used to ride on the
 * `group` part of `subject`; a newsletter group is still a `GroupModel` (so it depends on `subject`, which owns
 * `libs/subject/group`), but subscriptions, sign-ups and the `/newsletter` overview belong to this block.
 * Opt-in (`beta`). `newsletterSubscriptions` holds subscriber addresses (personal data).
 */
const newsletter: FeatureBlock = {
  id: 'newsletter',
  bundle: 'communication',
  label: '@tenant/util.feature.newsletter.label',
  icon: 'mail',
  defaultAvailability: 'ga', // ga for every tenant since 2026-12-11
  dependsOn: ['subject'],
  collections: ['newsletterSubscriptions', 'newsletterSignups'],
  // Nested under «Kommunikation» since 2026-12-12 (was a root row).
  menu: [
    commMenuParent([
      { key: 'newsletter-all', name: 'newsletter-all', url: '/newsletter', action: 'navigate', roleNeeded: 'registered', icon: 'mail', label: '@relationship/newsletter/feature.my_title' },
    ]),
  ],
};

/**
 * `mailing` — Versandinformationen (spec 1.145): the overview of the sends (mail, letters) and their status,
 * `/mailings/**`. A block of its own since 2026-12-12 (owner ruling: «installierbar per Feature»); it used to
 * ride on `subject`, whose comm center (person/org list «…» › Kommunikation) starts the sends.
 * `dependsOn: ['subject']` — the overview only shows what that comm center wrote. The comm center itself
 * stays in `subject`. `scripts/migrate-comm-menu.mjs` gives the block to every tenant that runs `subject`,
 * so nobody loses the overview with the split.
 *
 * Menu: «Versandinformationen» (`memberAdmin`, matches `isMemberAdminGuard` on the route and the `mailings`
 * read rule) under «Kommunikation», and the list's «…» context menu `c-mailings` (a new Versand to persons
 * picked first; the `url` is the list's method name).
 */
const mailing: FeatureBlock = {
  id: 'mailing',
  bundle: 'communication',
  label: '@tenant/util.feature.mailing.label',
  icon: 'send',
  defaultAvailability: 'ga',
  dependsOn: ['subject'],
  collections: ['mailings'],
  menu: [
    commMenuParent([
      { key: 'mailing-all', name: 'mailing-all', url: '/mailings/all', action: 'navigate', roleNeeded: 'memberAdmin', icon: 'send', label: '@item.mailing-all' },
    ]),
    { key: 'c-mailings', name: 'c-mailings', url: '', action: 'context', roleNeeded: 'memberAdmin', icon: 'help-circle', label: '', children: [
      { key: 'mailing-new', name: 'mailing-new', url: 'newVersand', action: 'call', roleNeeded: 'memberAdmin', icon: 'add-circle', label: '@item.mailing-new' },
    ] },
  ],
};

/**
 * `libs/social/congrats/*` — Glückwünsche (spec 1.251): a celebration card for one person, private to its author until
 * its date, then owned by the recipient. The archive is for every registered member, preparing a card needs
 * `contentAdmin`. The greeting itself does not depend on this block: a card also greets where the menu rows are off.
 */
const congrats: FeatureBlock = {
  id: 'congrats',
  bundle: 'communication',
  label: '@tenant/util.feature.congrats.label',
  icon: 'gift',
  defaultAvailability: 'ga',
  dependsOn: [],
  collections: ['congrats', 'congratsTemplates'],
  menu: [
    commMenuParent([
      { key: 'congrats', name: 'congrats', url: '/congrats/my/c-congrats', action: 'navigate', roleNeeded: 'registered', icon: 'gift', label: '@item.congrats' },
      { key: 'congrats-authored', name: 'congrats-authored', url: '/congrats/authored/c-congrats', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'edit', label: '@item.congrats-authored' },
      { key: 'congrats-templates', name: 'congrats-templates', url: '/congrats/templates', action: 'navigate', roleNeeded: 'contentAdmin', icon: 'calendar', label: '@item.congrats-templates' },
    ]),
    { key: 'c-congrats', name: 'c-congrats', url: '', action: 'context', roleNeeded: 'contentAdmin', icon: 'help-circle', label: '', children: [
      { key: 'congrats-add', name: 'congrats-add', url: 'add', action: 'call', roleNeeded: 'contentAdmin', icon: 'add-circle', label: '@item.congrats-add' },
    ] },
  ],
};

/**
 * `libs/relationship/absence/*` — Abwesenheiten: who is away, visible to every registered member. The list hangs in
 * `calendar-tasks-menu`, not in `subjects-menu`, which is for privileged users only. The context menu enters an absence
 * for somebody else: its `registered` role is not the gate, `AbsenceList` shows the button to privileged and memberAdmin only
 * (two sibling roles, one `roleNeeded` cannot name both). One's own absence is entered in the profile.
 */
const absence: FeatureBlock = {
  id: 'absence',
  bundle: 'members',
  label: '@tenant/util.feature.absence.label',
  icon: 'vacation',
  defaultAvailability: 'ga',
  dependsOn: ['subject'],
  collections: ['absences'],
  menu: [
    calendarTasksMenuParent([
      { key: 'absence-all', name: 'absence-all', url: '/absence/all/c-absences', action: 'navigate', roleNeeded: 'registered', icon: 'vacation', label: '@item.absence-all' },
    ]),
    { key: 'c-absences', name: 'c-absences', url: '', action: 'context', roleNeeded: 'registered', icon: 'help-circle', label: '', children: [
      { key: 'absence-add', name: 'absence-add', url: 'add', action: 'call', roleNeeded: 'registered', icon: 'add-circle', label: '@item.absence-add' },
    ] },
  ],
};

export const FEATURE_BLOCKS: FeatureBlock[] = [
  calevent, course, calendarSync, fileTransfer, externalDocs, learningBlock, mailing, newsletter, uhu, marketplace, newsCenter, congrats, vault, aoc, activity, task, instruments, swot, pestel, bmc, eisenhower, whiteboard, mindmap, vectordraw, presentation, clock, games, quiz, zip, hearingQuiz, crossword, muehle, battleship, bimaru, sudoku, murdoku, memory, backgammon, klondike, mahjong, jasstafel, schieber, kringdog, tetris, mampf, wordle, chess,
  auth, cms, user, profile, session, security, i18n, avatar, category, comment, geo, trip, tracker, consent,
  subject, relationship, absence, vcard, contactsDav,
  resource, mobility,
  finance, costAccounting, expense, asset, memberFee, trainerBilling, esign, pdfTemplate,
  documentBlock, contracts, meeting, diary, journal,
  chat, video, socialFeed, forms,
  crm, business, alias, weather, energy,
];
