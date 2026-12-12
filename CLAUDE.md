# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is an Angular/Ionic project using TypeScript, Firebase, and pnpm. Use Angular signals and inputs (not legacy patterns). Check existing patterns in the codebase before implementing new features.

## Skills

Invoke the matching skill **before** starting work in its area — each one carries the project-specific conventions and overrides general defaults.

### Documentation layout (`docs/`)

Docs are organised by **type**: `planning/ideas/` (seed/stub specs), `planning/specs/` (all spec & design docs,
kept here for their whole life), `planning/plans/` (implementation plans), `planning/reference/` (reference
docs). Specs are **not moved on completion**; status lives in `planning/PENDING_IMPLEMENTATION.md` (the TOC,
chapters 1–3 and 7 «To test»), `planning/DONE_IMPLEMENTATION.md` (chapter 4, fully implemented) and
`planning/LATER_IMPLEMENTATION.md` (chapters 5–6, later · cancelled) via each entry's
`State:` field. `docs/done/` is retired (archive for superseded docs only).
**This overrides the superpowers defaults:** the `brainstorming` skill must save design docs to
`planning/specs/` and `writing-plans` must save plans to `planning/plans/` (not under `docs/superpowers/`).
See the `authoring-docs` skill for the full convention.

## Commands

```sh
# Build
pnpm nx build <app>           # build specific project in development environment
pnpm nx build <app> --configuration production          # build specific app for production environment and deployment
pnpm nx build functions --configuration production          # build Cloud Functions

# Test
pnpm run test <project>           # run tests for a project (e.g. pnpm run test shared-util-core)
pnpm run testlibs                 # run all library tests
pnpm nx test <project>            # run tests for a specific library

# Lint
pnpm run lint                     # lint all projects
pnpm nx lint <project>            # lint specific project

# Environment setup (required before first run)
# .env has no `export` lines, so a plain `source` does NOT reach node — use `set -a`.
# set-env.js also needs NX_TASK_TARGET_PROJECT, which Nx supplies when it runs the target.
set -a && source ./apps/<app-dir>/.env && set +a   # never commit .env
NX_TASK_TARGET_PROJECT=<app> NODE_ENV=development node ./set-env.js

# Usually unnecessary: `nx build`/`nx serve` run set-env.js themselves with the right variables.

# Serve locally
pnpm nx serve <app>               # serve a specific app (e.g. test-app) locally in development environment
```

For all deployment (app/hosting, functions, rules, secrets), use the **`firebase-deploy` skill** — e.g. `pnpm run deploy:functions` to ship Cloud Functions.

Run `pnpm nx show project <project>` to see all available targets for a project.

## Development Workflow

When making changes to TypeScript files, always run `npx tsc --noEmit` or the project's build command after edits to catch type errors immediately. Do not consider a task done until it compiles cleanly.

**CRITICAL — type-checking vs. building:**

- Type-check with `npx tsc --noEmit -p libs/<domain>/<layer>/tsconfig.json`. The `--noEmit` flag is mandatory. Never run `tsc` without it against a lib's `tsconfig.json`.
- Build with `pnpm nx build <lib>`, which uses `tsconfig.lib.json` and writes output to `dist/`.
- Every lib `tsconfig.json` must contain `"noEmit": true` in `compilerOptions`. This is a structural safeguard: even if `--noEmit` is accidentally omitted from the CLI, TypeScript will not emit files next to the sources. `tsconfig.lib.json` intentionally does NOT have `noEmit` — it is the only config that should ever produce output, and it writes to `dist/`.
- **Never run `tsc -b` or `tsc -p` against a `tsconfig.lib.json`.** Use `pnpm nx build <lib>` to build and `npx tsc --noEmit -p <lib>/tsconfig.json` to type-check. Only the `@nx/js:tsc` executor rewrites `@okr/*` to `dist/`; raw `tsc` resolves them to **source** via the `tsconfig.base.json` path map.
- Consequently, **every `tsconfig.lib.json` must list all of its `@okr/*` dependencies in `references`** — not just intra-domain siblings. Without a reference, the dependency's sources join the program, land outside `rootDir` (TS6059/TS6307), and `tsc` emits them next to their sources, scattering artifacts across `libs/`. Do not hand-maintain this: run `pnpm lib-refs:write` after adding or removing a cross-lib import. `pnpm lib-refs` checks without writing and exits non-zero when stale (CI-friendly).
- If you ever see `*.d.ts`, `*.js`, or `*.js.map` files inside `libs/` or `apps/src/`, they are stale artifacts. Delete them with `find libs -type f \( -name '*.d.ts' -o -name '*.js' -o -name '*.js.map' -o -name '*.tsbuildinfo' \) ! -path '*/node_modules/*' -delete`, then run `pnpm lib-refs` to find the missing references. **Scope that command to `libs/` only** — `apps/*/src` holds a git-tracked `firebase-messaging-sw.js` and a generated `firebase-config.js` that must not be deleted.

