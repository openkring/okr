#!/usr/bin/env node
// Switches the step-up check on or off (security-counters/stepUp, spec 1.228 Plan F).
//   pnpm security:step-up status
//   pnpm security:step-up on [--dry-run]     # a stale sign-in is refused with «reauth-required»
//   pnpm security:step-up off [--dry-run]    # a stale sign-in is only logged
// Credentials: application-default credentials (gcloud auth application-default login).
import { fileURLToPath } from 'node:url';

import { STEP_UP_DOC, parseStepUpArgs, runStepUp } from './security-step-up.logic.mjs';

const PROJECT = 'bkaiser-org';

async function adminStore() {
  const { getApps, initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const app = getApps().length ? getApps()[0] : initializeApp({ projectId: PROJECT });
  const ref = getFirestore(app).doc(STEP_UP_DOC);
  return {
    async read() { const snap = await ref.get(); return snap.exists ? snap.data() : null; },
    async write(doc) { await ref.set(doc); },
    async dispose() { try { await deleteApp(app); } catch { /* never throws */ } },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = parseStepUpArgs(process.argv.slice(2));
  if (args.error) { console.error(args.error); process.exit(2); }
  let store;
  try {
    store = await adminStore();
    console.log(`  ${(await runStepUp(store, args)).message}`);
  } catch (e) {
    console.error(`  ⚠ ${e?.message ?? e}`);
    process.exitCode = 1;
  } finally {
    await store?.dispose();
  }
}
