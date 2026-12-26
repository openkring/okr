# Menu Domain

## Overview

The Menu domain manages the navigation structure of the application. Each `MenuItemModel` represents one node in the navigation tree. Menu items can navigate to internal routes, open external URLs in the browser, act as group containers for sub-menus, serve as visual dividers, or trigger in-app calls (e.g. dismiss a popover with a value). Menu items are filtered by the `roleNeeded` field so that only users with the required role can see them.

The `Menu` (`okr-menu`) is the primary rendering component. It receives a menu item name as input, loads the item from the `MenuStore`, and switches on the `action` field to render the appropriate UI (leaf item, sub-menu accordion, divider, main list, or context list). It is recursive: sub-menus render nested `<okr-menu>` components.

## Firestore Collection

Collection name: `menuItems`

## Field Semantics

| Field | Type | Description |
|---|---|---|
| `okey` | string | Firestore document ID (stripped on write, re-attached on read) |
| `tenants` | string[] | Multi-tenancy isolation; queries always filter by tenantId |
| `isArchived` | boolean | Soft-delete flag |
| `name` | string | Internal unique name used as a lookup key (e.g. `aoc`, `help`, `members`) |
| `index` | string | Search index — format `n:<name> a:<action> k:<okey>[ nn:<nickName>]` |
| `nickName` | string? | Plain-text search words (not an i18n key), written into `index`; offered for `navigate`/`browse` rows |
| `label` | string | i18n key displayed to the user in the menu (may contain `@VERSION@` placeholder) |
| `icon` | string | Ion-icon name shown next to the label (default: `help-circle`) |
| `action` | string | The action type (see Actions below) |
| `url` | string | Target URL for `navigate` and `browse` actions, or route for `call` (a `browse` url may contain `@REPO_URL@` or `@ISSUE_URL@`) |
| `data` | BaseProperty[] | Optional URL / route parameters passed alongside the URL |
| `menuItems` | string[] | Child menu item names for `sub`, `main`, and `context` action types |
| `roleNeeded` | RoleName | Minimum role required to see this item (default: `contentAdmin`) |
| `description` | string | Human-readable notes about the menu item |
| `tags` | string | Comma-separated tags for filtering |
| `menuType` | MenuType | Layout of the main menu: `left` (default), `right`, `top`, `segmented` or `static`. Read on the root document `main_<tenantId>` only |
| `submenuOffset` | number | Indent of submenu rows and gap below a dropdown, in px (default `DEFAULT_SUBMENU_OFFSET`). In the sidebar: the space between the vertical submenu line and the rows (default 0). Root document only |
| `staticMenu` | StaticMenuConfig | Look of the `static` layout (spec 1.163), root document only; every field optional, an invalid or missing value falls back to its default (`resolveStaticMenu`): `bulletColor` (Ionic colour name or `#rgb`/`#rrggbb`, default `primary`), `bulletShape` (`square` default, `round`, `none`), `bulletSize` (integer px 6–32, default 12), `activeStyle` (`bold` default, `color`, `underline`), `childrenVisibility` (`always` or `active` default), `childrenDirection` (`horizontal` default or `vertical`) |

## Action Types

| Action | Behaviour |
|---|---|
| `navigate` | Navigates the Angular router to `url` with optional `data` params |
| `browse` | Opens `url` in the device browser via Capacitor `Browser.open` |
| `sub` | Renders an `IonAccordion` and recurses into `menuItems` children |
| `divider` | Renders an `IonItemDivider` with a translated label |
| `main` | Renders a flat `IonList` of child items (top-level sidebar menu) |
| `context` | Renders a flat `IonList` of child items (context / popover menu) |
| `call` | Dismisses the current popover, passing `url` as the selected value |
| `toggle` | Like `call`, but icon and label reflect `toggleStates` (e.g. an edit-mode switch) |
| `books` | Segment over the available sets of books, shown only with several; no `url` (the books switcher row in «Buchhaltung») |
| `workflow` | Like `call`, then fires the `ui.menuCalled` workflow event for the row's `name` |

## Authorization

The `roleNeeded` field is evaluated by `hasRole()` at render time. Items whose `roleNeeded` exceeds the current user's role are simply not rendered. Login/logout items are handled as special cases based on `url === '/auth/login'` or `'/auth/logout'`.

## State (MenuStore + MenuItemsStore)

State is split across two stores, because the two halves have different scopes.

`MenuStore` is declared `providedIn: 'root'` but `Menu` (`menu.ts`) lists it under
`providers: [MenuStore]`, so there is **one instance per `<okr-menu>` node**. That is deliberate —
`name` is the state of that particular node — and `Menu` renders itself recursively, so a menu
tree creates as many stores as it has nodes. It holds:

- `name` — the current menu item name being rendered
- `toggleActive` — for `action: 'toggle'` items
- `searchTerm` / `selectedCategory` — filters used in the admin list view
- `menu` — the node's own document, looked up **in the shared list** by `name`

`MenuItemsStore` (`menu-items.store.ts`, genuinely root-provided, one instance) holds the list
that is identical for every node:

- `menuItems` — live Firestore stream of all menu items (admin list, and every node's lookups)
- `isLoading` / `hasLoadError` / `reload()`

**Do not give a node its own subscription — neither the list nor a single item.**
`MenuService.read(name)` is `findByKey(this.list(), name, 'name')`: it subscribes to the very
same tenant-wide query and filters client-side, so an `rxResource` over it costs exactly as much
as one over `list()`. That is why the first fix only halved the count (170 → 86) — the list had
moved out, but every node still held a `menuResource`. `menu` is now a plain `computed` over
`MenuItemsStore.menuItems()`.

**Do not move the list back into `MenuStore` either.** While it lived there, every node re-subscribed to
the same tenant-wide query: 170 subscriptions on one dashboard load, 340 deliveries across the two
Firestore snapshots (cache, then server). Firestore does not charge for that — `FirestoreService`
shares one listener per query, which is why no network-side measurement ever showed it — but the
JavaScript cost is real. Measured with `__okrFirestoreStreams()` on 2026-08-29: 170 → 86 after
hoisting the list, → 1 expected after dropping `menuResource`.

## Key Components

| Component | Selector | Role |
|---|---|---|
| `Menu` | `okr-menu` | Recursive renderer; switches on `action` type |
| `MenuList` | `okr-menu-list` | Admin list with search/filter and CRUD action sheet |
| `MenuBar` | `okr-menu-bar` | The main menu as a bar (`menuType` `top` or `segmented`); see the `menu` skill, section 5 |
| `MenuStatic` | `okr-menu-static` | The main menu as a fixed block above the page (`menuType` `static`, wide screens); at most 8 rows, one level, 2 children per submenu |
| `MenuSearch` | `okr-menu-search` | Search field at the top of the sidebar and the static block, while `app-config.useMenuSearch` is true |
| `MenuLayout` | (service) | `menuType`, `side`, `barActive`, `staticActive`, `sidebarReplaced`, `staticMenu`, `submenuOffset` for the shell |
| `MenuItemModal` | (modal) | Edit/view modal for a single menu item |

## Data Access

`MenuService` (`@okr/cms-menu-data-access`) is the Firestore gateway. It exposes:

- `list()` — real-time stream of all menu items for the tenant
- `read(name)` — real-time stream for a single item by name
- `create / update / delete` — write operations guarded by the store

## Search Index Format

`n:<name> a:<action> k:<okey>`, followed by ` nn:<nickName>` when the row has a `nickName`.

## Main-menu search

Switched on per tenant by `app-config.useMenuSearch` (default `false`; settings card «Startseite»). The field
sits at the top of the sidebar (`main` case of `okr-menu`, depth 0) and of the static block; the bar layouts
(`top`, `segmented`) have none. While a term is entered, the results replace the rows.

A row matches when every word of the term is contained in its search text (`menuSearchText` in
`@okr/cms-menu-util`): the stored `index`, the `nickName`, and the label **translated into the current
language at search time**. Translations are never written into `index`: a stored text would hold one
language, go stale with each bundle or tenant override, and be missing on rows the feature picker or seed
scripts write. Case and diacritics are ignored.

Only `navigate` and `browse` rows below the root are offered, and only through the gates the rendered menu
applies (role, feature block, `hiddenMenuKeys`, missing token values, narrow-screen flag); a row inside a
hidden `sub` is not offered. Each result shows its `sub` path («Ressourcen › Boote»). Labels are translated
only after the field is first focused, so the search costs nothing at boot.

## Dynamic Tokens

A menu item's `label` — and, for a `browse` item, its `url` — may contain dynamic tokens that are
expanded at render/select time by `expandMenuTokens(text, ctx)` (`@okr/cms-menu-util`, see
`menu-tokens.ts`). The token registry is the single source of truth:

| Token | Expands to | Context field | Used in |
|---|---|---|---|
| `@VERSION@` | `v` + current app version (e.g. `v4.2.0`) | `version` | `label` |
| `@REPO_URL@` | `https://github.com/<gitOrg>/<gitRepo>` from `app-config`, no trailing slash | `repoUrl` | `url` |
| `@ISSUE_URL@` | the page for reporting errors, `app-config.issueUrl` (settings page, group «Betreiber»). Only a `https` url counts (`getIssueUrl`); the row is hidden while there is none | `issueUrl` | `url` |
| `@TID@` | the **app tenant** id (e.g. `scs`) — for per-tenant records such as `/album/@TID@-album/…` | `tenantId` | `url` |
| `@TID_UPPER@` | the app tenant id upper-cased | `tenantId` | label value |
| `@BOOKS@` | the app's **default books**, `app-config.defaultAccountingTenantId` (e.g. `scs`) — the accountingTenantId of `/accounting/@BOOKS@/…` and `/my-cost-centers/@BOOKS@` | `booksId` | `url` |
| `@BOOKS_UPPER@` | the default books upper-cased (`«@BOOKS_UPPER@ Buchhaltung»`) | `booksId` | label value |

Label expansion runs in `MenuStore.translatedMenuLabel` before the i18n-scope check, so a
token-bearing label is never treated as a translation key. Url expansion runs in
`MenuStore.selectMenuItem`'s `browse` branch via `resolveMenuUrl`, so the repository lives in
`app-config` only — the shared `version` item (`Release @VERSION@` → `@REPO_URL@/commits/main/`)
survives a repository rename without a data edit. Adding a token is a one-file change in `menu-tokens.ts`
(add a `MenuTokenContext` field if the resolver needs new data, plus a `MENU_TOKENS` entry) and is
covered by `menu-tokens.spec.ts`.

**`@TID@` is never the books.** The app tenant and the accountingTenantId are different things — tenant `scs`
keeps the books `scs` and `gss`. An accounting url takes `@BOOKS@`; while `defaultAccountingTenantId` is empty,
a row whose url needs `@BOOKS@` is hidden, and so is a submenu whose every child is. A second set of books
(`gss`) never uses a token: its rows are hand-authored with the id written out (`gssf_*`).

**Rows without a value are hidden.** `lacksTokenValue(url, ctx)` decides it for `@BOOKS@`, `@BOOKS_UPPER@` and
`@ISSUE_URL@` (`REQUIRED_VALUES` in `menu-tokens.ts`); every other token only expands to nothing.