## Architecture

### Tech Stack (non-negotiable, I will mass git revert you)

- Frontend: Angular v22, TypeScript strict, Ionic/Angular 9, Capacitor 8
- Backend: Google Firebase using Firestore database, FCM, Auth, Storage, AppCheck
- Auth: Firebase Authentication with email and password. Users may reset their password anytime.
- Styling: scss

### Monorepo structure (Nx)

This is a **public core + private submodules** repository (`openkring/okr`). The core
(libs, functions, rules, public docs) is public; the tenant apps, planning docs, and
skills are private git submodules under `bkaiser-org` (empty for non-members).

- `apps` — Angular/Ionic applications (`apps/scs-app`, `apps/*-website` are **private submodules**)
- `apps/functions` — Firebase Cloud Functions (Node.js/esbuild) — part of the public core
- `libs/` — feature libraries following the `@okr/<domain>-<layer>` import alias convention (public core)
- `planning/` — specs, plans, ideas, video-producer — **private submodule** (`bkaiser-org/okr-planning`)
- `.claude/skills` — project skills — **private submodule** (`bkaiser-org/okr-skills`)

Members clone with `git clone --recurse-submodules git@github.com:openkring/okr.git`.

### Library layer convention

Each domain is split into layers:

| Layer         | Purpose                                             |
| ------------- | --------------------------------------------------- |
| `data-access` | Services, Firestore queries, RxFire subscriptions   |
| `feature`     | Smart components, NgRx Signal Stores                |
| `ui`          | Dumb/presentational components                      |
| `util`        | Pure functions, validators, model factory functions |

Cross-cutting domains: `shared/models`, `shared/config`, `shared/data-access`, `shared/feature`, `shared/ui`, `shared/util-core`, `shared/util-angular`, `shared/util-functions`, `shared/i18n`, `shared/pipes`.

Import paths are defined in `tsconfig.base.json` and all follow `@okr/<library-name>`.

### State management

All global and feature state uses **NgRx Signal Stores** (`@ngrx/signals`). The root `AppStore` (in `@okr/shared-feature`) holds:

- Firebase auth state (via `rxfire/auth`)
- Current user (`UserModel`) and their roles
- App config (`AppConfig`) loaded from Firestore
- Commonly needed reference data (categories, groups, orgs, persons, resources)

Feature-level stores (e.g. `PageStore`, `MatrixChatStore`) are in their respective `feature` libs.

### Data persistence

`FirestoreService` (`@okr/shared-data-access`) is the single gateway for all Firestore CRUD. It enforces `isPlatformBrowser` guards (SSR safety), caches query Observables via `shareReplay`, and uses `rxfire/firestore` `collectionData`/`docData` for real-time streams.

All models stored in Firestore use `okey` (document ID) that is stripped before write and re-attached on read. Every model has a `tenants: string[]` field for multi-tenancy isolation — queries always filter by `tenantId`.

