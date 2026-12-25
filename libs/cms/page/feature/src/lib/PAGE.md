# Page Domain

## Overview

The Page domain models the top-level content containers of the CMS. A `PageModel` holds metadata (title, SEO tags, state) and an ordered list of section IDs. The `PageDispatcher` component reads a page from the route, loads it via `PageStore`, and switches on `page.type` to render the correct page component. This keeps routing simple (`/private/:id` or `/public/:id`) while still supporting many distinct page layouts.

Pages are private by default (`isPrivate = true`). If a private page is reached through a `/public/` route, `PageDispatcher` immediately redirects to `/auth/login`.

## Firestore Collection

Collection name: `pages`

## Field Semantics

| Field | Type | Description |
|---|---|---|
| `okey` | string | Firestore document ID (stripped on write, re-attached on read) |
| `tenants` | string[] | Multi-tenancy isolation; queries always filter by tenantId |
| `isArchived` | boolean | Soft-delete flag |
| `name` | string | Internal name, shown in the CMS lists. Visitors see it only when `title` is empty |
| `index` | string | Search index — format `n:<name> k:<okey>` |
| `title` | string | Page title: shown in the page header (`getPageTitle`), used for SEO (`<title>` tag) |
| `subTitle` | string | Secondary title |
| `abstract` | string | Short description shown on landing and error pages |
| `logoUrl` | string | URL to the page logo image |
| `logoAltText` | string | Accessible alt text for the logo |
| `bannerUrl` | string | URL to the hero/background banner image |
| `bannerAltText` | string | Accessible alt text for the banner |
| `meta` | MetaTag[] | Additional HTML meta tags for SEO (`name` + `content` pairs) |
| `type` | string | Page layout type (see Page Types below) |
| `state` | string | Content state (`draft`, `inReview`, `published`, `cancelled`, etc.) |
| `notes` | string | Detailed internal description |
| `sections` | string[] | Ordered list of section IDs belonging to this page; supports `@TID@` placeholder for tenant substitution |
| `isPrivate` | boolean | If `true` the page requires authentication; public routes are blocked |
| `blogType` | BlogLayoutType | Layout variant for `blog` pages (see Blog Layout Types below) |

## Page Types

| Type | Component | Description |
|---|---|---|
| `content` | `ContentPage` | Standard page with an ordered grid of sections |
| `dashboard` | `DashboardPage` | Dashboard layout |
| `blog` | `BlogPage` | Blog layout, further specialized by `blogType` |
| `chat` | `ChatPage` | Full-screen Matrix chat page |
| `files` | `FilesPage` | File-browser page |
| `album` | `AlbumPage` | Photo album page |
| `graph` | `GraphPage` | Menu-graph visualization page |
| `landing` | `LandingPage` | Public landing / marketing page |
| `error` | `ErrorPage` | Error pages (e.g. 404, unknownPageType) |

## Blog Layout Types

`minimal` | `grid` | `classic` | `magazine` | `bento` | `stream`

`BlogPage` (`bk-blog-page`) reads `page.blogType` (default `minimal`) and `@switch`es to the
matching layout component. All six share the same contract — inputs `sections`, `currentUser`,
`editMode`; output `sectionClick` — and render each section through `bk-section-dispatcher`,
wrapping it in an editable border when `editMode` is on. Switching `page.blogType` re-renders the
page in the new layout live.

| `blogType` | Component | Layout intent |
|---|---|---|
| `minimal` (default) | `BlogMinimal` | Single centered reading column (Substack/Ghost style) |
| `grid` | `BlogGrid` | Uniform card grid |
| `classic` | `BlogClassic` | Traditional blog list with lead/feature emphasis |
| `magazine` | `BlogMagazine` | Editorial multi-column magazine layout |
| `bento` | `BlogBento` | Mixed-size "bento box" tiles |
| `stream` | `BlogStream` | Continuous feed with a search box |

**Audit status (code-only):** all six components are implemented, wired into the `@switch`, and
free of stubs/TODOs. A visual smoke test of each layout with sample data (and screenshots) is the
remaining manual step — it requires the running app and is tracked as a follow-up.

## Page Dispatcher

`PageDispatcher` (`bk-page-dispatcher`) is the single routable entry point for all pages. It:

1. Receives `id` from the route (supports `@TID@` substitution).
2. Sets `pageId` on `PageStore`, triggering the Firestore live stream.
3. Switches on `page.type` to render the matching page component with `@defer` for heavier types.
4. Redirects private pages accessed over `/public/` to `/auth/login`.
5. Re-loads on `ionViewWillEnter` to handle back-navigation from Ionic cache.

