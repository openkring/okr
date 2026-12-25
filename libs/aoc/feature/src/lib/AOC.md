# AOC (Admin Operations Console)

A short map of where the admin tools live after the restructuring (spec 1.101, phases 1–5).

## The hub

The AOC is one page, `AocHub`, shown for four areas. Each area has a fixed route (`isAdminGuard()`),
and the area comes from the route data (`data: { area }`). There is no `/aoc/:area` route.

| Area | Route | Menu row |
|---|---|---|
| Zugang & Datenschutz | `/aoc/access` | `aoc-access` |
| Betrieb | `/aoc/ops` | `aoc-ops` |
| Konfiguration | `/aoc/config` | `aoc-config` |
| Datenqualität | `/aoc/data` | `aoc-data` |

The `aoc-menu` submenu holds these four rows and `tenant-settings` (`/tenant/settings`, spec 1.174), followed by the closing
`divider_empty`. Rows outside
the catalogue (`aoc-allocation`, `operator-chat`, `alias-all`, `alias-spaces`, `person-privacy`) stay
below them. Only the `aoc` block declares `aoc-menu`. The `aoc` block is `core: true`: the hub is
the only menu path to users, privacy and the feature picker, so no tenant can switch it off.

The cards are pure data: `AOC_AREAS` in `@okr/aoc-util` (`libs/aoc/util/src/lib/aoc-areas.ts`), in
display order. `visibleAocCards` filters them by tenant (`tenants`, `notOnApps`), feature block and
role. A card either opens a route or runs an operation, which `AocHubStore` dispatches. The store
writes each run to `activities` (`scope: 'aoc'`), and the card shows the last run from there.

## Cards per area

### Zugang & Datenschutz

| Card | Target | What it does |
|---|---|---|
| Benutzer & Zugänge | `/user/all/c-users` | Logins, roles and account tools (`@okr/user-feature`) |
| Benachrichtigungen | `/aoc/notifications` | How each user is notified, where it differs from the tenant default, and the change of it (`AocNotifications`, spec 1.241) |
| Sessions | `/aoc/sessions` | Who was signed in, when, and on which device (`AocSession`) |
| Bearbeitungsverzeichnis | `/security/register` | The processing register (`@okr/security-processing-feature`) |
| Privacy Audit | `/security/privacy-audit` | Checks the privacy protection (`@okr/security-audit-feature`) |
| IBAN-Bestand | operation `iban` | Lists the persons and organisations with an IBAN on file, as a report |
| Mandanten-Zuteilung | `/operator/allocation` | Operator only (bka) |
| Sicherheit | `/operator/security` | Security events of every tenant, operator only (bka; `@okr/security-event-feature`, spec 1.228) |

### Betrieb

| Card | Target | What it does |
|---|---|---|
| Dienst-Status | `/aoc/status` | External services by feature block, only the parts we use (`AocStatus`, spec 1.137) |
| System-Aktivitäten | `/activity` | The activity log (`@okr/activity-feature`) |
| E-Mail-Ereignisse | `/aoc/email` | Delivery, open and bounce events of outgoing mail (`AocEmail`), operator only |
| Gemini-Kosten (Betreiber) | `/aoc/gemini` | Cost of the month against the budget, projection, split by tenant and feature, block and unblock (`AocGemini`, spec 1.231); see below |
| Chat-Wartung (Betreiber) | `/operator/chat` | Operator only (bka) |
| UHU-Moderation (Betreiber) | `/private/uhu/moderation` | Reports, review queue, moderators and partner marks (`UhuModerationPage`, spec 1.188 §16, Q4–Q6); a route of the core `aoc` block, so it exists where UHU is off; the card is shown to the operator (bka). `/aoc/uhu-moderation` redirects there |
| Paket-Schwachstellen (Betreiber) | operation `packageScan` | Checks the npm packages of the deployed Cloud Functions against OSV.dev and lists the known vulnerabilities as a report (`checkFunctionPackages`, spec 1.199); only package names and versions leave the system. Operator only (bka) |
| Eskalationen | `/ticket/all` | The 3LS escalation queue, kring only |

### Konfiguration

| Card | Target | What it does |
|---|---|---|
| Features | `/tenant/features` | The feature picker (`@okr/tenant-feature`) |
| Einstellungen | `/tenant/settings` | The app settings of the tenant (`@okr/tenant-feature`) |
| Einstellungen der Apps (Betreiber) | `/operator/settings` | The settings of every tenant, operator only (bka) |
| Workflow-Regeln | `/workflow/all/workflow-context` | Workflow rules (`@okr/system-workflow-feature`) |

### Datenqualität

| Card | Target | What it does |
|---|---|---|
| Daten-Validierung | operation `validate` | Runs the Vest suites over the collections and lists the findings as a report |
| Suchindex neu aufbauen | operation `reindex` | Previews the documents whose `index` differs, then writes only that field |

Bulk fixes have no UI. Use `node scripts/fix-models.mjs --collection <name> [--max <n>] [--apply]`
(dry run by default).

## kring

kring-app composes its routes from the catalogue like every other app (since 2026-10-26), so all
four hub areas exist there. The only kring-specific card is Eskalationen (`tenants: ['kring']`).

## Where the moved tools live