### CMS / Page-Section pattern

Content is structured as Pages → Sections:

- A `PageModel` holds an ordered list of section keys and has a `type` (e.g. `content`, `dashboard`, `blog`, `chat`, `landing`).
- `PageDispatcher` (in `@okr/cms-page-feature`) reads the route param, loads the page from `PageStore`, and switches on `page.type` to render the correct page component.
- Each page type renders a list of sections. `SectionDispatcher` switches on `section.type` (20+ types: `article`, `gallery`, `calendar`, `chat`, `map`, `people`, `tracker`, etc.) to render the correct section component.

### Authentication & authorization

Firebase Auth is used for authentication. After login, the `AppStore` loads the `UserModel` from Firestore. Role-based authorization is checked via role guards (`isAuthenticatedGuard`, `isPrivilegedGuard`, `isAdminGuard`). Roles are stored on `UserModel.roles` (`Roles` type).

Matrix chat authentication is done via a Firebase Cloud Function (`getMatrixCredentials`) that exchanges a Firebase ID token for Matrix credentials.

### Authorization

- UserModel is mapping users from Firebase authentication with PersonModels (foreign key personKey)
- UserModel.roles contains the roles of a user (type Roles).
- use hasRole(neededRole: RoleName) for authorization checks

### Angular specifics

- **Zoneless**: uses `provideZonelessChangeDetection()`; `zone.js` is not a dependency at all
- **OnPush everywhere**: OnPush is Angular 22's default and no component opts out — never add
  `ChangeDetectionStrategy.Eager` (angular-eslint errors on it). Template state must be a signal:
  a plain field reassigned after an `await` or in a subscription never re-renders.
- **Standalone components** only (no NgModules for components/pipes/directives)
- **Ionic Angular** for UI components and routing strategy, only use standalone ionic components
- **Transloco** for i18n (default language: `de`); translation keys use `@domain.key` format
- **SSR** is configured but Ionic hydration is intentionally disabled — see "Ionic version & hydration status" below
- Test runner: **Vitest** (jsdom environment, `globals: true`)

### Ionic version & hydration status

- **Hydration is off by deliberate choice, not by defect** — `provideClientHydration` stays commented
  out in every app's `app.config.ts`; Ionic (9 included) does not support Angular client hydration.
  It costs essentially nothing (public content lives in the static `apps/*-website` sites). Do not
  treat it as technical debt and do not propose replacing Ionic over it.
- Angular 22 on Ionic 9 is officially supported. Standalone components import from **`@ionic/angular`**
  (not `@ionic/angular/standalone`, which is gone). Use `<img okrImg>` (`ImgDirective`, `images`
  skill), never `IonImg` (lint rejects it).
- Rationale, upstream issues and the recheck triggers (§7): spec `1.96`,
  [`2026-10-12-ionic-9-upgrade-spec.md`](planning/specs/2026-10-12-ionic-9-upgrade-spec.md).

### i18n

All i18n work — translation keys, store wiring, passing labels to forms/ui, new-lib `de.json`, tenant overrides, build sync — is documented in the **`i18n` skill**. Core rule: i18n is **store-driven** (keys in `util`, resolved to `Signal<string>` via `I18nService.translateAll`, flowed down as `[i18n]` inputs); never use `TranslatePipe`/`AsyncPipe` for static keys (only for data-driven/runtime keys).

#### Schreibstil von i18n-Labels

Alle benutzersichtbaren Strings — Labels, Hinweise, Fehlermeldungen, Bestätigungen — folgen
demselben Ton:

- **freundlich und sachlich** — zugewandt, aber ohne Werbesprache und ohne Ausrufezeichen.
- **per du**, und **`du`/`dir`/`dein` klein geschrieben** (also „Mit diesem Link abonnierst du…",
  nicht „…abonnieren Sie…" und nicht „…abonnierst Du…").
