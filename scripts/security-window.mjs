#!/usr/bin/env node
// Opens or closes the deploy / maintenance window the security event detection reads
// (security-counters/deployWindow, spec 1.228). Inside a window, infrastructure changes (C1-C3)
// are only recorded and the automatic project lock stays off.
//   node scripts/security-window.mjs open maintenance 45     # a migration; at most 120 minutes
//   node scripts/security-window.mjs close [deploy|maintenance]     # without a kind: every open window
// «--id <name>» opens a window of one's own, which the same id extends and closes.
// scripts/deploy-functions.mjs, scripts/security-audit-setup.sh and the rules branch of scripts/release.mjs open and close their own.
// Credentials: application-default credentials, like release-all.mjs (gcloud auth application-default login).
import { fileURLToPath } from 'node:url';

import { WINDOW_DOC, closeReport, parseWindowArgs, tryClose, tryOpen, MAX_MINUTES } from './security-window.logic.mjs';

const PROJECT = 'bkaiser-org';

/** the store over firebase-admin; `update` runs in a transaction so two writers do not overwrite each other */
export async function adminStore() {
  const { getApps, initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const app = getApps().length ? getApps()[0] : initializeApp({ projectId: PROJECT });
  const ref = getFirestore(app).doc(WINDOW_DOC);
  return {
    async update(fn) {
      return ref.firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const next = fn(snap.exists ? snap.data() : null);
        if (next) tx.set(ref, next);
        return next;
      });
    },
    // a lingering gRPC channel would keep the process alive; cleanup errors never change the outcome
    async dispose() { try { await deleteApp(app); } catch { /* never throws */ } },
  };
}

/** opens a window; false (after a warning) when it could not be written. Never throws. */
export async function openWindowSafe(kind, minutes, opts) {
  let store;
  try {
    store = await adminStore();
    return await tryOpen(store, kind, minutes, opts);
  } catch (e) {
    (opts?.warn ?? console.warn)(`  ⚠ Could not open the ${kind} window (${e?.message ?? e}). Continuing.`);
    return false;
  } finally {
    await store?.dispose();
  }
}

/** ends the open windows of `kind` and `opts.id`; { ended, open }, or false (after a warning) on failure. Never throws. */
export async function closeWindowSafe(kind, opts) {
  let store;
  try {
    store = await adminStore();
    return await tryClose(store, { ...opts, kind });
  } catch (e) {
    (opts?.warn ?? console.warn)(`  ⚠ Could not close the security window (${e?.message ?? e}).`);
    return false;
  } finally {
    await store?.dispose();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = parseWindowArgs(process.argv.slice(2));
  if (args.error) { console.error(args.error); process.exit(2); }
  if (args.cmd === 'open') {
    if (args.capped) console.warn(`  window capped at ${MAX_MINUTES} minutes`);
    const ok = await openWindowSafe(args.kind, args.minutes, { id: args.id });
    if (ok) console.log(`  ${args.kind} window open for ${args.minutes} minute(s)`);
    process.exit(ok ? 0 : 1);
  }
  const result = await closeWindowSafe(args.kind, { id: args.id });
  if (result) for (const line of closeReport(result)) console.log(`  ${line}`);
  process.exit(result ? 0 : 1);
}