| Old tool | New home | Phase |
|---|---|---|
| Content | Seiten › Integrität prüfen, `/page/integrity` | 2 |
| Doc | Dokumente › Verwaiste Dateien, `/document/orphans` | 2 |
| Kiosk | Logbuch › Kiosk-Geräte, `/trips/kiosk` | 2 |
| Trip | Logbuch › Logbuch aufräumen, `/trips/maintenance` | 2 |
| Diary | Tagebuch › Import vorbereiten, `/diary/import` | 2 |
| SRV / Regasoft | Mitglieder › Wartung › Verbandsabgleich, `/membership/srv` | 3 |
| Bexio contacts | Personen › Wartung › Bexio-Kontakte, `/person/bexio-contacts` | 3 |
| Year-end membership reports | Mitglieder › Wartung (memberAdmin) | 3 |
| Statistik | deleted | 3 |
| Roles, User Accounts | Benutzer & Zugänge, `/user/all/c-users` | 4 |
| Chat | Chat › Wartung, `/chat/maintenance`; bka also `/operator/chat` | 4 |
| Admin Ops: IBAN list | Zugang › IBAN-Bestand | 5 |
| Admin Ops: `backfillAccountTenants` | no UI; the callable stays deployed (script use) | 5 |
| Data: validation, search index | Datenqualität cards | 5 |
| Matrix room backfill | no UI; `backfillMatrixRoomTenants` stays deployed (script use); rooms are assigned by hand in Chat-Wartung | 5 |
| Sessions, E-Mail-Ereignisse | hub cards; the pages keep `/aoc/sessions` and `/aoc/email` | 5 |
| Benutzer, Register, Privacy Audit, Aktivitäten, Eskalationen, Workflow, Features | hub cards, no longer `aoc-menu` rows | 5 |

Tags (`/aoc/tag`) is a content tool (contentAdmin) under `cms-menu`, not hub content. «Website editieren»
(`/aoc/website`, `websiteContent`) was retired on 2026-11-16 — the website is edited in the CMS sitemap. There is no Storage page, no Debug Tools page and no Daten-Korrektur page any more.
Flight Tracker is a main-menu entry (block `mobility`).

## Gemini-Kosten (`/aoc/gemini`)

For the operator only (tenant `bka`): the card carries `tenants: [OPERATOR_TENANT_ID]`, the route is guarded by
`isAdminGuard()` like `/aoc/email`, and `AocGeminiStore` shows a plain text to anyone who is not the operator. The
rules (`isOperator()`) protect the data; the page check only avoids a misleading empty page.

What it shows, as estimates from list prices without VAT: the cost of the month in CHF against the budget, the
projection to the end of the month, the split by tenant and feature, calls without Gemini, documents indexed, the
last months, and a hint for a model without a known price. It also states whether Gemini is on, blocked by hand or
blocked at the limit. The months are **UTC** months (`yyyy-mm`), not Zurich time.

What it reads: the single document `gemini-control/state` and the last twelve `gemini-usage` documents, both live.
It never lists `gemini-control`, because that collection also holds the technical `claim-…` markers of the warning
mails. `gemini-index-queue` is server-only and not read.

What it changes: budget, block and unblock go through the callable `updateGeminiControl` (operator, App Check), never
by a client write. Saving a budget ends a limit raised for the current month. A block takes effect from the next call,
without a deploy. A member never sees a reason: the features fall back to a simpler result (`withoutAi`).

## Operator only (bka)

The operator is a caller whose `users` doc has tenants exactly `['bka']` and `roles.admin` true
(`checkOperatorTenant`, `getCallerContext().isOperator`, rules `isOperator()`). Operator only are:

- Mandanten-Zuteilung (`/operator/allocation`, bka-app only; `allocateTenant`, `getAllocationEmails`)
- Chat-Wartung (Betreiber) (`/operator/chat`, bka-app only)
- Sicherheit (`/operator/security`, bka-app only; reads `security-events` / `security-activity`, acts through `handleSecurityEvent`)
- UHU-Moderation (`/private/uhu/moderation`; the page, the rules and `moderateUhu` / `reviewUhuEntry` admit moderators — the operator or `roles.uhuModerator`)
- Paket-Schwachstellen (Betreiber) (operation `packageScan`; the callable `checkFunctionPackages`, bka-app only)
- E-Mail-Ereignisse (the `emailEvents` read rule)
- Gemini-Kosten (`/aoc/gemini`; the `gemini-usage` and `gemini-control` read rules and the callable `updateGeminiControl`)
- the callables `backfillAccountTenants` and `backfillMatrixRoomTenants` (no UI any more; called by script)
- «Adressverzeichnis neu aufbauen» on the Privacy Audit page (`rebuildAddressDirectory`; the button
  is shown only when `tenantId === OPERATOR_TENANT_ID`)
- `listFirebaseUsers` and `listBkUsers` return the whole project only to bka, the caller's own tenant otherwise

Outside bka, the account callables act only on logins whose `users` doc belongs to the caller's tenant
alone (`loadTenantUser`, `isSoleTenantUserData`, `mayDeleteAuthUser`).

## Library path

`@okr/aoc-feature` (`libs/aoc/feature/src/lib/`): `AocHub`, `AocSession`, `AocStatus`, `AocEmail`, `AocTag`,
`AocTenantAllocation`, `AocGemini` (with `AocGeminiStore`) and the tenant switcher. `@okr/aoc-util` (`libs/aoc/util/src/lib/`):
`AOC_AREAS`, `AOC_AREA_ROUTES`, the hub i18n keys and the pure helpers.

The list of external services is `AOC_STATUS_SERVICES` in `libs/aoc/util/src/lib/aoc-status-services.ts`,
read by the page and by `getServiceStatus`. Every new external service gets a row there (`privacy-model`
rule 4), with an empty `statusUrl` when the provider has no status page.