- **allgemein verständlich, nicht technisch** — der Leser ist ein Vereinsmitglied, keine
  Entwicklerin. Kein Jargon (`Token`, `Endpoint`, `Query`), keine Feldnamen, keine Abkürzungen,
  die nicht auf der Oberfläche vorkommen. Was etwas *bewirkt*, ist wichtiger als wie es heisst.

Gilt für alle fünf Sprachen: Sprachen mit T/V-Unterscheidung nehmen die informelle Form
(fr `tu`, es `tú`, it `tu`); Englisch kennt keine und bleibt unverändert.

### Naming conventions

#### Component names

- Name the files like this: FEATURE[-purpose][.type].ts. Purpose may be edit/list/new/label etc. type may be e.g. pipe/model/validations/util/service/form/modal/store.
- Use the same structure in CamelCase to name the component e.g. feature-new.modal becomes FeatureNewModal
- avoid the usage of 'Component'. e.g. use FeatureNewModal instead of FeatureNewModalComponent.
- name the template like this okr-feature[-purpose][-type], e.g. okr-feature-new-modal.

#### Classes

- always use private | protected | public for all methods and variables

### Environment configuration

Environment file (`environment.ts`) is generated by `set-env.js` from environment variables or GCP Secret Manager — never commit them. In dev, load variables with `set -a && source ./apps/<app>/.env && set +a` — the file has no `export` lines, so a bare `source` leaves them invisible to node. The `ENV` injection token provides `OkrEnvironment` across the app.

The build process is prepared for deployment with AppHosting. That's why we have the GCP Secret manager in it. But later we had to convert back to Firebase Hosting because Ionic does not support Angular client hydration (see "Ionic version & hydration status" above — this remains true as of 2026-10, Ionic 9 included, and is an accepted trade-off, not a pending fix). Thats why we generate the environment.ts file for both development and production environment. The GCP secrets are currently only used by the cloud functions.

All security sensitive configuration must be read from the environment. There is a file set-env.js, that writes the development or production environment file per app. Both set-env.js and environment.ts must not be git-committed. They are git-ignored. It is strictly forbidden to generate a config file with security sensitive information (e.g. API-keys, access tokens) into a file and to git-commit this.

Saving function secrets and all other deployment steps are documented in the **`firebase-deploy` skill**.

### Cloud Functions

Located in `apps/functions/src/`. Organized into sub-modules: `auth`, `matrix`, `matrix-simple`, `oidc-bridge`, `replication`. Built with esbuild via `pnpm nx build functions --configuration production` and deployed with `pnpm run deploy:functions` (see the **`firebase-deploy` skill**).

**When adding, removing, or changing a Cloud Function** (new integration gateway, new external API, new secret, changed trigger), update the architecture overview to match: both `planning/reference/architecture-overview.md` (inventory tables + Mermaid diagram) and its rendered twin `planning/reference/architecture-overview.html`.

### Security

- CORS rules (Content security policies CSP) are configured in firebase.json in the project root.

### Build

- all libaries are buildable
- all build artefacts reside in dist/\*
- never generate build artefacts such as _.d.ts, _.js or \*.js.map into the apps or libs tree. Keep the source code in apps and libs tree clean.

### Deployment

See the **`firebase-deploy` skill** for all deployment commands and guidelines (hosting/app, functions, rules, secrets, bundle-size and no-SSR/no-App-Hosting constraints).

### QA

- use test runner vite for unit tests
- create unit tests for each util function (shared-util and feature/util)

### Tests

Unbounded test runs have exhausted the Mac's RAM (90+ GB swap), so test runs are capped:

- Run tests only via `pnpm test:affected --base=<sha>` or `pnpm nx test <project>`; never call
  `nx affected -t test` directly (the script pins `--parallel=3`).
