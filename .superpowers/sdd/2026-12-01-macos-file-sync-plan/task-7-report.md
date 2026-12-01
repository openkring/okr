# Task 7 report: local adapter

## Implemented
`apps/file-sync/src/local/`: `ignore.ts` (isIgnored, STATE_DIR), `debounce.ts` (StableFileQueue, STABLE_MS=5000), `macos.ts` (osascript Trash/notify, argv only), `local-adapter.ts` (createLocalAdapter, hashFile, PathOutsideRootError), specs for all but macos (covered via adapter spec).

## TDD
RED: `pnpm nx test file-sync` -> `Cannot find module './debounce'` / `'./ignore'` (2 suites failed). A later first adapter run showed 5 failures (containment threw synchronously instead of rejecting); fixed by making moveToTrash async.
GREEN: 8 files, 101 tests passed; `tsc --noEmit` app + spec tsconfigs clean; `nx lint file-sync` and `nx build file-sync` pass.
Note: nx needed `.nxignore` entries for the two `_producer` dirs (known issue); applied temporarily and reverted, not committed.

## Manual check (scratchpad throwaway only)
- notify: osascript exit 0 (no visible banner could be confirmed from a headless shell).
- moveToTrash: file `throwaway "test".txt` (quote in name) disappeared from the throwaway dir; Finder reported it in .Trash. ~/.Trash cannot be listed from this sandbox.
- FINDING: the brief's script (`delete (POSIX file (item 1 of argv))` inside the Finder tell) fails with Finder error -1728. Also `target` is a reserved word. Working form (path still a separate argv item): `set theFile to POSIX file (item 1 of argv)` then `tell application "Finder" to delete theFile`. Spec asserts it.

## Design notes / concerns
- Debounce: "stable" = size+mtime unchanged since the last observation for >= stableMs AND mtime at least stableMs old. touch() on an already-queued path does not reset the timer (the brief's t=0,1,2 s then 6 s case requires this); changes are detected by stat comparison at each takeStable() poll, so the engine must poll more often than 5 s (e.g. each second). Ignored paths are dropped in touch().
- Containment: lexical check, then realpath of deepest existing ancestor vs realpath(root); applies to moveToTrash and setReadOnly (a symlink inside the root pointing out is refused too). scan() uses lstat, skips symlinks and lists them via `skippedSymlinks()` (extra method).
- scan() is sequential, hashes streamed. Folders have hash '' and size 0.
- watch() filters ignored paths; not unit-tested (fs.watch recursive).

## Exported interfaces
`isIgnored(rel): boolean`; `STATE_DIR`; `class StableFileQueue(stableMs, stat, now){touch, takeStable}`; `STABLE_MS`; `interface LocalAdapter {scan, skippedSymlinks, watch, rootExists, freeBytes, moveToTrash, setReadOnly, notify}`; `createLocalAdapter({tenantRoot, osascript?})`; `hashFile(abs)`; `PathOutsideRootError(relPath)`; `osascriptArgs`, `moveToTrash`, `notify`, `runOsascript`.

## Fix round 1
- I1: `contain()` refuses the root itself and any `isIgnored` path (`''`, `.`, `a/..`, `.file-sync`, `.file-sync/state.json`, `.FILE-SYNC`) with PathOutsideRootError, for moveToTrash and setReadOnly.
- I2: scan() skips per-entry failures; ENOENT silently, others collected in new `unreadable()` (doc: present-but-unknown, never deleted); root failure still rejects. Tests: chmod 000 dir and file, vanishing file, missing root.
- I3: moveToTrash lstat-first, silent on ENOENT; osascript `timeout: 30_000`; `OsascriptError`/`TrashFailedError` carry trimmed stderr (timeout reported as "timeout"). Tests with fake runner incl. directory.
- Security: isIgnored compares NFC + lower-case; tests for `.FILE-SYNC`, `.ds_store`, `~$X`, `*.TMP`, NFD names.
- Minor 1: `--` before positional argv (verified item 1 stays `-T` for a dash-leading arg; real Trash re-run OK). Minor 2: watch(onChange, onError?) forwards watcher 'error' and a synchronous throw. Minor 5: effective mtime = min(mtime, first-touch time), so a future mtime is stable after stableMs. Tests added.
- Checks: 126 tests pass, tsc app+spec clean, lint+build pass.
