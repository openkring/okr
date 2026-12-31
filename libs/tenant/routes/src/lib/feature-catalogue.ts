import { inject } from '@angular/core';
import type { CanDeactivateFn, Route } from '@angular/router';
import { isAdminGuard, isAuthenticatedGuard, isContentAdminGuard, isContractReaderGuard, isEventAdminGuard, isMemberAdminGuard, isPrivilegedGuard, isResourceStaffGuard, isTreasurerGuard, isTripAdminGuard, loadConfirmPasswordResetPage, loadHandoffPage, loadLoginPage, loadLogoutPage, loadPasswordResetPage } from '@okr/auth-feature';
import { loadVideoCallLinkPage } from '@okr/video-feature';
import { loadMenuList } from '@okr/cms-menu-feature';
import { loadAlbumPage, loadPageDispatcher, loadPageIntegrity, loadPageList, loadPublicAlbumPage, loadVideoPage } from '@okr/cms-page-feature';
import { AppStore } from '@okr/shared-feature';
import { canUseFlightTracker } from '@okr/tenant-util';
import { memberFeesRedirectGuard } from './member-fees-redirect';
import { userEditRedirect } from './user-edit-redirect';
import { BOAT_DAMAGE_REPORTER, RESOURCE_EDIT_MODAL } from '@okr/resource-ui';
import { loadCalEventList, loadYearlyEvents } from '@okr/calendar-calevent-feature';
import { loadSectionAllList } from '@okr/cms-section-feature';
import { loadDocumentList, loadDocumentOrphans, loadOfflineFolders } from '@okr/content-document-feature';
import { loadActivityList } from '@okr/activity-feature';
import { loadAbsenceList } from '@okr/relationship-absence-feature';

/**
 * A feature block's Angular ROUTE fragment — `canActivate` guards + `loadComponent`. Split
 * out of `@okr/tenant-util`'s `FeatureBlock` (metadata only) because blocks eagerly import
 * `isAdminGuard`/`isAuthenticatedGuard` from `@okr/auth-feature`, which pulls in
 * `@angular/core` (`inject`) and `@okr/shared-feature`'s `AppStore` (an NgRx Signal Store).
 * `apps/functions` needs the metadata but must never import this: confirmed empirically —
 * adding `FEATURE_CATALOGUE` (the old, unsplit export) to the Cloud Functions build grew
 * `dist/apps/functions/main.cjs` from 3.9MB to 15MB and shipped live `@angular/core`
 * symbols into the Node runtime (task-8 report).
 *
 * Joined to `FEATURE_BLOCKS` (`@okr/tenant-util`) by `id`. `feature-catalogue.sync.spec.ts`
 * fails CI if the two arrays ever drift apart; `feature-catalogue.spec.ts` (route-coverage)
 * fails if a menu url declared in `FEATURE_BLOCKS` resolves against no route here.
 */
export interface BlockRoutes {
  /** Joins to `FeatureBlock.id` in `@okr/tenant-util`'s `FEATURE_BLOCKS`. */
  id: string;
  /** Lazy route fragment this block owns. Called only when composing the table. */
  routes: () => Route[];
}

const calevent: BlockRoutes = {
  id: 'calevent',
  routes: (): Route[] => [
    {
      path: 'calevent',
      canActivate: [isAuthenticatedGuard],
      children: [{
        // No privileged guard: every authenticated member must reach the event list.
        // CalEventList gates create/edit/delete itself via canChange().
        path: ':listId/:contextMenuName',
        loadComponent: loadCalEventList,
        // No `view` here: route `data` outranks query params in Angular's input binder
        // ({...queryParams, ...params, ...data}), so a `data.view` would make menu urls
        // like `/calevent/all/c-calevents?view=list` impossible. 'grid' is the input default.
        data: { color: 'secondary', showMenu: true },
      }],
    },
    // Owns only ITS OWN child of the shared 'public' path (task 12 review round 2: this
    // fragment used to live verbatim inside the always-on `cms` block, which meant a
    // tenant with `calevent` switched off would still ship `/public/calendar` rendering
    // `CalEventList` once Task 19 drives the real route table from this catalogue — the
    // enablement gate bypassed through a core block, and calendar-calevent-feature never actually
    // droppable from the bundle. Same precedent as `profile` owning only its own child of
    // the shared 'person' path.
    {
      path: 'public',
      children: [{
        path: 'calendar',
        loadComponent: loadCalEventList,
        data: { listId: 'public', view: 'list', showMenu: false },
      }],
    },
    // Added (task 14 reconciliation): app.routes.ts's third `calendar-calevent-feature` route, missed
    // when this block was first catalogued (task 5 copied only the list route). Same
    // `calevents` collection as `CalEventList` — no new collection.
    {
      path: 'yearlyevents',
      canActivate: [isAuthenticatedGuard],
      // NO ROLE GUARD, by ruling R-8 (2026-09-07), same shape as `calevent` above and R-7 on
      // `document`. The child carried `isPrivilegedGuard` since it was catalogued, but the menu
      // row's role is a per-tenant decision — p13 forked `yearlyevent-all` to `registered`, so
      // registered members saw the row and the click did nothing (`isPrivilegedGuard` returns
      // plain `false`: no redirect, no message). `YearlyEvents` gates edit/delete and the context
      // menu itself (`readOnly`, `addActionSheetButtons`), and the collection is the same
      // `calevents` every member may already read via `CalEventList`. Each menu doc's
      // `roleNeeded` decides who sees the row; the parent's `isAuthenticatedGuard` stays.
      children: [{ path: ':listId/:contextMenuName', loadComponent: loadYearlyEvents }],
    },
  ],
};

const course: BlockRoutes = {
  id: 'course',
  routes: () => [
    // Training courses (spec 1.132), a block of its own since 2026-11-19 (it used to sit inside `calevent`, so every
    // calendar tenant got «Kurse»). Reached from `c-calevents` (row `calevent-courses`, group calendars only) and
    // `courses-all` under Buchhaltung, both co-declared by the `course` block.
    // Any authenticated member may open the list: courses are readable tenant-wide (firestore.rules), and the list
    // gates create / edit / archive / the yearly totals itself (`course-access.util`, `CourseStore`).
    // `course/table/:courseKey` is the course table page (attendance, lock, exports, request). The route only needs a
    // login; the TABLE is gated per spec §13 (`mayViewCourseTable`: course staff, group admin, treasurer, privileged,
    // members of the course group, the attendees — everybody else gets «not found»), and `CourseTableStore` gates every
    // action and the finance read itself. Two segments, so it never collides with the three-segment list route.
    {
      path: 'course',
      canActivate: [isAuthenticatedGuard],
      children: [
        {
          path: 'table/:courseKey',
          loadComponent: () => import('@okr/calendar-course-feature').then(m => m.CourseTablePage),
        },
        {
          path: ':groupKey/:listId/:contextMenuName',
          loadComponent: () => import('@okr/calendar-course-feature').then(m => m.CourseList),
        },
      ],
    },
  ],
};

/**
 * RECONCILED (task 18) against every `aoc` child in `app.routes.ts:388-408`. Task 5 copied
 * SIX of them; the live app declares SIXTEEN. The ten added here — `chat`, `account`,
 * `sessions`, `doc` (since moved to `/document/orphans`), `tag`, `email`, `bexio`, `srv`, `trip`, `website` — were unreachable
 * through the catalogue, which mattered concretely for SIX of them: `sessions`, `chat`,
 * `account`, `doc`, `bexio` and `srv` had live child docs under `aoc-menu`, so the seeded
 * submenu could point at routes this table did not have. All six rows have since left
 * `aoc-menu` (1.101 phases 2–5); since phase 5 `aoc-menu` holds only the four hub rows, and
 * `/aoc/sessions` and `/aoc/email` are reached through hub cards. The other four (`tag`,
 * `email`, `trip`, `website`) were simply unrouted here: `tag` and `website` have live docs
 * under `cms-menu` rather than `aoc-menu` (see the `aoc` block in `feature-blocks.ts`), and
 * `trip` had no menu doc at all (it has since moved to `/trips/maintenance`).
 *
 * GUARD: `app.routes.ts:389` has `canActivate: [isAdminGuard]` — the factory UNCALLED, i.e.
 * the whole `/aoc/*` admin console is open to any authenticated user in the live app today.
 * Written CALLED here, and that correction stands for every screen below.
 *
 * WHERE THE ADMIN GATE NOW SITS, AND WHY IT MOVED (owner ruling, 2026-08-05). The ruling
 * softens `aoc/website` and `/aoc/srv` to match their menu documents (`aoc-website` and
 * `aoc-srv` (moved to Mitglieder in 1.101 phase 3), both `roleNeeded: contentAdmin`). Softening those two children ALONE would have
 * changed nothing: Angular evaluates an ancestor's `canActivate` before activating any
 * descendant, so the parent `isAdminGuard()` would still have bounced every non-admin before
 * the child guard ran. The gate therefore moved DOWN — the parent keeps only the floor every
 * `/aoc` screen shares, and each child the ruling does not touch carries its own
 * `isAdminGuard()`. Effective access for those children is byte-for-byte what it was; only its
 * expression changed. (That first pass made the floor `isPrivilegedGuard` and left FOURTEEN
 * admin children; ruling R-5, below, superseded both numbers — read on before relying on this
 * paragraph.)
 *
 * Two alternatives were considered and rejected. (1) Weakening the parent WITHOUT re-gating
 * the children would relax fourteen genuinely admin-only screens — roles, user accounts,
 * storage, data — to `privileged`, which is not what was ruled. (2) Splitting `/aoc` into two
 * sibling fragments (one admin, one privileged) would lean on the router backtracking to a
 * later sibling when a child fails to match, while a FAILED GUARD does not backtrack at all —
 * a subtle dependency on recognizer behaviour for no benefit over an explicit per-child guard.
 *
 * WHAT THE FLOOR IS, AFTER RULING R-5 (2026-08-05). R-5 added `isContentAdminGuard` and put it
 * on `aoc/website`, `/aoc/srv` and `/aoc/tag`, so the parent's floor had to change again: an
 * `isPrivilegedGuard` floor is `hasRole('privileged')` → `['privileged', 'admin']`, which does
 * NOT admit `contentAdmin` and would have bounced exactly the users R-5 exists to let in —
 * the same defeat-by-ancestor as softening the children alone.
 *
 * The floor is now `isContentAdminGuard()`, and that is not a guess: it is the UNION of what
 * the children require. Fourteen require `admin` (`['admin']`); three require `contentAdmin`
 * (`['contentAdmin', 'admin']`). The union is `['contentAdmin', 'admin']`, i.e. exactly
 * `hasRole('contentAdmin')`. No `/aoc` child admits `privileged` any more (the one that did,
 * `website`, is now contentAdmin-gated), so nothing is locked out by it. Dropping the floor to
 * `isAuthenticatedGuard` instead was considered and rejected: it would be equally correct while
 * every child stays guarded, but it makes a forgotten child guard mean "open to any logged-in
 * member" rather than "still contentAdmin-only" — the tightest floor that satisfies the ruling
 * is the one that fails safest.
 *
 * Ruling R-6 (same day) swapped seven MORE routes to `isContentAdminGuard()`, but none of them
 * is under `/aoc` — so the union above is unchanged and this floor still holds.
 *
 * ⚠️ CONSEQUENCE: a child added here without a `canActivate` inherits the FLOOR
 * (`contentAdmin`), not `admin`. `feature-catalogue.guards.spec.ts` fails if any `/aoc` child
 * lacks its own guard, or if any child outside the three R-5 names is reachable by a non-admin
 * — do not delete that test, it is the whole safety net of this arrangement.
 */