- Never run test commands in the background, in parallel with another test run, or in watch mode.
- `test` (`@nx/vitest:test`) is Nx-cached (`nx.json` targetDefaults): a lib reruns only when its
  sources, a dependency's production sources, `vitest.shared.ts`, `tsconfig.base.json` or
  vitest/vite change. So `testlibs` and the release gate only run what changed. A test that reads
  files outside the repo (e.g. the diary Drive corpus) is not tracked — rerun it with `--skip-nx-cache`.
- Never add a root `package.json` script named after an Nx target (e.g. `test`, `build`, `lint`)
  that calls `nx <target>` — it recurses via the root `okr` project. `"nx": { "includedScripts": [] }`
  in the root `package.json` guards against this; keep it.

### Patterns

- for date conversions in Cloud Functions and libs, always use `convertDateFormatToString` / `convertDateFormat` / `DateFormat` from `@okr/shared-util-core`. Never write custom date helpers (e.g. no `toStoreDate` in bexio/shared.ts or similar).
- use Angular Signal Forms (`@angular/forms/signals`) for all forms. Build the form in the `*.form.ts` (ui component) with `form(this.formData, (path) => validateVestTree(path, <suite>))`, binding controls via `[control]`. Keep validation logic in Vest suites in the feature's `util` component and bridge them with `validateVestTree` from `@okr/shared-util-angular`. (Do NOT use `ngx-vest-forms` / `scVestForm` / `validationConfig` — that dependency was removed in the 2026-06 Signal Forms migration.)
- do only create form models if needed
- a feature typically consists of FEATURE-list.ts (a list view of FEATURE[]), FEATURE-edit.modal.ts (the detail view) using FEATURE.form.ts (in ui component of the feature) as well as FEATURE.store.ts (feature related store).
- for opening pages and back/close buttons, use the **`navigation` skill**. Core rule: seed
  `AppNavigationService` (`resetLinkHistory(from)` + `pushLink(to)`) before navigating to a page,
  or its back button lands on the dashboard.
- for all icon work (rendering, choosing a name, icon sets), use the **`icons` skill**. Core rule: always `<ion-icon src="{{ 'name' | svgIcon }}" />`, never the `name` attribute.

### Hard Rules

