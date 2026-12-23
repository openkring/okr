# Firestore + Storage security-rules tests

Emulator-based tests for [`firestore.rules`](../firestore.rules),
[`storage.rules`](../storage.rules) and
[`storage-private.rules`](../storage-private.rules):

- **`rules.test.py`** (Firestore) — tenant isolation, role-escalation blocking,
  ownership, the public-read carve-outs, and — critically — that the app's
  `getSystemQuery` list shape (`where('tenants','array-contains', tenantId)`) is
  permitted while unfiltered and cross-tenant queries are denied.
- **`storage.test.py`** (Storage + Firestore) — tenant isolation across the three
  storage prefixes (`tenant/`, `tenants/`, bare `{tenantId}/.../documents/`), the
  public `logo/` assets, function-owned `generated-docs/` (`write:false`), the
  size-gated write path, and default-deny. The rules read the caller's user doc
  via `firestore.get`, so both emulators run together.
- **`storage-private.test.py`** (Storage + Firestore) — the private bucket: no
  client read, update or delete; the album-video create path with its tenant,
  `section`/room-less `folder`, `renderings/` and extension gates; default-deny.
  Overwrites are not testable here: the emulator evaluates every upload as a
  create, while production evaluates an overwrite as an update.

## Run

```sh
./firestore-rules-tests/run.sh
```

This wraps `firebase emulators:exec`, which loads the rules, starts the
emulators, runs the tests, and tears everything down — one pass for Firestore
and one per storage bucket. Exit code is non-zero if any case fails.

`firebase.json` lists storage per bucket, which the Storage emulator rejects
("Must supply 'target'") and which it could not honour anyway: it applies one
ruleset to every bucket. `run.sh` therefore writes a temporary copy of
`firebase.json` with storage collapsed to one rules file per pass.

The emulators load `dist/rules/firestore.rules`, the stripped form of
[`firestore.rules`](../firestore.rules) that is also what gets deployed: no
comments, no indentation, same line numbers (Firebase refuses a source above
256 KB). `run.sh` and the `pnpm rules:*` scripts build it first. When you call
`firebase emulators:*` yourself, run `pnpm rules:build` before it, or you test
an old copy. `firebase deploy` builds it in the `predeploy` hook.

Requirements: the Firebase CLI (`npx firebase`), a JDK 25 or newer (for the emulator), and
`python3` (standard library only — no extra packages).

## How it works

- The Firestore emulator does **not** verify JWT signatures, so authenticated
  callers are simulated with unsigned tokens (`jwt(uid)` in `rules.test.py`).
- Seeding uses the emulator super-user (`Authorization: Bearer owner`), which
  bypasses rules.
- Each case asserts an HTTP status: `200/201` (or `404` on GET = allowed but
  absent) means the rule allowed the operation; `403` means denied.

## When to update

Add a case whenever you add or change a collection rule. If you add a new
collection to `firestore.rules`, add at least a same-tenant allow and a
cross-tenant deny case. Keep this green before `firebase deploy --only firestore:rules`.

> Note: tests run against a project id (default `bkaiser-org`, override with
> `RULES_TEST_PROJECT`) but only ever touch the local emulator — no production
> data is read or written.