const aoc: BlockRoutes = {
  id: 'aoc',
  routes: (): Route[] => [
  // The former UHU report queue `/aoc/uhu-moderation` (spec 1.188 §16): since the owner decisions (Q5) the moderation
  // page is `private/uhu/moderation` (below); this redirect keeps old bookmarks and push links working. A top-level
  // fragment ahead of `aoc`, NOT an `/aoc` child: the children carry no redirects (guards spec) and every one its own
  // role guard. Angular backtracks out of `aoc` when no child matches, so the fragment's place is not load-bearing.
  { path: 'aoc/uhu-moderation', redirectTo: '/private/uhu/moderation', pathMatch: 'full' },
  {
    path: 'aoc',
    // The FLOOR every `/aoc` screen shares — the union of the children's own requirements, NOT
    // the admin gate. The admin gate lives on the admin-only children below (the ones the
    // 2026-08-05 rulings do not name). See the block comment for why it is contentAdmin and not privileged
    // (R-5) nor merely authenticated.
    canActivate: [isContentAdminGuard()],
    children: [
      // 1.101 phase 5: the four AOC hub areas (Zugang, Betrieb, Konfiguration, Datenqualität) — fixed
      // paths, one component, the area taken from route data. Paths match `AOC_AREA_ROUTES` in @okr/aoc-util.
      { path: 'access',     canActivate: [isAdminGuard()], data: { area: 'access' }, loadComponent: () => import('@okr/aoc-feature').then(m => m.AocHub) },
      { path: 'ops',        canActivate: [isAdminGuard()], data: { area: 'ops' },    loadComponent: () => import('@okr/aoc-feature').then(m => m.AocHub) },
      { path: 'config',     canActivate: [isAdminGuard()], data: { area: 'config' }, loadComponent: () => import('@okr/aoc-feature').then(m => m.AocHub) },
      { path: 'data',       canActivate: [isAdminGuard()], data: { area: 'data' }, loadComponent: () => import('@okr/aoc-feature').then(m => m.AocHub) },
      // SOFTENED by owner ruling R-5, 2026-08-05, to match the live `tag-all` menu doc's
      // `roleNeeded: contentAdmin`. The fifth mismatch, found while applying the first four and
      // explicitly folded into the ruling.
      { path: 'tag',        canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/aoc-feature').then(m => m.AocTag) },
      { path: 'email',      canActivate: [isAdminGuard()], loadComponent: () => import('@okr/aoc-feature').then(m => m.AocEmail) },
      { path: 'sessions',   canActivate: [isAdminGuard()], loadComponent: () => import('@okr/aoc-feature').then(m => m.AocSession) },
      // how each user is notified (spec 1.241 §10); reached through the «Benachrichtigungen» hub card
      { path: 'notifications', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/aoc-feature').then(m => m.AocNotifications) },
      { path: 'status',     canActivate: [isAdminGuard()], loadComponent: () => import('@okr/aoc-feature').then(m => m.AocStatus) },
      // Gemini cost, budget and block (spec 1.231 §7); reached through the «Gemini-Kosten» hub card, operator only
      { path: 'gemini',     canActivate: [isAdminGuard()], loadComponent: () => import('@okr/aoc-feature').then(m => m.AocGemini) },
      // `website` (`aoc-website`, «Website editieren») retired 2026-11-16 (spec 1.153 plan part 3, Task 11):
      // the published website is edited in the CMS sitemap; `websiteContent` is archived.
    ],
  },
  // Workflow rules (spec 1.35). A TOP-LEVEL fragment, not an `/aoc` child, because the
  // screen is a standard list + edit modal from `@okr/system-workflow-feature` rather than
  // an AOC console panel — but it is contributed by THIS block because its menu row lives
  // in the AOC submenu and `system` is not a block of its own (see NON_BLOCK_DOMAINS: the
  // rule ENGINE is a Cloud Function that cannot be gated). Same owner-vs-target split as
  // the trip maintenance route, in the same direction: aoc owns the entry point, another lib ships
  // the screen.
  {
    path: 'workflow/:listId/:contextMenuName',
    canActivate: [isAdminGuard()],
    loadComponent: () => import('@okr/system-workflow-feature').then(m => m.WorkflowRuleList),
  },
  // Approvals (spec 2026-08-15). Same fragment, but only `isAuthenticatedGuard`: any member
  // can BE an approver, and the `decideApproval` callable — not the route — is the
  // authorisation boundary. The route only decides who may look at the inbox.
  {
    path: 'approval/:listId',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/system-workflow-feature').then(m => m.ApprovalList),
  },
  // UHU moderation (spec 1.188, owner decisions Q5; controller ruling in Task 7). Contributed by THIS core block, not by
  // `uhu`, so it exists whether or not the tenant has UHU on: the operator (bka) moderates every club's UHU, and the
  // AOC card, the `/aoc/uhu-moderation` redirect and the moderation push links all land here. Same owner-vs-target
  // split as the workflow route above. Only `isAuthenticatedGuard`: moderators are ordinary members of any tenant, and
  // the page shows `moderation_only_operator` to everybody else; the callables are the authorisation boundary. Must
  // stay before `cms` in `FEATURE_ROUTES` (it would otherwise match `private/:id/:contextMenuName`).
  {
    path: 'private/uhu/moderation',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/social-uhu-feature').then(m => m.UhuModerationPage),
  },
  // UHU help library (spec 1.188 §10): here and not in the `uhu` block for the same reason as the moderation page —
  // where a club switched UHU off, its authors still reach their OWN entries to withdraw or remove them (the profile's
  // «Meine Daten» links here). The pages show only those own entries then; the rules are the boundary.
  {
    path: 'private/uhu/library',
    pathMatch: 'full',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/social-uhu-feature').then(m => m.UhuLibraryList),
  },
  {
    path: 'private/uhu/library/:key',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/social-uhu-feature').then(m => m.UhuLibraryEntryPage),
  }],
};

const auth: BlockRoutes = {
  id: 'auth',
  routes: (): Route[] => [{
    path: 'auth',
    children: [
      { path: '', redirectTo: 'login', pathMatch: 'full' },
      { path: 'login', loadComponent: loadLoginPage },
      // app switcher without a second sign-in (2026-12-18): redeems the one-time code in the fragment
      { path: 'handoff', loadComponent: loadHandoffPage },
      { path: 'logout', canActivate: [isAuthenticatedGuard], loadComponent: loadLogoutPage },
      { path: 'pwdreset', loadComponent: loadPasswordResetPage },
      { path: 'confirm', loadComponent: loadConfirmPasswordResetPage },
    ],
  }],
};

const cms: BlockRoutes = {
  id: 'cms',
  routes: (): Route[] => [
    {
      // A Mitteilung (spec 1.145 §10), opened from the dashboard's notices section or from its push.
      // In the always-on cms block so every member's push opens. No role guard: the `notices` read
      // rule lets only the recipients (and memberAdmin / privileged) read it; NoticePage shows the
      // not-found state for anyone else.
      path: 'notice',
      canActivate: [isAuthenticatedGuard],
      children: [
        {
          // Mitteilungen: all of the reader's notices, behind the section's «Alle Mitteilungen» button
          path: '',
          pathMatch: 'full',
          loadComponent: () => import('@okr/content-notice-feature').then(m => m.NoticeListPage),
        },
        {
          path: ':noticeKey',
          loadComponent: () => import('@okr/content-notice-feature').then(m => m.NoticePage),
          data: { color: 'secondary' },
        },
      ],
    },
    {
      // 'calendar' deliberately NOT here — it moved to calevent's own 'public' fragment
      // (task 12 review round 2). See the comment there for why.
      path: 'public',
      children: [
        {
          // `news_@TID@`, not `news`: page document ids are GLOBAL (one Firestore
          // collection for every tenant), so a literal id here served scs's blog page to
          // every tenant. PageDispatcher resolves the @TID@ placeholder, same as it does
          // for section keys.
          path: 'news',
          loadComponent: loadPageDispatcher,
          data: { id: 'news_@TID@', showMenu: false },
        },
        {
          // A published gallery, for visitors who are not signed in. MUST stay above the
          // ':id/:contextMenuName' entry below, which would otherwise swallow it as
          // id='album' / contextMenuName='<slug>'.
          //
          // Unlike '/album/<folderKey>' (authenticated, reads Firestore) this addresses the
          // folder by its public `name` slug and reads the publicApi function: `folders` and
          // `docs` are `allow read: if tenantRead()`, so an anonymous visitor cannot read them
          // directly at all. The function applies the publication gate (`-public` key suffix
          // AND `public` tag), so no guard here can be the thing that protects the data.
          path: 'album/:id',
          loadComponent: loadPublicAlbumPage,
          data: { color: 'secondary' },
        },
        {
          path: ':id/:contextMenuName',
          loadComponent: loadPageDispatcher,
          data: { color: 'secondary' },
        },
        {
          path: ':id',
          loadComponent: loadPageDispatcher,
          data: { color: 'secondary' },
        },
      ],
    },
    {
      path: 'private',
      canActivate: [isAuthenticatedGuard],
      children: [
        {
          // One sitemap for app and website (spec 1.185 §6). `target` ('app' | 'web') binds to the
          // Sitemap input. Both MUST stay above ':id/:contextMenuName' / ':id', which would swallow
          // them as id='sitemap'.
          path: 'sitemap/:target',
          canActivate: [isContentAdminGuard()],
          loadComponent: () => import('@okr/cms-website-feature').then(m => m.Sitemap),
        },
        {
          path: 'sitemap',
          canActivate: [isContentAdminGuard()],
          loadComponent: () => import('@okr/cms-website-feature').then(m => m.Sitemap),
        },
        {
          // The former website sitemap (spec 1.153) — one site per tenant, so the siteId is dropped.
          // MUST stay above ':id/:contextMenuName' (id='website', contextMenuName='sitemap').
          path: 'website/sitemap/:siteId',
          redirectTo: 'sitemap/web',
        },
        {
          path: ':id/:contextMenuName',
          loadComponent: loadPageDispatcher,
          data: { color: 'secondary' },
        },
        {
          path: ':id',
          loadComponent: loadPageDispatcher,
          data: { color: 'secondary' },
        },
      ],
    },
    {
      // The album as a first-class screen, rooted at a storage folder — NOT at a page document.
      // `AlbumPage` was written for exactly this (`id` = FolderModel okey) but had no route: it
      // was reachable only through `PageDispatcher`'s `@case ('album')`, and no page document
      // anywhere carries `type: 'album'`, so the component was unreachable. Without this route a
      // deep link (an event's album, say) costs one page document per target folder.
      // Guard: authenticated only, matching `document`'s ruling R-7 — `folders`/`docs` are
      // `allow read: if tenantRead()`, so any member may already read what this renders, and the
      // role question belongs to whichever menu doc or record links here.
      path: 'album',
      canActivate: [isAuthenticatedGuard],
      children: [
        {
          path: ':id/:contextMenuName',
          loadComponent: loadAlbumPage,
          data: { color: 'secondary' },
        },
        {
          path: ':id',
          loadComponent: loadAlbumPage,
          data: { color: 'secondary' },
        },
      ],
    },
    {
      // Canonical link of one private album video (spec 1.82): `<origin>/video/<docKey>`.
      // Deliberately NOT under /private/ — `private/:id/:contextMenuName` would capture it.
      // Authenticated only: the real access check is `signVideoUrls` (room membership / folder
      // access), and every refusal renders the same neutral "not available" text.
      path: 'video/:docKey',
      canActivate: [isAuthenticatedGuard],
      loadComponent: loadVideoPage,
    },
    {
      path: 'page',
      canActivate: [isAuthenticatedGuard],
      children: [
        // Content integrity (moved from AOC, spec 1.101 phase 2). BEFORE `:listId/:contextMenuName`,
        // which would otherwise swallow `integrity` as a listId.
        { path: 'integrity', canActivate: [isContentAdminGuard()], loadComponent: loadPageIntegrity },
        // ACCESS REDUCED by owner ruling R-6, 2026-08-05 — this is not a tidy-up. The route now
        // matches the `page-all` menu doc's `roleNeeded: contentAdmin`, and a `privileged`-only
        // user LOSES access to the page editor they can open today: `privileged` and
        // `contentAdmin` are disjoint apart from `admin` (`hasRole` maps each to
        // `[<role>, 'admin']`), so this swap admits contentAdmins and excludes privileged. The
        // owner was offered a union guard that would have kept both and chose the swap
        // deliberately: privileged was never meant to do CMS work.
        { path: ':listId/:contextMenuName', canActivate: [isContentAdminGuard()], loadComponent: loadPageList },
      ],
    },
    {
      path: 'section',
      canActivate: [isAuthenticatedGuard],
      children: [
        // ACCESS REDUCED by owner ruling R-6, 2026-08-05: matches the `section-all` menu doc's
        // `roleNeeded: contentAdmin`, and a `privileged`-only user loses access to the section
        // list. See the `page` fragment above for the full rationale.
        { path: 'all', canActivate: [isContentAdminGuard()], loadComponent: loadSectionAllList },
      ],
    },
    {
      path: 'menu',
      canActivate: [isAuthenticatedGuard],
      children: [
        // ACCESS REDUCED by owner ruling R-6, 2026-08-05: matches the `menu-all` menu doc's
        // `roleNeeded: contentAdmin`, and a `privileged`-only user loses access to the menu
        // editor. See the `page` fragment above for the full rationale.
        { path: 'all', canActivate: [isContentAdminGuard()], loadComponent: loadMenuList },
      ],
    },
    {
      path: 'icon',
      canActivate: [isAuthenticatedGuard],
      // 2.109: the content admin's icon repository (menu row `icon-all`); the list ignores listId.
      children: [{ path: ':listId/:contextMenuName', canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/cms-icon-feature').then(m => m.IconList) }],
    },
  ],
};

const user: BlockRoutes = {
  id: 'user',
  routes: (): Route[] => [{
    path: 'user',
    canActivate: [isAuthenticatedGuard],
    children: [
      // «Benutzer & Zugänge» (spec 1.101 phase 4): admin, matching the `user-all` row's `roleNeeded`.
      { path: ':listId/:contextMenuName', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/user-feature').then(m => m.UserList) },
      // The retired UserEditPage (it could not save): the list opens the user's modal for `?edit=`.
      { path: ':userKey', redirectTo: userEditRedirect },
    ],
  }],
};

const profile: BlockRoutes = {
  id: 'profile',
  routes: (): Route[] => [{
    // Shares the 'person' top-level path with the `subject` block's own route fragment
    // (task 13) — only the 'profile' child belongs to this block. composeFeatureRoutes
    // just concatenates fragments for route-coverage matching, so two blocks each owning a
    // 'person' fragment is safe; it is never used to assemble the real app.routes.ts.
    path: 'person',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: 'profile', loadComponent: () => import('@okr/profile-feature').then(m => m.ProfileEditPage), data: { preload: true } },
    ],
  }],
};

const session: BlockRoutes = {
  id: 'session',
  routes: (): Route[] => [],
};

const security: BlockRoutes = {
  id: 'security',
  routes: (): Route[] => [{
    // Privacy 1.19 Phase 5C/5D — the Bearbeitungsverzeichnis and the privacy audit.
    // Admin-only: both disclose the tenant's full processing landscape.
    path: 'security',
    // Corrected from app.routes.ts's uncalled `isAdminGuard` at this and the three
    // `canActivate` sites below (4 of the 12 uncalled-guard sites live in this one fragment).
    canActivate: [isAdminGuard()],
    children: [
      {
        path: 'register',
        canActivate: [isAdminGuard()],
        loadComponent: () => import('@okr/security-processing-feature').then(m => m.ProcessingRegisterPage),
      },
      {
        path: 'register/:key',
        canActivate: [isAdminGuard()],
        loadComponent: () => import('@okr/security-processing-feature').then(m => m.ProcessingActivityPage),
      },
      {
        path: 'privacy-audit',
        canActivate: [isAdminGuard()],
        loadComponent: () => import('@okr/security-audit-feature').then(m => m.PrivacyAuditPage),
      },
    ],
  }],
};

const i18n: BlockRoutes = {
  id: 'i18n',
  routes: (): Route[] => [{
    path: 'i18n',
    // Corrected from app.routes.ts's uncalled `isAdminGuard` (both this and the 'defaults'
    // child below).
    canActivate: [isAdminGuard()],
    children: [
      {
        path: 'defaults',
        canActivate: [isAdminGuard()],
        loadComponent: () => import('@okr/i18n-feature').then(m => m.I18nDefaultList),
      },
      {
        path: 'overrides',
        canActivate: [isPrivilegedGuard],
        loadComponent: () => import('@okr/i18n-feature').then(m => m.I18nOverrideList),
      },
    ],
  }],
};

const avatar: BlockRoutes = {
  id: 'avatar',
  routes: (): Route[] => [],
};

const category: BlockRoutes = {
  id: 'category',
  routes: (): Route[] => [{
    path: 'category',
    canActivate: [isAuthenticatedGuard],
    children: [
      // ACCESS REDUCED by owner ruling R-6, 2026-08-05: the route now matches the
      // `category-all` menu doc's `roleNeeded: contentAdmin`, and a `privileged`-only user
      // LOSES access to the category admin screen — `privileged` and `contentAdmin` are
      // disjoint apart from `admin`. The owner chose this swap over a union guard deliberately;
      // see the `page` fragment in the `cms` block for the full rationale.
      { path: ':listId/:contextMenuName', canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/category-feature').then(m => m.CategoryList) },
    ],
  }],
};

const comment: BlockRoutes = {
  id: 'comment',
  routes: (): Route[] => [],
};

const geo: BlockRoutes = {
  id: 'geo',
  routes: (): Route[] => [
    {
      path: 'location',
      canActivate: [isAuthenticatedGuard],
      // ACCESS REDUCED by owner ruling R-6, 2026-08-05: the child now matches the
      // `location-all` menu doc's `roleNeeded: contentAdmin`, and a `privileged`-only user
      // LOSES access to the locations admin screen — `privileged` and `contentAdmin` are
      // disjoint apart from `admin`. The owner chose this swap over a union guard deliberately;
      // see the `page` fragment in the `cms` block for the full rationale.
      children: [{ path: ':listId/:contextMenuName', canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/location-feature').then(m => m.LocationList) }],
    },
  ],
};

/**
 * Logbuch / Fahrtenbuch. Split out of `geo` on 2026-08-24 together with its metadata block
 * (see `trip` in `feature-blocks.ts` for the why): `geo` is `core: true`, so as long as this
 * route and its menu rows lived there, every tenant got a Logbuch they could not switch off.
 */
const trip: BlockRoutes = {
  id: 'trip',
  routes: (): Route[] => [
    {
      path: 'trips',
      canActivate: [isAuthenticatedGuard],
      children: [
        // Logbuch maintenance (moved from AOC, spec 1.101 phase 2). BEFORE `:listId/:contextMenuName`,
        // which would otherwise swallow `maintenance` as a listId. tripAdmin: trips are writable by any
        // tenant member (firestore.rules `match /trips`), so the route guard is the only gate.
        { path: 'maintenance', canActivate: [isTripAdminGuard()], loadComponent: () => import('@okr/trip-feature').then(m => m.TripMaintenance) },
        // Kiosk devices (moved from AOC, spec 1.101 phase 2). Admin: `kiosk-status` is writable by admins only.
        { path: 'kiosk', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/trip-feature').then(m => m.TripKiosk) },
        // The departure board of the club's own place (spec 1.130): under /trips, the only tree the kiosk lock lets through.
        { path: 'departures', loadComponent: () => import('@okr/trip-feature').then(m => m.TripDepartures) },
        { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/trip-feature').then(m => m.TripList) },
      ],
    },
  ],
};

const tracker: BlockRoutes = {
  id: 'tracker',
  routes: (): Route[] => [
    // The tracker (spec 1.121, 1.123 §8) behind its own switch (split out of `trip` on 2026-11-26), for the `trip-tracker` menu row. Apps that
    // record (bkg, scs) also mount TRACKER_ROUTES before the app-ready gate; that ungated copy matches first.
    // Lazy, so no app's start bundle carries the tracker. No kiosk guard here: this copy sits inside each app's
    // feature parent, which in scs (the only app with a kiosk) already carries kioskLockGuard.
    {
      path: 'tracker',
      canActivate: [isAuthenticatedGuard],
      loadChildren: () => import('@okr/mobility-tracker-feature').then(m => m.TRACKER_CHILD_ROUTES),
    },
  ],
};

const consent: BlockRoutes = {
  id: 'consent',
  routes: (): Route[] => [],
};

const subject: BlockRoutes = {
  id: 'subject',
  routes: (): Route[] => [
    {
      // Shares the 'person' top-level path with the (core-catalogued) `profile` block's own
      // route fragment — only the ':listId/:contextMenuName' and ':personKey' children
      // belong to this block; 'profile' belongs to `profile`. `composeFeatureRoutes` just
      // concatenates fragments for route-coverage matching (see `profile`'s comment in the
      // core bundle), so two blocks each owning a 'person' fragment is safe.
      path: 'person',
      canActivate: [isAuthenticatedGuard],
      children: [
        // birthday list (2.84) — reads the dob vault, which only privileged/memberAdmin may
        // read; the guard makes that visible instead of serving an empty list to everyone else
        { path: 'birthday/:listId', canActivate: [isMemberAdminGuard], loadComponent: () => import('@okr/subject-person-feature').then(m => m.BirthdayList) },
        // privacy overview (2.83) — an aggregate of who shields what; persons are tenant-readable,
        // so this guard is the only gate the page has
        { path: 'privacy', canActivate: [isMemberAdminGuard], loadComponent: () => import('@okr/subject-person-feature').then(m => m.PrivacyList) },
        // Bexio contact reconciliation (moved from AOC, spec 1.101 phase 3). BEFORE `:personKey`, which
        // would otherwise swallow `bexio-contacts` as a person key. Admin: the server requires it.
        { path: 'bexio-contacts', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/subject-person-feature').then(m => m.PersonBexio) },
        { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/subject-person-feature').then(m => m.PersonList) },
        { path: ':personKey', loadComponent: () => import('@okr/subject-person-feature').then(m => m.PersonEditPage) },
      ],
    },
    {
      path: 'org',
      canActivate: [isAuthenticatedGuard],
      // 2.109: the staff's list of all orgs (menu row `org-all`, privileged); the list ignores listId.
      children: [{ path: ':listId/:contextMenuName', canActivate: [isPrivilegedGuard], loadComponent: () => import('@okr/subject-org-feature').then(m => m.OrgList) }],
    },
    {
      path: 'group-view',
      canActivate: [isAuthenticatedGuard],
      children: [{ path: ':groupKey', loadComponent: () => import('@okr/subject-group-feature').then(m => m.GroupViewPage) }],
    },
    {
      path: 'group',
      canActivate: [isAuthenticatedGuard],
      children: [
        // A newsletter's subscribers (spec 1.169 §5.8) now live in the newsletter detail view (spec 1.213 §5.6);
        // old links (tasks, mails) are redirected. Before `:listId/:contextMenuName`, which would swallow
        // `<groupKey>/subscribers`.
        { path: ':groupKey/subscribers', redirectTo: '/newsletter/:groupKey' },
        // 2.109: a member's own groups stay open; every other listId (`all`, and any unknown one, which
        // GroupList renders as all groups) is the member admin's overview, guarded like its menu row `group-all`.
        { path: 'my/:contextMenuName', data: { listId: 'my' }, loadComponent: () => import('@okr/subject-group-feature').then(m => m.GroupList) },
        { path: ':listId/:contextMenuName', canActivate: [isMemberAdminGuard], loadComponent: () => import('@okr/subject-group-feature').then(m => m.GroupList) },
        { path: ':groupKey', loadComponent: () => import('@okr/subject-group-feature').then(m => m.GroupViewPage) },
      ],
    },
    {
      path: 'address',
      canActivate: [isAuthenticatedGuard],
      children: [{
        path: ':contextMenuName',
        // Corrected from app.routes.ts's uncalled `isAdminGuard` (task 13; one of the 12
        // uncalled-guard sites the core bundle's report catalogued, the last one not yet
        // owned by a landed block).
        canActivate: [isAdminGuard()],
        loadComponent: () => import('@okr/subject-address-feature').then(m => m.AddressesList),
      }],
    },
    // memberAdmin or privileged (isMemberAdminGuard; the `applications` rules admit both since 2026-11-26).
    // The bare path stays for old bookmarks; the menu row `application-all` carries the context menu name.
    {
      path: 'applications',
      canActivate: [isMemberAdminGuard],
      children: [
        { path: '', loadComponent: () => import('@okr/application-feature').then(m => m.ApplicationList) },
        { path: ':contextMenuName', loadComponent: () => import('@okr/application-feature').then(m => m.ApplicationList) },
      ],
    },
  ],
};

const relationship: BlockRoutes = {
  id: 'relationship',
  routes: (): Route[] => [
    {
      path: 'contact',
      canActivate: [isAuthenticatedGuard],
      children: [{
        path: ':listId/:orgId/:contextMenuName',
        loadComponent: () => import('@okr/relationship-membership-feature').then(m => m.MembershipList),
        data: { color: 'secondary', view: 'contact' },
      }],
    },
    {
      path: 'membership',
      canActivate: [isAuthenticatedGuard],
      children: [
        // SRV / Regasoft reconciliation (moved from AOC, spec 1.101 phase 3). BEFORE the param route,
        // which would otherwise swallow `srv` as a listId. The books and constants stay as they were.
        { path: 'srv', canActivate: [isMemberAdminGuard], loadComponent: () => import('@okr/relationship-membership-feature').then(m => m.MembershipSrv) },
        {
          path: ':listId/:orgId/:contextMenuName',
          loadComponent: () => import('@okr/relationship-membership-feature').then(m => m.MembershipList),
          data: { color: 'secondary', view: 'mcat' },
        },
      ],
    },
    {
      // Retired url (spec 1.108): the member-fee screen moved under `accounting/:accountingTenantId/
      // member-fees/`. Old bookmarks and tenant-authored menu rows redirect into the default books.
      path: 'memberfees',
      canActivate: [isAuthenticatedGuard],
      children: [{ path: ':contextMenuName', canActivate: [memberFeesRedirectGuard], children: [] }],
    },
    {
      path: 'invitation',
      canActivate: [isAuthenticatedGuard],
      children: [
        // 2.109: all invitations are the event admin's (menu row `invitation-all`); `my` and the per-event lists
        // (listId = calevent key; an unknown one matches no event) stay open.
        { path: 'all/:contextMenuName', canActivate: [isEventAdminGuard], data: { listId: 'all' }, loadComponent: () => import('@okr/relationship-invitation-feature').then(m => m.InvitationList) },
        { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/relationship-invitation-feature').then(m => m.InvitationList) },
      ],
    },
    {
      path: 'ownership',
      canActivate: [isAuthenticatedGuard],
      // the ownership ActionSheet opens the resource modal; resource-feature depends on ownership-feature, hence the loader
      // «Schaden melden» on a boat row is the Logbuch's report flow (trip-feature), loaded on demand
      providers: [
        { provide: RESOURCE_EDIT_MODAL, useValue: () => import('@okr/resource-feature').then(m => m.ResourceEditModal) },
        { provide: BOAT_DAMAGE_REPORTER, useValue: () => import('@okr/trip-feature').then(m => m.reportBoatDamage) },
      ],
      // 2.109: the club boats are every member's list; all other listIds (all, lockers, keys, privateBoats, and
      // any unknown one, which OwnershipList renders as all ownerships) are the resource admin's.
      children: [
        { path: 'scsBoats/:contextMenuName', data: { listId: 'scsBoats' }, loadComponent: () => import('@okr/relationship-ownership-feature').then(m => m.OwnershipList) },
        { path: ':listId/:contextMenuName', canActivate: [isResourceStaffGuard], loadComponent: () => import('@okr/relationship-ownership-feature').then(m => m.OwnershipList) },
      ],
    },
    {
      path: 'reservation',
      canActivate: [isAuthenticatedGuard],
      children: [
        // Schadensliste (damages and locks of the rowing boats) — before ':listId', which would swallow it
        { path: 'damages/:contextMenuName', canActivate: [isResourceStaffGuard], loadComponent: () => import('@okr/relationship-reservation-feature').then(m => m.DamageList) },
        // 2.109: all reservations are the resource admin's (menu row `reservation-all`); the filtered lists
        // (r_resource, p_person, t_type, o_org, my) stay open — an unknown listId shows nothing (ReservationStore).
        { path: 'all/:contextMenuName', canActivate: [isResourceStaffGuard], data: { listId: 'all' }, loadComponent: () => import('@okr/relationship-reservation-feature').then(m => m.ReservationList) },
        { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/relationship-reservation-feature').then(m => m.ReservationList) },
      ],
    },
    {
      path: 'personalrel',
      canActivate: [isAuthenticatedGuard],
      // 2.109: only the member admin's list exists (menu row memberAdmin); the list ignores listId.
      children: [{ path: ':listId/:contextMenuName', canActivate: [isMemberAdminGuard], loadComponent: () => import('@okr/relationship-personal-rel-feature').then(m => m.PersonalRelList) }],
    },
    {
      path: 'workrel',
      canActivate: [isAuthenticatedGuard],
      // 2.109: only the member admin's list exists (menu row memberAdmin); the list ignores listId.
      children: [{ path: ':listId/:contextMenuName', canActivate: [isMemberAdminGuard], loadComponent: () => import('@okr/relationship-workrel-feature').then(m => m.WorkrelList) }],
    },
    {
      path: 'transfer',
      canActivate: [isAuthenticatedGuard],
      // 2.109: the resource admin's list (menu row roleNeeded resourceAdmin); the list ignores listId.
      children: [{ path: ':listId/:contextMenuName', canActivate: [isResourceStaffGuard], loadComponent: () => import('@okr/relationship-transfer-feature').then(m => m.TransferList) }],
    },
    {
      path: 'responsibility',
      canActivate: [isAuthenticatedGuard],
      // 2.109: the content admin's list (menu row `responsibility-all`); every listId (all, k_, r_, unknown) is a
      // view of the same list and nothing links a member here.
      children: [{ path: ':listId/:contextMenuName', canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/relationship-responsibility-feature').then(m => m.ResponsibilityList) }],
    },
  ],
};

const vcard: BlockRoutes = {
  // No route — `VcardExportScopeModal` is invoked from an ActionSheet, never routed to.
  id: 'vcard',
  routes: (): Route[] => [],
};

const contactsDav: BlockRoutes = {
  // No route — the «Adressbuch auf Mac und iPhone» modal opens from the person list's context menu (spec 1.159).
  id: 'contactsDav',
  routes: (): Route[] => [],
};

const resource: BlockRoutes = {
  id: 'resource',
  routes: (): Route[] => [
    {
      path: 'resource',
      canActivate: [isAuthenticatedGuard],
      children: [
        // 2.109: the resource admin's list (menu row roleNeeded resourceAdmin); the list ignores listId.
        { path: ':listId/:contextMenuName', canActivate: [isResourceStaffGuard], loadComponent: () => import('@okr/resource-feature').then(m => m.ResourceList) },
      ],
    },
    {
      path: 'rboat',
      canActivate: [isAuthenticatedGuard],
      // «Schaden melden» in the boat ActionSheet is the Logbuch's report flow (trip-feature), loaded on demand
      providers: [{ provide: BOAT_DAMAGE_REPORTER, useValue: () => import('@okr/trip-feature').then(m => m.reportBoatDamage) }],
      // 2.109: the resource admin's list (menu row roleNeeded resourceAdmin); the list ignores listId.
      children: [{ path: ':listId/:contextMenuName', canActivate: [isResourceStaffGuard], loadComponent: () => import('@okr/resource-feature').then(m => m.RowingBoatList) }],
    },
    {
      path: 'rboat-allocation',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/resource-feature').then(m => m.BoatAllocation),
    },
    {
      path: 'locker',
      canActivate: [isAuthenticatedGuard],
      children: [{ path: ':listId/:contextMenuName', loadComponent: () => import('@okr/resource-feature').then(m => m.LockerList) }],
    },
    {
      path: 'key',
      canActivate: [isAuthenticatedGuard],
      children: [{ path: ':listId/:contextMenuName', loadComponent: () => import('@okr/resource-feature').then(m => m.KeyList) }],
    },
  ],
};

const mobility: BlockRoutes = {
  id: 'mobility',
  routes: (): Route[] => [{
    path: 'flighttracker',
    // 2.109: open to every registered user, like its menu row. The callable `getFlightInfo` applies the same rule, `canUseFlightTracker`.
    canActivate: [isAuthenticatedGuard, () => canUseFlightTracker(inject(AppStore).currentUser())],
    loadComponent: () => import('@okr/mobility-flighttracker-feature').then(m => m.FlightTrackerSearch),
  }],
};

/**
 * Four top-level paths, all copied verbatim from `app.routes.ts`. `memberfees` sits
 * between `expense` and `accounting` in the live file but belongs to `relationship` (already
 * catalogued above), and `invoice-aging` sits between `icon` and `memberfees`.
 *
 * `isTreasurerGuard` (on `accounting-ocr-rules`) is a plain `CanActivateFn`, NOT a factory —
 * it stays UNCALLED, like `isAuthenticatedGuard`/`isPrivilegedGuard`. Only `isAdminGuard`,
 * `isAuditorGuard` and `isContentAdminGuard` (added by ruling R-5) are `(): CanActivateFn`
 * factories that must be written called.
 */
const finance: BlockRoutes = {
  id: 'finance',
  routes: (): Route[] => [
    {
      // Moved into the accounting shell as `accounting/:books/aging` (spec 1.100). Kept one
      // release for old bookmarks; remove afterwards. No canActivate: Angular rejects it together
      // with redirectTo, and the target route is guarded already.
      path: 'invoice-aging',
      redirectTo: () => {
        const books = inject(AppStore).appConfig().defaultAccountingTenantId ?? '';
        return books ? `/accounting/${books}/aging` : '/';
      },
    },
    {
      // Payment approver's read-only view (spec 1.94 §3.5), reached from the daily task — any member;
      // `getBillsForApproval` is the authorisation boundary, the route only needs a login.
      path: 'bill-approval',
      canActivate: [isAuthenticatedGuard],
      children: [
        { path: 'bill/:billKey', loadComponent: () => import('@okr/finance-bill-feature').then(m => m.BillApprovalPage) },
        { path: ':accountingTenantId/:date', loadComponent: () => import('@okr/finance-bill-feature').then(m => m.BillApprovalPage) },
      ],
    },
    {
      // A member's OWN invoices. The whole `accounting/:accountingTenantId` subtree below is
      // `isPrivilegedGuard`, so the `invoice-my` menu item (roleNeeded: 'registered', url
      // `/accounting/scs/invoice/my/c-invoice`) dead-ended for every plain member. This is the
      // same screen, authenticated-only, with `listId` pinned to 'my' by route data rather than
      // a param — so a member cannot type their way to the `all` list. `AccountingShell` is
      // reused verbatim: it only maps `:accountingTenantId` into the root AccountingStore.
      // Reads are already permitted — `invoices` is `tenantRead` in firestore.rules — and
      // InvoiceList gates draft actions on `canWriteDrafts()` (treasurer).
      path: 'my-invoice/:accountingTenantId',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/finance-accounting-feature').then(m => m.AccountingShell),
      children: [{
        path: ':contextMenuName',
        data: { listId: 'my' },
        loadComponent: () => import('@okr/finance-invoice-feature').then(m => m.InvoiceList),
      }],
    },
    {
      // Jahresrechnungen: Bilanz and Erfolgsrechnung of the closed years, every member. No books param: always the app's
      // default books, and the `ledger` op behind it refuses any other.
      path: 'annual-accounts',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/finance-reporting-feature').then(m => m.AnnualAccountsPage),
    },
    {
      // `:accountingTenantId` is the LEGAL ENTITY whose books are shown (scs, gss, ...), not
      // the okr tenant. The catalogued `accounting-menu` reaches the DEFAULT books through the
      // `@TID@` url token; a second entity (gss) still needs a tenant-authored submenu. See
      // the `finance` block comment in `@okr/tenant-util`'s `feature-blocks.ts`.
      //
      // `isTreasurerGuard` since 2026-09-15 (was `isPrivilegedGuard`): `hasRole('privileged')`
      // is `privileged | admin` — a plain treasurer could see every accounting row (all live
      // `scsf_*` docs declare `treasurer`) and have the navigation silently cancelled. The
      // sibling `accounting-ocr-rules`/`accounting-bank-*` routes were treasurer-gated
      // already; the menu-role-resolution spec is what caught the shell.
      //
      // ONE shell for all four finance blocks (finance split, 2026-11-10): the children of `cost-accounting`
      // (`cost-center`/`budget`/`allocation`) and `asset` (`assets`/`depreciation-run`) stay here, so moving
      // between Übersicht and Kostenstellen keeps the same shell instance. Each carries
      // `data: { featureBlock: '<block>' }`; `composeGatedFeatureRoutes` prepends that block's feature gate to
      // the child, so a tenant without the block is redirected from it while the shell stays finance's.
      path: 'accounting/:accountingTenantId',
      canActivate: [isTreasurerGuard],
      loadComponent: () => import('@okr/finance-accounting-feature').then(m => m.AccountingShell),
      children: [
        { path: 'overview', loadComponent: () => import('@okr/finance-accounting-feature').then(m => m.AccountingOverviewPage) },
        {
          // Mitgliederbeiträge (spec 1.108): books-scoped; the `member-fee` block ships only the c-memberfees context wrapper.
          path: 'member-fees',
          children: [{ path: ':contextMenuName', loadComponent: () => import('@okr/relationship-membership-feature').then(m => m.MemberFees) }],
        },
        { path: 'aging', loadComponent: () => import('@okr/finance-invoice-feature').then(m => m.InvoiceAging) },
        {
          path: 'journal',
          children: [{ path: ':contextMenuName', loadComponent: () => import('@okr/finance-booking-feature').then(m => m.BookingList) }],
        },
        {
          path: 'invoice',
          children: [{ path: ':listId/:contextMenuName', loadComponent: () => import('@okr/finance-invoice-feature').then(m => m.InvoiceList) }],
        },
        {
          path: 'bill',
          children: [{ path: ':listId/:contextMenuName', loadComponent: () => import('@okr/finance-bill-feature').then(m => m.BillList) }],
        },
        {
          path: 'account',
          children: [{ path: ':contextMenuName', loadComponent: () => import('@okr/finance-account-feature').then(m => m.AccountList) }],
        },
        {
          data: { featureBlock: 'trainer-billing' },
          // Trainer-Abrechnung (spec 1.167 §7.1): agreements and trainer invoices of these books; treasurer via the shell's guard.
          path: 'trainers',
          children: [{ path: ':listId/:contextMenuName', loadComponent: () => import('@okr/finance-trainer-billing-feature').then(m => m.TrainerAgreementList) }],
        },
        {
          data: { featureBlock: 'cost-accounting' },
          // Kostenstellen (spec 1.65): tree list like the Kontoplan; treasurer via the shell's guard.
          path: 'cost-center',
          children: [{ path: ':contextMenuName', loadComponent: () => import('@okr/finance-cost-center-feature').then(m => m.CostCenterList) }],
        },
        {
          data: { featureBlock: 'cost-accounting' },
          // Budgets (spec 1.65 phase 2): versions per fiscal year, grid, Soll-Ist comparison; treasurer via the shell's guard.
          // `version/:versionKey` and `compare`
          // must stay ABOVE `:contextMenuName`, which would otherwise swallow `compare`.
          path: 'budget',
          children: [
            { path: 'version/:versionKey', loadComponent: () => import('@okr/finance-budget-feature').then(m => m.BudgetGridPage) },
            { path: 'compare', loadComponent: () => import('@okr/finance-budget-feature').then(m => m.BudgetComparePage) },
            { path: ':contextMenuName', loadComponent: () => import('@okr/finance-budget-feature').then(m => m.BudgetVersionList) },
          ],
        },
        {
          data: { featureBlock: 'cost-accounting' },
          // Umlagen (spec 1.65 D24): allocation rules per fiscal year; treasurer via the shell's guard.
          path: 'allocation',
          children: [{ path: ':contextMenuName', loadComponent: () => import('@okr/finance-budget-feature').then(m => m.CostAllocationList) }],
        },
        {
          // Account links and fiscal year start of this accounting tenant (`accounting-settings` row).
          path: 'settings',
          loadComponent: () => import('@okr/finance-accounting-feature').then(m => m.AccountingSettingsPage),
        },
        {
          path: 'periods',
          children: [
            // Older live `accounting-periods` docs still point at `/periods` without a context menu.
            { path: '', pathMatch: 'full', redirectTo: 'c-period' },
            { path: ':contextMenuName', loadComponent: () => import('@okr/finance-period-feature').then(m => m.PeriodList) },
          ],
        },
        {
          // No live `menuItems` doc navigates here (verified: no `/accounting/scs/vat-codes`
          // or `/accounting/gss/vat-codes` url, no `vat-codes`/`c-vat-codes` name) — the VAT
          // code list is reachable only by typed URL today.
          path: 'vat-codes',
          loadComponent: () => import('@okr/finance-vat-code-feature').then(m => m.VatCodeList),
        },
        {
          // Bilanz / Erfolgsrechnung carry the `c-report` context menu (CSV export, zero-account toggle).
          // Older live `accounting-balance` / `accounting-income-statement` docs point at the bare path.
          path: 'balance',
          children: [
            { path: '', pathMatch: 'full', redirectTo: 'c-report' },
            { path: ':contextMenuName', loadComponent: () => import('@okr/finance-reporting-feature').then(m => m.BalanceSheetPage) },
          ],
        },
        {
          path: 'income-statement',
          children: [
            { path: '', pathMatch: 'full', redirectTo: 'c-report' },
            { path: ':contextMenuName', loadComponent: () => import('@okr/finance-reporting-feature').then(m => m.IncomeStatementPage) },
          ],
        },
        {
          path: 'cash-flow',
          loadComponent: () => import('@okr/finance-reporting-feature').then(m => m.CashFlowPage),
        },
        {
          // Offene Posten (spec 1.86): open bills/invoices reconciled against Kreditoren/Debitoren.
          path: 'open-items',
          loadComponent: () => import('@okr/finance-reporting-feature').then(m => m.OpenItemsPage),
        },
        {
          data: { featureBlock: 'asset' },
          path: 'assets',
          loadComponent: () => import('@okr/finance-asset-feature').then(m => m.AssetList),
        },
        {
          data: { featureBlock: 'asset' },
          path: 'depreciation-run',
          loadComponent: () => import('@okr/finance-asset-feature').then(m => m.DepreciationRunPage),
        },
        {
          path: 'payments',
          loadComponent: () => import('@okr/finance-payment-feature').then(m => m.PaymentOrderList),
        },
        {
          path: 'payments/:orderKey',
          loadComponent: () => import('@okr/finance-payment-feature').then(m => m.PaymentOrderDetailPage),
        },
        {
          path: '',
          pathMatch: 'full',
          redirectTo: 'overview',
        },
      ],
    },
    {
      path: 'accounting-bank-import/:accountingTenantId/:contextMenuName',
      canActivate: [isTreasurerGuard],
      loadComponent: () => import('@okr/finance-bank-import-feature').then(m => m.BankImportList),
    },
    {
      path: 'accounting-bank-rules/:accountingTenantId/:contextMenuName',
      canActivate: [isTreasurerGuard],
      loadComponent: () => import('@okr/finance-bank-rule-feature').then(m => m.BankRuleList),
    },
    {
      path: 'accounting-bank-profiles/:accountingTenantId/:contextMenuName',
      canActivate: [isTreasurerGuard],
      loadComponent: () => import('@okr/finance-bank-profile-feature').then(m => m.BankProfileList),
    },
  ],
};

/**
 * The finance split (owner decision 2026-11-10, plan 2 Task 7b): Kostenrechnung, Spesen/OCR and Anlagen are
 * blocks of their own (`feature-blocks.ts` in `@okr/tenant-util`). Their top-level routes moved here and are
 * gated by their own id; their screens INSIDE the accounting shell stay children of `finance`'s single
 * `accounting/:accountingTenantId` fragment, marked `data.featureBlock` and gated per child (see there). A
 * block with no top-level route of its own (`asset`) keeps an empty entry, like `member-fee`. Urls are unchanged.
 */
const costAccounting: BlockRoutes = {
  id: 'cost-accounting',
  routes: (): Route[] => [
    {
      // «Meine Kostenstellen» (spec 1.65 §7.4, D21): any member; the callable decides what they may see.
      // The books are a route param — the app tenant keeps several sets of books (scs: scs + gss).
      path: 'my-cost-centers/:accountingTenantId',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/finance-budget-feature').then(m => m.MyCostCentersPage),
    },
  ],
};

const expense: BlockRoutes = {
  id: 'expense',
  routes: (): Route[] => [
    {
      path: 'expense',
      canActivate: [isAuthenticatedGuard],
      children: [
        // 2.109: the list of ALL expenses is the treasurer's (menu row `expenses-all`, roleNeeded treasurer);
        // the rules refuse its query below treasurer/admin anyway. Listed before the generic route, which keeps
        // `my` (and any other listId) open to every member.
        { path: 'all/:contextMenuName', canActivate: [isTreasurerGuard], data: { listId: 'all' }, loadComponent: () => import('@okr/finance-expense-feature').then(m => m.ExpenseList) },
        { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/finance-expense-feature').then(m => m.ExpenseList) },
        // The deep-link target of a workflow task (spec 2026-09-02 §3.4): a task for an expense
        // carries `relatedKey: 'expense.<okey>'`, which RELATED_ROUTES maps to `/expense/<okey>`.
        // Two segments above, one here — they cannot collide; listed after the list route anyway.
        { path: ':expenseKey', loadComponent: () => import('@okr/finance-expense-feature').then(m => m.ExpenseDetailPage) },
      ],
    },
    {
      path: 'accounting-ocr-rules/:accountingTenantId/:contextMenuName',
      canActivate: [isTreasurerGuard],
      loadComponent: () => import('@okr/finance-ocr-rule-feature').then(m => m.OcrRuleList),
    },
  ],
};

const asset: BlockRoutes = {
  // No top-level route: `accounting/:accountingTenantId/assets` and `.../depreciation-run` are children of
  // `finance`'s accounting shell, gated by `data.featureBlock: 'asset'`.
  id: 'asset',
  routes: (): Route[] => [],
};

const memberFee: BlockRoutes = {
  // No route of its own — `accounting/:accountingTenantId/member-fees/:contextMenuName` is a child of the
  // accounting shell (spec 1.108; `MemberFees`, `@okr/relationship-membership-feature`), because the screen
  // reads memberships. This entry exists only so `feature-catalogue.sync.spec.ts` finds a
  // route-side id matching the `member-fee` metadata block (see `feature-blocks.ts`).
  id: 'member-fee',
  routes: (): Route[] => [],
};

const trainerBilling: BlockRoutes = {
  // The treasurer's page `accounting/:accountingTenantId/trainers/:listId/:contextMenuName` is a child of `finance`'s
  // accounting shell, gated by `data.featureBlock: 'trainer-billing'`.
  id: 'trainer-billing',
  routes: (): Route[] => [
    {
      // «Meine Abrechnung» (spec 1.167 §7.2–§7.4): any member; the page lists only the caller's own agreements,
      // entries and invoices (the rules allow no more) and shows an empty state without an active agreement.
      path: 'trainer-billing/me',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/finance-trainer-billing-feature').then(m => m.TrainerBillingPage),
    },
  ],
};

const esign: BlockRoutes = {
  id: 'esign',
  routes: (): Route[] => [{
    path: 'esign',
    // ACCESS REDUCED by owner ruling R-6, 2026-08-05: the route now matches the `esign` menu
    // doc's `roleNeeded: contentAdmin`, and a `privileged`-only user LOSES access to the
    // e-signature screen — `privileged` and `contentAdmin` are disjoint apart from `admin`. The
    // owner chose this swap over a union guard deliberately; see the `page` fragment in the
    // `cms` block for the full rationale. The guard sits on the top-level fragment here (the
    // block has a single, empty-path child), so this one line is the whole gate.
    canActivate: [isContentAdminGuard()],
    children: [
      {
        path: '',
        loadComponent: () => import('@okr/content-esign-feature').then(m => m.EsignList),
      },
    ],
  }],
};

const pdfTemplate: BlockRoutes = {
  id: 'pdf-template',
  routes: (): Route[] => [{
    path: 'templates',
    // Corrected from app.routes.ts:411's uncalled `isAdminGuard` — the factory written
    // uncalled enforces NOTHING, so `/templates` (and its `:templateKey` editor) is currently
    // open to any authenticated user in the live app. Same correction class as `user`,
    // `security`, `i18n` and `subject`'s `address` fragment.
    //
    // SOFTENED by owner ruling, 2026-08-05: the live `templates` menu doc declares
    // `roleNeeded: contentAdmin` for both `/templates` and `/templates/:templateKey`, and the
    // menu documents are the better record of who was meant to have access — under a called
    // `isAdminGuard()` a contentAdmin sees the row and the navigation silently cancels.
    // Ruling R-5 (same day) replaced the first pass's `isPrivilegedGuard` with
    // `isContentAdminGuard()`: privileged resolves to `['privileged', 'admin']` and so never
    // admitted the very role the menu doc names. FACTORY — must be written CALLED.
    canActivate: [isContentAdminGuard()],
    children: [
      {
        path: '',
        loadComponent: () => import('@okr/content-pdf-template-feature').then(m => m.TemplateList),
      },
      {
        path: ':templateKey',
        loadComponent: () => import('@okr/content-pdf-template-feature').then(m => m.TemplateEditPage),
      },
    ],
  }],
};

/**
 * The single `document` top-level path, copied verbatim from `app.routes.ts` (including its
 * `data` payload). The parent's `isAuthenticatedGuard` is a plain `CanActivateFn`, correctly
 * written uncalled here exactly as the live file has it.
 *
 * The child's guard was the FIRST instance of the menu-vs-route mismatch to be written down —
 * `isPrivilegedGuard` where the live `document-all` menu doc says `roleNeeded: contentAdmin` —
 * and was reported rather than changed at the time, because weakening a guard inside a
 * cataloguing task was out of bounds. Ruling R-6 (2026-08-05) closed it by putting
 * `isContentAdminGuard()` on the child; ruling R-7 (2026-08-25) took it back off again — see
 * the child.
 */
const documentBlock: BlockRoutes = {
  id: 'document',
  routes: (): Route[] => [{
    path: 'document',
    canActivate: [isAuthenticatedGuard],
    children: [
      // Orphaned files (moved from AOC, spec 1.101 phase 2). BEFORE `:listId/:contextMenuName`, which
      // would otherwise swallow `orphans` as a listId. Admin-only: `listTenantStorageFiles` requires
      // `roles.admin` server-side.
      // «Offline gespeichert» (spec 1.237 §3): opened from the document list's toolbar, no menuItems row. Same guard as
      // the sibling routes (the parent's isAuthenticatedGuard); before `:listId` for the same reason as `orphans`.
      { path: 'offline', loadComponent: loadOfflineFolders },
      { path: 'orphans', canActivate: [isAdminGuard()], loadComponent: loadDocumentOrphans },
      // NO ROLE GUARD, by owner ruling R-7 (2026-08-25), which reverses R-6's
      // `isContentAdminGuard()` here.
      //
      // R-6 matched this route to ONE menu doc — `document-all`, `roleNeeded: contentAdmin`.
      // But `:listId` is not a single screen: it is `all` OR `f:<folderKey>`, and several
      // menu docs point at it with DIFFERENT roles. `stuerbord` (scs, `roleNeeded: registered`,
      // url `document/f:scs_stuerbord/c-documents`) and `document-all` as forked for `elab`
      // (`roleNeeded: registered`) both rendered their row and then had the navigation
      // silently cancelled — the exact dead-end class the rulings exist to close. One guard
      // cannot express a per-`listId` role, so the role question goes back where the design
      // puts it: each menu doc's own `roleNeeded` decides who sees the row.
      //
      // This is not a data-access widening. `firestore.rules` gives `docs` and `folders`
      // `allow read: if tenantRead()` — any authenticated member of the tenant may already
      // read them — so the boundary that matters is unchanged, and the parent's
      // `isAuthenticatedGuard` still keeps the screen off-limits to visitors. What it does
      // change: a plain member who TYPES `/document/all/c-documents` now reaches the full
      // list, which is why this needed a ruling rather than a bug fix.
      { path: ':listId/:contextMenuName',
        loadComponent: loadDocumentList,
        data: { color: 'secondary', view: 'list', showMenu: true },
      },
    ],
  },
  // The FOLDER list, on this block because `folders` is one of its two collections since the
  // 2026-08-04 merge — there is no `folder` block to hang it on, and re-adding one would break
  // `feature-catalogue.sync.spec.ts` (an id may not exist on one side of the catalogue only).
  //
  // `FolderList` and `FolderEditModal` have existed and been exported since before that merge
  // but had NO route and no importer, i.e. the folder edit form — and with it the only UI for
  // `membersMayUpload`, the flag the `docs` create rule gates member uploads on — was
  // unreachable. That is what this fragment fixes.
  //
  // Guard: `isContentAdminGuard()`, matching `folder-all`'s own `roleNeeded` exactly, so this
  // adds NO entry to `KNOWN_WEAKER_THAN_MENU`. It deliberately does NOT copy the sibling
  // `document` route's guard-free shape: R-7 lifted that guard because `:listId` is `all` OR
  // `f:<folderKey>` and several menu docs point at it with different roles, which one guard
  // cannot express. This route has no such parameter and exactly one menu doc, so the role
  // fits on the guard and the screen is what it looks like — a folder ADMIN screen, whose
  // every action (add, edit, delete) `firestore.rules` already restricts to
  // contentAdmin/privileged or the folder's owner.
  {
    path: 'folder',
    canActivate: [isContentAdminGuard()],
    children: [
      { path: ':contextMenuName',
        loadComponent: () => import('@okr/content-folder-feature').then(m => m.FolderList),
        data: { color: 'secondary', showMenu: true },
      },
    ],
  }],
};

/*
 * `folder` HAD AN ENTRY HERE (an empty one) UNTIL 2026-08-04, when the repo owner ruled the
 * block merged into `document`. It is gone rather than emptied: `feature-catalogue.sync.spec.ts`
 * fails if an id exists on one side of the catalogue only, so a leftover entry here would go
 * red the moment the block disappeared from `FEATURE_BLOCKS`. The domain itself still exists —
 * `libs/content/folder/**` is untouched, and `libs/content/folder/feature` is why `folder` now appears in
 * `NON_BLOCK_DOMAINS`. Nothing was lost by dropping the fragment: `app.routes.ts` contains no
 * `folder` path (grepped for both the path and every `@okr/content-folder-*` import), and `FolderList`,
 * the domain's only list screen, is exported from `@okr/content-folder-feature` but imported by no
 * component anywhere in `libs/` or `apps/`. Folders are navigated through `DocumentList`'s
 * breadcrumb, which belongs to the `document` block above.
 */

/**
 * No route for the chat screen itself (only Chat-Wartung, `/chat/maintenance`, spec 1.101
 * phase 4) — deliberate, and verified rather than assumed: `app.routes.ts` has no
 * `chat` path and imports no `@okr/chat-*` lib anywhere. The chat SCREEN is a CMS page — the
 * live `chat` menu doc navigates to `/private/chat/contextMenuChat`, which resolves against
 * the `cms` block's `private/:id/:contextMenuName` fragment above and renders
 * `PageDispatcher` → `ChatPage` (`@case ('chat')`, `page.dispatcher.ts:53`) → `MatrixChat`.
 * The entry would be required even empty: `feature-catalogue.sync.spec.ts` fails if an id exists
 * on one side only.
 *
 * CONSEQUENCE WORTH KNOWING before Task 19 drives the real route table from this catalogue:
 * because the chat screen rides on a `core: true` block's route, disabling `chat` will remove
 * its menu rows but NOT make `/private/chat/...` unreachable — a typed URL (or an existing
 * deep link) still renders the chat page, and `MatrixInitializationService` is started
 * unconditionally from `app.config.ts`'s bootstrap listener regardless of block selection.
 * Reported, not "fixed": gating either of those is an app change, not a cataloguing change.
 */
const chat: BlockRoutes = {
  id: 'chat',
  // Chat-Wartung (moved from AOC `/aoc/chat`, spec 1.101 phase 4) — the one screen this block
  // routes itself: the admin room browser, reached from `contextMenuChat` › Wartung. Lazy on
  // purpose: `@okr/chat-feature` carries matrix-js-sdk, which must never reach an eager chunk.
  routes: (): Route[] => [{
    path: 'chat',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: 'maintenance', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/chat-feature').then(m => m.ChatMaintenance) },
    ],
  }],
};

/**
 * Video calls (spec 1.187). `/call/<callId>` is the link of one ad-hoc call — the ring push's url and the big chat
 * room's «beitreten» notice. Deliberately NOT under /private/ (`private/:id/:contextMenuName` would capture it).
 * Authenticated only: the call document's read rule and `rejoinVideoCall` are the real checks. Loaded through
 * `loadVideoCallLinkPage` so the page gets its own chunk (the `@okr/video-feature` barrel is eager).
 */
const video: BlockRoutes = {
  id: 'video',
  routes: (): Route[] => [{
    path: 'call/:callId',
    canActivate: [isAuthenticatedGuard],
    loadComponent: loadVideoCallLinkPage,
  }],
};

/**
 * No route fragment. `app.routes.ts` has no `feed`/`social` path and imports no
 * `@okr/social-feed-*` lib; the domain's own `social-feed.routes.ts` (`/feed` →
 * `SocialFeedList`) is exported from `@okr/social-feed-feature` but registered by no
 * application, and nothing anywhere outside `libs/social-feed` imports the domain at all.
 * Deliberately NOT lifted into this table: copying that unused fragment here would invent a
 * route the app does not have, and would make a `localhost`-backed stub reachable. See the
 * block comment in `@okr/tenant-util`'s `feature-blocks.ts`.
 */
const socialFeed: BlockRoutes = {
  id: 'social-feed',
  routes: (): Route[] => [],
};

/**
 * The single `forms` top-level path, copied verbatim from `app.routes.ts:291-297` apart from
 * the one permitted guard correction.
 *
 * GUARD CORRECTED: app.routes.ts:293 writes `canActivate: [isAdminGuard]` — the factory
 * UNCALLED, which enforces nothing, so `/forms/:listId/:contextMenuName` (the whole form
 * builder, including every form definition's field config and encryption setup) is open to
 * any authenticated user in the live app today. The correction (a real guard where there was
 * none) stands; only its STRENGTH changed.
 *
 * SOFTENED by owner ruling, 2026-08-05, to match the live `forms-all` menu doc's
 * `roleNeeded: contentAdmin` — the menu documents are the better record of who was meant to
 * have access, and under a called `isAdminGuard()` a contentAdmin sees the row and the
 * navigation silently cancels. Ruling R-5 (same day) replaced the first pass's
 * `isPrivilegedGuard` with `isContentAdminGuard()`: privileged resolves to
 * `['privileged', 'admin']` and so never admitted the very role the menu doc names.
 * FACTORY — must be written CALLED.
 */
const forms: BlockRoutes = {
  id: 'forms',
  routes: (): Route[] => [{
    path: 'forms',
    canActivate: [isContentAdminGuard()],
    children: [
      { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/forms-feature').then(m => m.FormDefinitionList) },
    ],
  }],
};

/**
 * The single `activity` top-level path, copied from `app.routes.ts:286-290` apart from the
 * one permitted guard correction. No `:contextMenuName` segment — `ActivityList` renders no
 * context menu at all (verified: no `contextMenuName`/`menuName` binding anywhere under
 * `libs/activity`), so no wrapper doc is owed.
 *
 * GUARD CORRECTED: `app.routes.ts:288` writes `canActivate: [isAdminGuard]` — the factory
 * UNCALLED, which enforces nothing, so `/activity` (the whole tenant's audit trail: who
 * changed which person, membership, invoice or document, and when) is readable by any
 * authenticated user in the live app today. Written called here. Same correction class as
 * `user`, `security`, `i18n`, `subject`'s `address` fragment, `pdf-template` and `forms`.
 */
const activity: BlockRoutes = {
  id: 'activity',
  routes: (): Route[] => [{
    path: 'activity',
    canActivate: [isAdminGuard()],
    loadComponent: loadActivityList,
  }],
};

/**
 * The single `task` top-level path, copied VERBATIM from `app.routes.ts:260-264` — no guard
 * correction was needed or made. Note the deliberate asymmetry with most list routes: only
 * `isAuthenticatedGuard` on the parent and NO privileged guard on the child, because every
 * member must reach their own todo list (`task-my` → `/task/my/c-tasks`, `roleNeeded:
 * registered`). `TaskList` gates create/edit itself. Same shape and same reason as
 * `calevent`'s list route.
 */
const task: BlockRoutes = {
  id: 'task',
  routes: (): Route[] => [{
    path: 'task',
    canActivate: [isAuthenticatedGuard],
    children: [
      // 2.109: every task of the tenant is the staff's overview (menu row `task-all`, privileged; also the tenant
      // settings' «task_archive» link). `my` and the group / project lists (listId = their key) stay open.
      // isEventAdminGuard (privileged or eventAdmin) is exactly `taskStaff()` in the `tasks` read rule — the people
      // the rules let read every task; isPrivilegedGuard would lock out the event admins.
      { path: 'all/:contextMenuName', canActivate: [isEventAdminGuard], loadComponent: () => import('@okr/project-task-feature').then(m => m.TaskList), data: { color: 'secondary', listId: 'all' } },
      { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/project-task-feature').then(m => m.TaskList), data: { color: 'secondary' } },
    ],
  }, {
    // spec 3.14 — projects group tasks; staff only (R2: the `projects` rule writes for privileged).
    // Navigation hiding is not privacy: the collection itself is tenant-readable.
    path: 'projects',
    canActivate: [isPrivilegedGuard],
    children: [
      { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/project-project-feature').then(m => m.ProjectList) },
      { path: ':projectKey', loadComponent: () => import('@okr/project-project-feature').then(m => m.ProjectPage) },
    ],
  }],
};

/**
 * TWO top-level paths, both copied verbatim from `app.routes.ts:265-281`: `whiteboard`
 * (`libs/instruments/whiteboard`) and `instruments` (`libs/instruments`). One block for both,
 * per the container-level granularity ruling — the same "several top-level paths, one block"
 * shape as `resource` and `finance`.
 *
 * NO GUARD CORRECTION: every guard here is a plain `CanActivateFn` (`isAuthenticatedGuard`,
 * `isPrivilegedGuard`), correctly uncalled in the source. Neither path uses `isAdminGuard`.
 *
 * BOTH `:contextMenuName` SEGMENTS ARE DEAD TODAY — reported, not invented around. The two
 * list routes take a `:contextMenuName` parameter and `WhiteboardList` renders `<okr-menu
 * [menuName]="contextMenuName()">` from it (`whiteboard-list.ts:46`), but NO live `menuItems`
 * doc named `c-instruments`/`c-whiteboards` (or anything else instrument- or whiteboard-
 * related) exists — verified with two query shapes per the `c-yearlyevents` lesson: a
 * name-equality `IN` query over the plausible names returned zero hits, and an ordered range
 * scan of every doc whose `name` sorts in [`c-i`, `c-z`) returned 26 docs, none of them
 * instruments'. There is also no `navigate` doc pointing at either path, so nothing reaches
 * these screens through a menu at all today. Inventing the wrappers would violate the
 * mirror-verbatim rule; the block therefore ships `menu: []` and the gap is stated on the
 * block in `feature-blocks.ts`.
 *
 * `calculator` (`libs/instruments/calculator`, spec 1.81) is the third path; no menu doc yet.
 * `lupe` (`libs/instruments/lupe`, idea 2.125) is the fourth — same shape as `calculator`.
 * `translator` (`libs/instruments/translator`, idea 2.126) is the fifth — same shape again.
 * `qr-code` (`libs/instruments/qr-code`, spec 2.29 slice 1) is the sixth — same shape again.
 *
 * The `whiteboard` path moved to its own `whiteboard` block on 2026-12-21.
 * The instrument LIST route moved out on 2026-12-21: each of `swot`, `pestel`, `bmc`,
 * `eisenhower` owns its own `instruments/<type>/:contextMenuName` (see `instrumentListRoute`).
 */
const instruments: BlockRoutes = {
  id: 'instruments',
  routes: (): Route[] => [
    {
      path: 'instruments',
      canActivate: [isAuthenticatedGuard],
      children: [
        { path: 'board/:instrumentKey', canActivate: [isPrivilegedGuard], loadComponent: () => import('@okr/instruments-feature').then(m => m.InstrumentPage), data: { color: 'secondary' } },
      ],
    },
    {
      path: 'calculator',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/instruments-calculator-feature').then(m => m.CalculatorPage),
      data: { color: 'secondary' },
    },
    {
      path: 'lupe',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/instruments-lupe-feature').then(m => m.LupePage),
    },
    {
      path: 'qr-code',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/instruments-qr-code-feature').then(m => m.QrCodePage),
      data: { color: 'secondary' },
    },
    {
      path: 'translator',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/instruments-translator-feature').then(m => m.TranslatorPage),
    },
    {
      path: 'translator/live',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/instruments-translator-feature').then(m => m.TranslatorLivePage),
    },
  ],
};

/**
 * The four grid instruments, one block each since 2026-12-21 (see the `swot` block comment in
 * `feature-blocks.ts`). Each owns its own list path, so a type that is switched off is
 * unreachable by url too. The list reads its type from `data.listId` (component input
 * binding), exactly what the old shared `instruments/:listId/:contextMenuName` child fed it.
 * The board `instruments/board/:instrumentKey` stays with the `instruments` umbrella.
 */
function instrumentListRoute(id: 'swot' | 'pestel' | 'bmc' | 'eisenhower'): BlockRoutes {
  return {
    id,
    routes: (): Route[] => [{
      path: `instruments/${id}/:contextMenuName`,
      canActivate: [isAuthenticatedGuard, isPrivilegedGuard],
      loadComponent: () => import('@okr/instruments-feature').then(m => m.InstrumentList),
      data: { color: 'secondary', listId: id },
    }],
  };
}
/**
 * 2.24.1 Whiteboard — its own block since 2026-12-21. The `/whiteboard` fragment moved here
 * unchanged from the `instruments` umbrella.
 */
const whiteboard: BlockRoutes = {
  id: 'whiteboard',
  routes: (): Route[] => [{
    path: 'whiteboard',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: ':listId/:contextMenuName', canActivate: [isPrivilegedGuard], loadComponent: () => import('@okr/instruments-whiteboard-feature').then(m => m.WhiteboardList), data: { color: 'secondary' } },
      { path: ':whiteboardKey', loadComponent: () => import('@okr/instruments-whiteboard-feature').then(m => m.WhiteboardEditorPage) },
    ],
  }],
};

/** 1.251 Congrats — the archive for every signed-in user, preparing cards for content admins. */
const congrats: BlockRoutes = {
  id: 'congrats',
  routes: () => [{
    path: 'congrats',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: 'my/:contextMenuName', loadComponent: () => import('@okr/social-congrats-feature').then(m => m.CongratsList), data: { listId: 'my', color: 'secondary' } },
      { path: 'authored/:contextMenuName', canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/social-congrats-feature').then(m => m.CongratsList), data: { listId: 'authored', color: 'secondary' } },
      { path: 'templates', canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/social-congrats-feature').then(m => m.CongratsTemplateList), data: { color: 'secondary' } },
    ],
  }],
};

/** Abwesenheiten — who is away, for every signed-in user; entering one for others is gated in the list and by the rules. */
const absence: BlockRoutes = {
  id: 'absence',
  routes: (): Route[] => [{
    path: 'absence',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: ':listId/:contextMenuName', loadComponent: loadAbsenceList, data: { color: 'secondary' } },
    ],
  }],
};

/** 1.250 Mindmap — the list for privileged users, a map for every signed-in user the rules let read it. */
const mindmap: BlockRoutes = {
  id: 'mindmap',
  routes: (): Route[] => [{
    path: 'mindmap',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: ':listId/:contextMenuName', canActivate: [isPrivilegedGuard], loadComponent: () => import('@okr/instruments-mindmap-feature').then(m => m.MindmapList), data: { color: 'secondary' } },
      { path: ':mindmapKey', loadComponent: () => import('@okr/instruments-mindmap-feature').then(m => m.MindmapPage) },
    ],
  }],
};
/**
 * 1.239 Vektorzeichnung — block `vectordraw`. The list is for content managers (ruling R2: `isContentAdminGuard`,
 * the menu row's `roleNeeded: 'contentAdmin'`); the editor checks the drawing's own `roleNeeded` / `editRoleNeeded`
 * itself, so a section or whiteboard can link a member to it. Both render in the app's `ion-router-outlet`:
 * `DrawingEditorPage` saves on `ionViewWillLeave`, which only an Ionic outlet fires.
 */
const vectordraw: BlockRoutes = {
  id: 'vectordraw',
  routes: (): Route[] => [{
    path: 'drawing',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: ':listId/:contextMenuName', canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/instruments-vectordraw-feature').then(m => m.DrawingList), data: { color: 'secondary' } },
      { path: ':drawingKey', loadComponent: () => import('@okr/instruments-vectordraw-feature').then(m => m.DrawingEditorPage) },
    ],
  }],
};
/**
 * 2.175 Präsentation — zoomable canvas with a path. Editor and presenter view (speaker notes) need
 * `isContentAdminGuard()`; print and player are open to any authenticated member. Order matters: the fixed
 * `edit/`, `presenter/`, `print/` prefixes come before the two-segment list route.
 */
const presentation: BlockRoutes = {
  id: 'presentation',
  routes: (): Route[] => [{
    path: 'presentation',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: 'edit/:presentationKey', canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/instruments-presentation-feature').then(m => m.PresentationEditorPage) },
      { path: 'presenter/:presentationKey', canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/instruments-presentation-feature').then(m => m.PresentationPresenterPage) },
      { path: 'print/:presentationKey', loadComponent: () => import('@okr/instruments-presentation-feature').then(m => m.PresentationPrintPage) },
      { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/instruments-presentation-feature').then(m => m.PresentationList), data: { color: 'secondary' } },
      { path: ':presentationKey', loadComponent: () => import('@okr/instruments-presentation-feature').then(m => m.PresentationPlayerPage) },
    ],
  }],
};
const swot = instrumentListRoute('swot');
const pestel = instrumentListRoute('pestel');
const bmc = instrumentListRoute('bmc');
const eisenhower = instrumentListRoute('eisenhower');
/**
 * «Uhr» (spec 3.65): `/clock` opens the segment last used on this device, `/clock/:segment` a given one
 * (`world` · `alarm` · `stopwatch` · `timer`). No data of its own, so only the login guard.
 */
const clock: BlockRoutes = {
  id: 'clock',
  routes: (): Route[] => [
    {
      path: 'clock',
      canActivate: [isAuthenticatedGuard],
      children: [
        { path: '', loadComponent: () => import('@okr/instruments-clock-feature').then(m => m.ClockPage) },
        { path: ':segment', loadComponent: () => import('@okr/instruments-clock-feature').then(m => m.ClockPage) },
      ],
    },
  ],
};

/**
 * The `games` domain, one route entry per block since the 2026-09-27 per-game split — see the
 * `games` block comment in `feature-blocks.ts` for why the domain is split and what adding a
 * game costs.
 *
 * The umbrella ships NO route of its own; it is the group switch its games depend on. An empty
 * `routes: () => []` is a normal, supported shape here (`social-feed` is the other one) — the
 * sync spec only requires that every metadata block have a matching entry BY ID, not that the
 * entry carry paths.
 */
const games: BlockRoutes = {
  id: 'games',
  routes: (): Route[] => [],
};

/**
 * `/quiz` — unchanged from `app.routes.ts:52-56`, only re-homed from the old whole-domain
 * `games` fragment onto its own block. Still `defaultAvailability: 'disabled'`, so
 * `composeGatedFeatureRoutes` keeps gating it off for every tenant; the 2026-08-04 ruling is
 * about this screen and it stands. The fragment stays regardless — disabling is not deleting.
 */
const quiz: BlockRoutes = {
  id: 'quiz',
  routes: (): Route[] => [{
    path: 'quiz',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-quiz-feature').then(m => m.QuizPage),
  }],
};

/**
 * `/zip` — the path puzzle in `libs/games/zip`. In-memory only, no service, no Firestore, no
 * `:contextMenuName` segment and no `okr-menu` binding, so it owes no context-menu wrapper. Its
 * block is `ga`, so unlike `/quiz` this one actually reaches a tenant that ticks it.
 */
const zip: BlockRoutes = {
  id: 'zip',
  routes: (): Route[] => [{
    path: 'zip',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-zip-feature').then(m => m.ZipPage),
  }],
};

/**
 * `/crossword` — Kreuzworträtsel (spec 2026-09-29). The play route follows the list convention
 * (`:listId/:contextMenuName`, listId always `all`). Listing the play route first is just
 * convention here, not a requirement: `:topicKey` is one segment and `:listId/:contextMenuName`
 * is two, so Angular already discriminates between them by segment count and they cannot
 * collide in either order.
 */
const crossword: BlockRoutes = {
  id: 'crossword',
  routes: (): Route[] => [{
    path: 'crossword',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: ':topicKey', loadComponent: () => import('@okr/games-crossword-feature').then(m => m.CrosswordPage) },
      { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/games-crossword-feature').then(m => m.CrosswordTopicList) },
    ],
  }],
};

/**
 * `/muehle` — Mühle in `libs/games/muehle`. In memory only (settings in `localStorage`), no
 * `:contextMenuName` segment, so no context-menu wrapper — the same shape as `/zip`.
 */
const muehle: BlockRoutes = {
  id: 'muehle',
  routes: (): Route[] => [{
    path: 'muehle',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-muehle-feature').then(m => m.MuehlePage),
  }],
};

/**
 * `/battleship` — Schiffli versenken in `libs/games/battleship`. In memory only, no
 * `:contextMenuName` segment — the same shape as `/zip`.
 */
const battleship: BlockRoutes = {
  id: 'battleship',
  routes: (): Route[] => [{
    path: 'battleship',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-battleship-feature').then(m => m.BattleshipPage),
  }],
};

/**
 * `/bimaru` — Bimaru (Battleship solitaire) in `libs/games/bimaru`. In memory only, no
 * `:contextMenuName` segment — the same shape as `/zip`.
 */
const bimaru: BlockRoutes = {
  id: 'bimaru',
  routes: (): Route[] => [{
    path: 'bimaru',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-bimaru-feature').then(m => m.BimaruPage),
  }],
};

/**
 * `/sudoku` — Sudoku in `libs/games/sudoku`. `localStorage` only, no `:contextMenuName`
 * segment — the same shape as `/zip`.
 */
const sudoku: BlockRoutes = {
  id: 'sudoku',
  routes: (): Route[] => [{
    path: 'sudoku',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-sudoku-feature').then(m => m.SudokuPage),
  }],
};

/**
 * `/murdoku` — Murdoku in `libs/games/murdoku`. `localStorage` only, no `:contextMenuName`
 * segment — the same shape as `/sudoku`.
 */
const murdoku: BlockRoutes = {
  id: 'murdoku',
  routes: (): Route[] => [{
    path: 'murdoku',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-murdoku-feature').then(m => m.MurdokuPage),
  }],
};

/**
 * `/memory` — Pairs («Paare finden») in `libs/games/memory`. `localStorage` only, no
 * `:contextMenuName` segment — the same shape as `/zip`.
 */
const memory: BlockRoutes = {
  id: 'memory',
  routes: (): Route[] => [{
    path: 'memory',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-memory-feature').then(m => m.MemoryPage),
  }],
};

/**
 * `/backgammon` — Backgammon in `libs/games/backgammon`. In memory only (settings in
 * `localStorage`), no `:contextMenuName` segment — the same shape as `/muehle`.
 */
const backgammon: BlockRoutes = {
  id: 'backgammon',
  routes: (): Route[] => [{
    path: 'backgammon',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-backgammon-feature').then(m => m.BackgammonPage),
  }],
};

/**
 * `/schieber` — Schieber (Jass) against the computer in `libs/games/schieber`. `localStorage`
 * only, no `:contextMenuName` segment — the same shape as `/backgammon`.
 */
const schieber: BlockRoutes = {
  id: 'schieber',
  routes: (): Route[] => [{
    path: 'schieber',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-schieber-feature').then(m => m.SchieberPage),
  }],
};

/**
 * `/kringdog` — KringDog (Dog/Tock marble game) in `libs/games/kringdog`. `localStorage` only,
 * no `:contextMenuName` segment — the same shape as `/schieber`.
 */
const kringdog: BlockRoutes = {
  id: 'kringdog',
  routes: (): Route[] => [{
    path: 'kringdog',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-kringdog-feature').then(m => m.KringDogPage),
  }],
};

/**
 * `/klondike` — Patience (Klondike) in `libs/games/klondike`. `localStorage` only, no
 * `:contextMenuName` segment — the same shape as `/zip`.
 */
const klondike: BlockRoutes = {
  id: 'klondike',
  routes: (): Route[] => [{
    path: 'klondike',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-klondike-feature').then(m => m.KlondikePage),
  }],
};

/**
 * `/mahjong` — Mahjong solitaire in `libs/games/mahjong`. `localStorage` only, no
 * `:contextMenuName` segment — the same shape as `/zip`.
 */
const mahjong: BlockRoutes = {
  id: 'mahjong',
  routes: (): Route[] => [{
    path: 'mahjong',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-mahjong-feature').then(m => m.MahjongPage),
  }],
};

/**
 * `/jasstafel` — Jasstafel in `libs/games/jasstafel`. `localStorage` only, no
 * `:contextMenuName` segment — the same shape as `/zip`.
 */
const jasstafel: BlockRoutes = {
  id: 'jasstafel',
  routes: (): Route[] => [{
    path: 'jasstafel',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-jasstafel-feature').then(m => m.JasstafelPage),
  }],
};

/**
 * `/tetris` — Blöckli (falling blocks) in `libs/games/tetris`. `localStorage` only (best score and
 * a paused game), no `:contextMenuName` segment — the same shape as `/zip`.
 */
const tetris: BlockRoutes = {
  id: 'tetris',
  routes: (): Route[] => [{
    path: 'tetris',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-tetris-feature').then(m => m.TetrisPage),
  }],
};

/**
 * `/mampf` — Mampf (maze chase) in `libs/games/mampf`. `localStorage` only (high score and two
 * toggles), no `:contextMenuName` segment — the same shape as `/zip`.
 */
const mampf: BlockRoutes = {
  id: 'mampf',
  routes: (): Route[] => [{
    path: 'mampf',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-mampf-feature').then(m => m.MampfPage),
  }],
};

/**
 * `/wordle` — Wordle in `libs/games/wordle`. `localStorage` only (settings, rounds, statistics),
 * no `:contextMenuName` segment — the same shape as `/zip`.
 */
const wordle: BlockRoutes = {
  id: 'wordle',
  routes: (): Route[] => [{
    path: 'wordle',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-wordle-feature').then(m => m.WordlePage),
  }],
};

/**
 * `/chess` — Schach in `libs/games/chess`. `localStorage` only (settings, running game), no
 * `:contextMenuName` segment — the same shape as `/zip`.
 */
const chess: BlockRoutes = {
  id: 'chess',
  routes: (): Route[] => [{
    path: 'chess',
    canActivate: [isAuthenticatedGuard],
    loadComponent: () => import('@okr/games-chess-feature').then(m => m.ChessPage),
  }],
};

/**
 * `/hearing-quiz` — Hörtraining (spec 1.64). The tree page follows the list convention
 * (`:listId/:contextMenuName`, listId always `all`); the two exercise routes come FIRST because
 * they have the same segment count and would otherwise be swallowed by the list route.
 */
const hearingQuiz: BlockRoutes = {
  id: 'hearing-quiz',
  routes: (): Route[] => [{
    path: 'hearing-quiz',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: 'q/:nodeKey', loadComponent: () => import('@okr/games-hearing-quiz-feature').then(m => m.HearingQuizExercisePage) },
      { path: 'session/:folderKey', loadComponent: () => import('@okr/games-hearing-quiz-feature').then(m => m.HearingQuizExercisePage) },
      { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/games-hearing-quiz-feature').then(m => m.HearingQuizTreePage) },
    ],
  }],
};

/**
 * The CRM (spec 1.192 / 1.209 §4.10): the lead list and its detail page. Split off `business` so a tenant can
 * run its own leads; `business` depends on `crm`, so the platform keeps the routes. No `:contextMenuName`: the
 * list-level actions are toolbar buttons. The detail view is a page: a lead is worked over weeks and linked
 * to by URL.
 */
const crm: BlockRoutes = {
  id: 'crm',
  routes: (): Route[] => [
    {
      path: 'prospect',
      canActivate: [isAdminGuard()],
      children: [
        { path: '', pathMatch: 'full', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/business-prospect-feature').then(m => m.ProspectList) },
        { path: ':prospectKey', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/business-prospect-feature').then(m => m.ProspectPage) },
      ],
    },
  ],
};

/**
 * `mailing` (Versandinformationen, spec 1.145): the status of the sends the comm center of `subject` starts.
 * A block of its own since 2026-12-12. `isMemberAdminGuard` = privileged ∨ memberAdmin, the read rule of
 * `mailings`. `view/:mailingKey` has two segments, so it cannot collide with `:listId`.
 */
const mailing: BlockRoutes = {
  id: 'mailing',
  routes: () => [
    {
      path: 'mailings',
      canActivate: [isAuthenticatedGuard, isMemberAdminGuard],
      children: [
        { path: 'view/:mailingKey', loadComponent: () => import('@okr/content-pdf-template-feature').then(m => m.MailingPage) },
        // spec 1.150 §9: the letters' status board; one segment, so it must precede `:listId`
        { path: 'letters', loadComponent: () => import('@okr/content-pdf-template-feature').then(m => m.SendingList) },
        { path: ':listId', loadComponent: () => import('@okr/content-pdf-template-feature').then(m => m.MailingList) },
        { path: '', redirectTo: 'all', pathMatch: 'full' },
      ],
    },
  ],
};

/**
 * `newsletter` (spec 1.213 §5.3): the «Newsletter» menu page (tabs Verfügbar / Abonniert / Verwalten) and the
 * detail view of one newsletter (subscribers, past issues, edit). Authenticated only: what a reader may see and
 * manage is decided per newsletter (scope, managers) by the page, the rules and the callables.
 */
const newsletter: BlockRoutes = {
  id: 'newsletter',
  routes: (): Route[] => [{
    path: 'newsletter',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: '', pathMatch: 'full', loadComponent: () => import('@okr/relationship-newsletter-feature').then(m => m.NewsletterMenuPage) },
      { path: ':newsletterKey', loadComponent: () => import('@okr/relationship-newsletter-feature').then(m => m.NewsletterDetail) },
    ],
  }],
};

/**
 * The partner channel (spec 1.25 / C3 §5). `isAdminGuard` because the registry carries each
 * partner's contractual status and the `serviceUid` their installation reports with — an
 * operator-grade screen, not a member-facing one. Every app, `kring-app` included, gets these
 * routes from the catalogue (`composeGatedFeatureRoutes`); none declares them by hand.
 */
const business: BlockRoutes = {
  id: 'business',
  routes: (): Route[] => [
    {
      path: 'partner',
      canActivate: [isAdminGuard()],
      children: [
        { path: ':listId/:contextMenuName', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/business-partner-feature').then(m => m.PartnerList) },
      ],
    },
    // No `:contextMenuName`: the ledger has exactly one action (run the commission), and it is a
    // toolbar button. A context menu would mean a menu doc in Firestore per tenant for one entry.
    {
      path: 'metering',
      canActivate: [isAdminGuard()],
      loadComponent: () => import('@okr/business-metering-feature').then(m => m.MeteringList),
    },
    // The 3LS escalation queue (spec 1.29 / C4). Still the same block: it is the same back office,
    // and a partner reaches the queue through callables rather than through any route here.
    // `:listId` partitions by status ('all' is the whole queue); the detail view is a page because
    // an escalation is worked over days and linked to by URL.
    {
      path: 'ticket',
      canActivate: [isAdminGuard()],
      children: [
        { path: ':listId', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/business-ticket-feature').then(m => m.TicketList) },
        { path: 'detail/:ticketKey', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/business-ticket-feature').then(m => m.TicketPage) },
      ],
    },
  ],
};

/**
 * Every feature block's Angular route fragment. Adding a block here is HALF of what makes
 * a feature reachable — the matching metadata (id, dependsOn, bundle, menu, seed) must
 * also be added to `FEATURE_BLOCKS` in `@okr/tenant-util`. Tasks 12-18 filled in the
 * blocks, one bundle each; the first two exist because they are p13's bug.
 */
/**
 * `meeting` (spec 2.7) — one list route, guarded `isAuthenticatedGuard` rather than
 * `isPrivilegedGuard`: an ordinary board member must be able to read their own group's
 * agenda and minutes. WHICH meetings they see is decided in `MeetingStore.visibleMeetings`
 * by group membership, not by the route guard — see the visibility section of the spec and
 * the ceiling it records (query-layer scoping, `firestore.rules` still tenant-wide).
 */
const meeting: BlockRoutes = {
  id: 'meeting',
  routes: (): Route[] => [{
    path: 'meeting',
    canActivate: [isAuthenticatedGuard],
    children: [{ path: ':listId/:contextMenuName', loadComponent: () => import('@okr/calendar-meeting-feature').then(m => m.MeetingList), data: { color: 'secondary' } }],
  }],
};

/**
 * `journal` — the travel journal (spec 1.113). Apps that need it offline (bkg) also mount
 * JOURNAL_ROUTES before the app-ready gate; that ungated copy matches first. Lazy, so no app's
 * start bundle carries the journal.
 */
const journal: BlockRoutes = {
  id: 'journal',
  routes: (): Route[] => [
    {
      path: 'journal',
      canActivate: [isAuthenticatedGuard],
      loadChildren: () => import('@okr/travel-journal-feature').then(m => m.JOURNAL_CHILD_ROUTES),
    },
  ],
};

/** The author's diary (spec 1.34) — one list route; view and edit are modals off the list. */
const diary: BlockRoutes = {
  id: 'diary',
  routes: (): Route[] => [
    {
      path: 'diary',
      canActivate: [isAuthenticatedGuard],
      children: [
        // Import preparation (moved from AOC, spec 1.101 phase 2). BEFORE `:listId/:contextMenuName`.
        // Admin: the page calls the Drive check and the import dry run.
        { path: 'import', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/content-diary-feature').then(m => m.DiaryImport) },
        // The trip page (spec 1.114 §6). BEFORE `:listId/:contextMenuName`, which would swallow `trip` as a listId.
        { path: 'trip/:tripKey', loadComponent: () => import('@okr/content-diary-feature').then(m => m.DiaryTripPage) },
        { path: ':listId/:contextMenuName', loadComponent: () => import('@okr/content-diary-feature').then(m => m.DiaryList) },
      ],
    },
  ],
};

/**
 * `alias` — der Alias-Resolver (Spec 2026-08-22, TOC 3.21).
 *
 * Die Reihenfolge der Kinder ist LOAD-BEARING: 'spaces' steht vor ':aliasKey', sonst schluckt
 * der Parameter-Pfad das Wort und /alias/spaces landet auf der Detailseite eines Alias namens
 * "spaces". Dasselbe gilt fuer ':listId/:contextMenuName', das zwei Segmente braucht und
 * deshalb nicht mit den einsegmentigen Pfaden kollidiert.
 *
 * Der HTTP-Resolver /s/:space/:code ist KEINE Angular-Route: er wird von einem
 * Hosting-Rewrite an publicApi geleitet und antwortet mit einem 302, bevor die App laedt.
 */
const alias: BlockRoutes = {
  id: 'alias',
  routes: (): Route[] => [{
    path: 'alias',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: 'spaces', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/system-alias-feature').then(m => m.AliasSpaceList) },
      { path: ':listId/:contextMenuName', canActivate: [isPrivilegedGuard], loadComponent: () => import('@okr/system-alias-feature').then(m => m.AliasList), data: { color: 'secondary' } },
      { path: ':aliasKey', canActivate: [isPrivilegedGuard], loadComponent: () => import('@okr/system-alias-feature').then(m => m.AliasPage) },
    ],
  }],
};

/**
 * Weather: the weather page (2026-12-21) for the «Wetter» row under «Reisen» — one segment per place,
 * the CMS page `weather`'s sections inside. Its widgets stay CMS section variants that any ordinary page
 * can show; the block gates the section type and the scheduled fetch as well. Lazy, in its own lib
 * (`@okr/weather-page`), so the eager section dispatcher (which imports `@okr/weather-feature`) stays small.
 */
const weather: BlockRoutes = {
  id: 'weather',
  routes: (): Route[] => [
    {
      path: 'weather/:contextMenuName',
      canActivate: [isAuthenticatedGuard],
      loadComponent: () => import('@okr/weather-page').then(m => m.WeatherPage),
    },
  ],
};

/**
 * Energy owns NO routes. The figures are an `energy` CMS section rendered inside an ordinary
 * page, so there is nothing to gate at the router. The entry exists because
 * `feature-catalogue.sync.spec.ts` requires an id on both sides of the catalogue; an empty list
 * is the honest shape, not an oversight.
 */
const energy: BlockRoutes = {
  id: 'energy',
  routes: (): Route[] => [],
};

/** The guard of the contract wizard, loaded with its lib: a static import would put the lib in the start bundle. */
const contractWizardLeaveGuard: CanDeactivateFn<{ canLeave?: () => boolean | Promise<boolean> }> = (page) =>
  import('@okr/business-contract-feature').then(m => m.contractWizardLeaveGuard(page));

/**
 * `contracts` (spec 1.5 §9). The staff list takes `isContractReaderGuard` (treasurer OR
 * privileged OR auditor — a union no single-role guard expresses). The member list and the
 * dossier page only need a login: WHICH contracts a member sees is the store's `my` query, and
 * the dossier relies on the Firestore rules (a party or staff) — a stranger gets the page's
 * not-found state, not a guard bounce. `subscription-cost` (spec 1.198) is the admin-only
 * «Plattformkosten» dashboard over the subscription contracts. `new` and `new-version` are the
 * contract wizard (spec 1.246), for those who may write contracts.
 */
const contracts: BlockRoutes = {
  id: 'contracts',
  routes: (): Route[] => [
    {
      path: 'contract',
      children: [
        { path: 'all/:contextMenuName', canActivate: [isContractReaderGuard], data: { listId: 'all' }, loadComponent: () => import('@okr/business-contract-feature').then(m => m.ContractList) },
        { path: 'my/:contextMenuName', canActivate: [isAuthenticatedGuard], data: { listId: 'my' }, loadComponent: () => import('@okr/business-contract-feature').then(m => m.ContractList) },
        { path: 'new', canActivate: [isTreasurerGuard], canDeactivate: [contractWizardLeaveGuard], loadComponent: () => import('@okr/business-contract-feature').then(m => m.loadContractWizardPage()) },
        { path: 'new-version/:contractKey', canActivate: [isTreasurerGuard], canDeactivate: [contractWizardLeaveGuard], loadComponent: () => import('@okr/business-contract-feature').then(m => m.loadContractWizardPage()) },
        { path: 'detail/:contractKey', canActivate: [isAuthenticatedGuard], loadComponent: () => import('@okr/business-contract-feature').then(m => m.ContractPage) },
      ],
    },
    // «Plattformkosten» (spec 1.198 §7, Q1: no block of its own). Admin only, like the `cost-entries` rules.
    { path: 'subscription-cost', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/business-subscription-cost-feature').then(m => m.SubscriptionCostDashboard) },
  ],
};

/**
 * `file-transfer` — Schnellübertragung von Dateien (spec 1.115).
 *
 * ORDER IN `FEATURE_ROUTES` IS LOAD-BEARING: this block is listed BEFORE `cms`. Its paths live
 * under the shared `private` and `public` prefixes, where `cms` owns the catch-alls
 * `private/:id`, `private/:id/:contextMenuName` and `public/:id/:contextMenuName` — listed after
 * `cms`, `/private/file-transfer` would render `PageDispatcher` for a page called
 * "file-transfer". Same precedent as `calevent`'s `public/calendar`. The router backtracks when
 * none of these children match, so `/private/<anyPage>` still reaches `cms`.
 *
 * The paths are fixed by the server: notifications and the group-room card link to
 * `/private/file-transfer/<transferKey>`, personal links are the short `/t/<token>` (outside recipients,
 * members without a login); `/public/file-transfer/<token>` is the same page for links of older transfers.
 *
 * - `private/file-transfer` — «Meine Transfers», any signed-in member (the callables refuse kiosk
 *   users and enforce the limits; the list only ever shows the caller's own transfers).
 * - `private/file-transfer-monitor` — Transfer-Überwachung, admins (the `file-transfers` rules
 *   let only the sender or an admin read, so a softer guard would show an empty list).
 * - `private/file-transfer/:transferKey` — one transfer, sender/recipient/admin; the callable
 *   decides and answers «not found» to everybody else.
 * - `t/:token` and `public/file-transfer/:token` — the personal link: no role guard, no login. The feature gate
 *   in front of it decides anonymous visitors on catalogue defaults alone (rollout docs are not
 *   readable signed out), which is why the block is `ga`: a `beta` block would bounce every
 *   outside recipient to the tenant's rootUrl.
 */
const fileTransfer: BlockRoutes = {
  id: 'file-transfer',
  routes: (): Route[] => [
    {
      path: 'private',
      canActivate: [isAuthenticatedGuard],
      children: [
        { path: 'file-transfer', loadComponent: () => import('@okr/content-file-transfer-feature').then(m => m.FileTransferList) },
        { path: 'file-transfer-monitor', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/content-file-transfer-feature').then(m => m.FileTransferMonitor) },
        { path: 'file-transfer/:transferKey', loadComponent: () => import('@okr/content-file-transfer-feature').then(m => m.FileTransferViewPage) },
      ],
    },
    {
      path: 'public',
      children: [{
        path: 'file-transfer/:token',
        loadComponent: () => import('@okr/content-file-transfer-feature').then(m => m.FileTransferPublicPage),
        data: { showMenu: false },
      }],
    },
    {
      // the short personal link (spec 1.115 §4.2) — same page, dictatable / printable
      path: 't/:token',
      loadComponent: () => import('@okr/content-file-transfer-feature').then(m => m.FileTransferPublicPage),
      data: { showMenu: false },
    },
  ],
};

/**
 * `calendarsync` — Kalender synchronisieren (spec 1.244). No route of its own: a modal of the calendar list,
 * and the OAuth return lands on `/calevent/my/c-calevents`.
 */
const calendarSync: BlockRoutes = {
  id: 'calendarsync',
  routes: (): Route[] => [],
};

/**
 * `externalDocs` — Google-Dokumente (plan 2026-12-12 external office integration). `/private/external-docs`
 * is also the OAuth return target (`?connected=1#grant=…`). Listed before `cms` in `FEATURE_ROUTES`, like
 * `file-transfer`: after it, `/private/external-docs` would render `PageDispatcher` for a missing page.
 */
const externalDocs: BlockRoutes = {
  id: 'externalDocs',
  routes: (): Route[] => [
    {
      path: 'private',
      canActivate: [isAuthenticatedGuard],
      children: [
        { path: 'external-docs', loadComponent: () => import('@okr/content-external-doc-feature').then(m => m.ExternalDocList) },
      ],
    },
  ],
};

/**
 * `learning` — Lernräume (spec 1.115 part 2).
 *
 * ORDER IN `FEATURE_ROUTES` IS LOAD-BEARING, for the same reason as `file-transfer`: listed after
 * `cms`, `/private/learning-rooms` would render `PageDispatcher` for a page called
 * "learning-rooms". The room pages themselves are CMS pages (`type: 'learning'`) and stay on the
 * `cms` routes `private/:id` and `public/:id`; this block gates only the two routes below.
 *
 * - `private/learning-item/:pageKey/:docKey` — one item of a room, any signed-in member (the room
 *   page links here; Firestore rules and the callables decide what is readable and writable).
 * - `private/learning-rooms` — «Lernräume», the room configuration (create/rename/archive,
 *   publish/unpublish) for contentAdmin/admin; page and section writes need that role anyway.
 */
const learning: BlockRoutes = {
  id: 'learning',
  routes: (): Route[] => [
    {
      path: 'private',
      canActivate: [isAuthenticatedGuard],
      children: [
        { path: 'learning-item/:pageKey/:docKey', loadComponent: () => import('@okr/content-learning-feature').then(m => m.LearningItemPage) },
        { path: 'learning-rooms', canActivate: [isContentAdminGuard()], loadComponent: () => import('@okr/content-learning-feature').then(m => m.LearningRoomsPage) },
      ],
    },
  ],
};

/**
 * `news-center` — NewsCenter (design 2026-11-08).
 *
 * ORDER IN `FEATURE_ROUTES` IS LOAD-BEARING, for the same reason as `file-transfer`: listed after
 * `cms`, `/private/news-center/video` would match `cms`'s `private/:id/:contextMenuName` and
 * render `PageDispatcher` for a page called "news-center".
 *
 * - `private/news-center/:segment` — the page, any signed-in member; `:segment` is the tab
 *   (`video` | `audio` | `text` | `webcam`, anything else shows `video`).
 * - `private/news-center` — redirects to the video tab (otherwise a bare link would reach cms).
 */
const newsCenter: BlockRoutes = {
  id: 'news-center',
  routes: (): Route[] => [
    {
      path: 'private',
      canActivate: [isAuthenticatedGuard],
      children: [
        { path: 'news-center', pathMatch: 'full', redirectTo: 'news-center/video' },
        { path: 'news-center/:segment', loadComponent: () => import('@okr/social-news-center-feature').then(m => m.NewsCenterPage) },
      ],
    },
  ],
};

/**
 * `marketplace` — Marktplatz (spec 1.183 phase A), every signed-in member.
 *
 * ORDER IS LOAD-BEARING twice: the block sits before `cms` in `FEATURE_ROUTES` (else `private/marketplace/:x`
 * would match `cms`'s `private/:id/:contextMenuName`), and `marketplace/mine` sits before `marketplace/:boardKey`.
 */
const marketplace: BlockRoutes = {
  id: 'marketplace',
  routes: (): Route[] => [
    {
      path: 'private',
      canActivate: [isAuthenticatedGuard],
      children: [
        { path: 'marketplace', pathMatch: 'full', loadComponent: () => import('@okr/social-marketplace-feature').then(m => m.MarketplaceBoardsPage) },
        { path: 'marketplace/mine', loadComponent: () => import('@okr/social-marketplace-feature').then(m => m.MyListingsPage) },
        { path: 'marketplace/:boardKey', pathMatch: 'full', loadComponent: () => import('@okr/social-marketplace-feature').then(m => m.MarketplaceList) },
        { path: 'marketplace/:boardKey/:listingKey', loadComponent: () => import('@okr/social-marketplace-feature').then(m => m.ListingPage) },
      ],
    },
  ],
};

/**
 * `uhu` — «Users help users» (spec 1.188 phase A), every signed-in member.
 *
 * ORDER IN `FEATURE_ROUTES` IS LOAD-BEARING: the block sits before `cms`, else `private/uhu/helpers` would match
 * `cms`'s `private/:id/:contextMenuName`. `uhu/requests/:key` follows `uhu/requests` (both `full`/exact, no clash).
 * The moderation page `private/uhu/moderation` and the library pages `private/uhu/library[/:key]` are NOT in this
 * block: they live in the core `aoc` block so they exist even where UHU is off (the operator moderates every club; an
 * author keeps their own entries). The moderation page shows its content to moderators only (`isModerator`).
 */
const uhu: BlockRoutes = {
  id: 'uhu',
  routes: (): Route[] => [
    {
      path: 'private',
      canActivate: [isAuthenticatedGuard],
      children: [
        { path: 'uhu', pathMatch: 'full', loadComponent: () => import('@okr/social-uhu-feature').then(m => m.UhuHomePage) },
        { path: 'uhu/helpers', loadComponent: () => import('@okr/social-uhu-feature').then(m => m.UhuHelperList) },
        { path: 'uhu/requests', pathMatch: 'full', loadComponent: () => import('@okr/social-uhu-feature').then(m => m.UhuRequestList) },
        { path: 'uhu/requests/:key', loadComponent: () => import('@okr/social-uhu-feature').then(m => m.UhuRequestPage) },
      ],
    },
  ],
};

/**
 * `vault` — Tresor (spec 1.196), every signed-in member; the trustees page is admin-only.
 *
 * The fixed paths (`setup`, `trustees`, `recovery`) come before `:vaultKey`, so «setup» is never read as a
 * vault key. `recovery` is the trustees' recovery list: a trustee need not be an admin, so it cannot live on
 * the admin-only trustees page alone. Every page is lazy: the crypto (hash-wasm, shamir-secret-sharing)
 * only loads with the vault.
 */
const vault: BlockRoutes = {
  id: 'vault',
  routes: (): Route[] => [{
    path: 'vault',
    canActivate: [isAuthenticatedGuard],
    children: [
      { path: '', pathMatch: 'full', loadComponent: () => import('@okr/security-vault-feature').then(m => m.VaultPage) },
      { path: 'setup', loadComponent: () => import('@okr/security-vault-feature').then(m => m.VaultSetupPage) },
      { path: 'trustees', canActivate: [isAdminGuard()], loadComponent: () => import('@okr/security-vault-feature').then(m => m.VaultTrusteesPage) },
      { path: 'recovery', loadComponent: () => import('@okr/security-vault-feature').then(m => m.VaultRecoveryPage) },
      { path: ':vaultKey', pathMatch: 'full', loadComponent: () => import('@okr/security-vault-feature').then(m => m.VaultPage) },
      { path: ':vaultKey/:itemKey', loadComponent: () => import('@okr/security-vault-feature').then(m => m.VaultPage) },
    ],
  }],
};

export const FEATURE_ROUTES: BlockRoutes[] = [
  calevent, course, calendarSync, fileTransfer, externalDocs, learning, newsCenter, congrats, marketplace, uhu, vault, aoc, activity, task, swot, pestel, bmc, eisenhower, whiteboard, mindmap, vectordraw, presentation, instruments, clock, games, quiz, zip, hearingQuiz, crossword, muehle, battleship, bimaru, sudoku, murdoku, memory, backgammon, klondike, mahjong, jasstafel, schieber, kringdog, tetris, mampf, wordle, chess,
  auth, cms, user, profile, session, security, i18n, avatar, category, comment, geo, trip, tracker, consent,
  subject, relationship, absence, vcard, contactsDav,
  resource, mobility,
  finance, costAccounting, expense, asset, memberFee, trainerBilling, esign, pdfTemplate,
  documentBlock, contracts, meeting, diary, journal,
  chat, video, socialFeed, forms,
  crm, newsletter, mailing, business, alias, weather, energy,
];