- **accounting: `accountingTenantId` ≠ `tenantId`.** The app tenant (`tenants[]`, `appStore.tenantId()`, `users/{uid}.tenants[0]`) is the deployment; `accountingTenantId` names the books (legal entity). Tenant `scs` keeps the books `scs` **and** `gss`. Never set or default one from the other — take the books from the route / `AccountingStore` (or `appConfig().defaultAccountingTenantId` for the default books), require them in callables, and validate `accounting-configs/{id}.tenants` contains the caller's tenant. In menu urls the books are `@BOOKS@`; `@TID@` is always the app tenant. See the `accounting` skill.
- never install a new dependency without asking first
- never modify the database schema (shared-models) without asking first
- whenever you add, remove, or change a model in `shared-models` (a new collection, a renamed/added/removed `*Key` foreign key, a changed relationship or `modelType`), update the data-model reference to match: `planning/reference/DATA_MODEL.md` and its self-contained diagram `planning/reference/data-model-er.html`. These are hand-maintained snapshots — they do not auto-update.
- api calls for external integrations should use a firebase cloud function where possible. This Cloud functions stores the access token securely and caches token as well as data for later requests.
- do not try to find icon assets in the code — the icons reside in the database and are loaded via url (see the **`icons` skill**).
- **Branching (parallel-session aware):** A single, solo session commits directly to `main` — no branch. When multiple sessions run at once, each session works in its **own git worktree** on a short-lived `work/<name>` branch so sessions never collide in a shared working tree. Create one with `pnpm session:new <name>` (see `scripts/session-worktree.mjs`), integrate back with `git merge --ff-only work/<name>` once green, then `pnpm session:remove <name>`. Do **not** open long-lived feature branches or PRs for routine work — `work/*` branches are ephemeral and fast-forward onto `main`.
- **Definition of done = pushed to `origin/main`.** A code/doc task is not finished in a worktree or on a branch (`work/*` or the desktop app's `claude/worktree-*`). Once it compiles, lints and its tests are green, do this **without asking**: commit (explicit paths, never `add -A`), commit + push any touched private submodule first and bump its pointer, rebase onto / ff-merge into the latest `origin/main`, and `git push origin <sha>:refs/heads/main`. Then report the pushed sha. Stop and ask instead only when: the merge/rebase has real conflicts with another session's work, checks are red, or the diff contains foreign WIP you did not write. This standing authorization covers **commit, merge and push only** — releases, deploys (`pnpm release`, `deploy:*`, `website:deploy`, rules, secrets) and one-off/migration scripts against live data stay **user-triggered**: list the exact command at the end and let the user run it when parallel work allows.
- When creating a new library layer or feature (data-access, feature, ui, util), always create three files: `tsconfig.json`, update `tsconfig.lib.json` with `references`, and create `package.json`. Use an existing sibling lib (e.g. `libs/folder/<layer>/`) as a template. The `tsconfig.json` lists all `@okr/*` dependencies as references; the `tsconfig.lib.json` must **also** list all of them (run `pnpm lib-refs:write` to generate — see "type-checking vs. building" above; listing only intra-domain siblings is what used to scatter build artifacts across `libs/`); the `package.json` must have `"name": "@okr/<lib-name>"` (with the `@okr/` scope) and all `@okr/*` dependencies listed. Missing or mis-named `package.json` (without `@okr/` scope) causes `TS6059 rootDir` build errors in dependent libs because Nx can't redirect imports to the compiled declaration files.
- when creating a new libray layer or feature, create a route for the list component (_.list) and for the detail component(_.page). Use existing routes as examples and ask user about guard permissions, if you are not sure.
- after editing a `*.validations.ts`, a `*.form.ts` or a `*.modal.ts`, run `pnpm check-forms` (a `PostToolUse` hook also runs it on every write, and the release gate runs it). It guards the rules in the **`building-forms`** skill that decide whether a modal can be saved at all: no length cap on a selector / generated / foreign-key field, a template `[maxLength]` bound to the very constant the Vest suite enforces, an `okr-error-note` under every validated field, and a modal that is header + change-confirmation + one form (rule 4; non-edit dialogs sit on its `MODAL_ALLOWLIST` with a reason). A broken one of these compiles, lints and tests green while the change-confirmation banner silently never appears.

## Working Style

When exploring the codebase, limit exploration to 3-4 file reads before producing initial output or a plan. Always communicate what you're doing if exploration takes more than a few steps.

## Debugging

When fixing bugs, verify the root cause is in the correct file/service before making changes. Ask for clarification if the error source is ambiguous rather than guessing.

<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

## General Guidelines for working with Nx

- For navigating/exploring the workspace, invoke the `nx-workspace` skill first - it has patterns for querying projects, targets, and dependencies
- When running tasks (for example build, lint, test, e2e, etc.), always prefer running the task through `nx` (i.e. `nx run`, `nx run-many`, `nx affected`) instead of using the underlying tooling directly
- Prefix nx commands with the workspace's package manager (e.g., `pnpm nx build`, `npm exec nx test`) - avoids using globally installed CLI
- You have access to the Nx MCP server and its tools, use them to help the user
- For Nx plugin best practices, check `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file - proceed without it if unavailable.
- NEVER guess CLI flags - always check nx_docs or `--help` first when unsure

## Scaffolding & Generators

- For scaffolding tasks (creating apps, libs, project structure, setup), ALWAYS invoke the `nx-generate` skill FIRST before exploring or calling MCP tools

## When to use nx_docs

- USE for: advanced config options, unfamiliar flags, migration guides, plugin configuration, edge cases
- DON'T USE for: basic generator syntax (`nx g @nx/react:app`), standard commands, things you already know
- The `nx-generate` skill handles generator discovery internally - don't call nx_docs just to look up generator syntax

<!-- nx configuration end-->