## State (PageStore)

The `PageStore` (NgRx Signal Store, `providedIn: 'root'`) holds:

- `pageId` / `sectionId` — currently loaded identifiers
- `searchTerm`, `selectedTag`, `selectedType`, `selectedState` — list filters
- `pagesResource` — live Firestore stream of all pages (for admin list)
- `pageResource` — live Firestore stream combining the page document with `combineLatest` over all its sections

The `pageResource` resolves the full `sections` list reactively: any section document change propagates immediately to the UI.

## ContentPage Edit Mode

`ContentPage` supports an in-place edit mode (toggled via the context menu). In edit mode:

- Each section is wrapped in a coloured border indicating its `state` (draft=blue, inReview=yellow, published=green, cancelled/archived=red).
- Clicking a section opens an ActionSheet with actions: edit, upload image, send email, remove from page.
- Nested sections inside accordion sections are excluded from the top-level list to avoid duplication.
- Only `published` sections are visible to non-admin users.

## Section Reference Placeholder

Section IDs in `page.sections` may contain `@TID@`, which is resolved to the tenant ID at load time. This allows shared cross-tenant section references.

## Integrität prüfen (`/page/integrity`)

`PageIntegrity` / `PageIntegrityStore` (moved from AOC, spec 1.101 phase 2; reached from the Seiten context menu, contentAdmin). Lists sections not referenced by any page, page-to-section references whose section is missing, menu items nobody references, dangling sub-menu references, and section images in Storage without a `docs` entry, each with repair actions (edit, remove, create the missing record, remove the reference).

## Key Components

| Component | Selector | Role |
|---|---|---|
| `PageDispatcher` | `bk-page-dispatcher` | Route entry point; dispatches to page type components |
| `ContentPage` | `bk-content-page` | Standard section grid, supports edit mode |
| `DashboardPage` | `bk-dashboard-page` | Dashboard layout |
| `BlogPage` | `bk-blog-page` | Blog layout with `blogType` variants |
| `ChatPage` | `bk-chat-page` | Matrix chat integration |
| `FilesPage` | `bk-files-page` | Document browser |
| `AlbumPage` | `bk-album-page` | Photo album |
| `GraphPage` | `bk-graph-page` | Menu-graph visualization |
| `LandingPage` | `bk-landing-page` | Public landing page |
| `PageList` | (admin) | Admin list with search/filter and CRUD |
| `PageEditModal` | (modal) | Edit/view modal for page metadata |
| `PageSortModal` | (modal) | Drag-to-reorder sections within a page |

## Data Access

`PageService` (`@okr/cms-page-data-access`) and `SectionService` (`@okr/cms-section-data-access`) are the Firestore gateways. `PageStore` combines them: it first loads the `PageModel`, then fans out to individual section reads via `combineLatest`.

## External / Embedded Access (showMenu)

Pages can be embedded in external sites or opened in a browser without the main
navigation by suppressing the toolbar and side menu via `showMenu`.

### How it works

`showMenu` is resolved at two levels:

| Level | Component | What it controls |
|---|---|---|
| Route | `AppComponent` | `ion-split-pane` / `ion-menu` (side drawer) |
| Page | `PageDispatcher` → page component | `ion-header` / toolbar |

**Priority (highest to lowest):**

1. Query param `?showMenu=false` in the URL — overrides everything.
2. Route `data: { showMenu: false }` — static configuration in `app.routes.ts`.
3. Default: `true` (menu shown).

`AppComponent` traverses the router state tree on every `NavigationEnd` to find
`showMenu` in any child route's data (`findRouteData`). This is necessary because
`AppComponent` lives at the root and cannot read child route data directly.

`PageDispatcher` reads `showMenu` from `this.route.snapshot.data` as a fallback
when the query param is absent.

### `/public/news` — News page without navigation

Route definition (`app.routes.ts`):

```typescript
{ path: 'news', loadComponent: () => … PageDispatcher, data: { id: 'news', showMenu: false } }
```

- `http://…/public/news` — toolbar and side menu both hidden (route data).
- `http://…/public/news?showMenu=true` — re-enables navigation (query param overrides).

This pattern applies to any page that should be embeddable. Add `showMenu: false`
to the route `data` in `app.routes.ts`.

## Search Index Format

`n:<name> k:<okey>`
