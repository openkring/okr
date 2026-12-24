/**
 * Sets the version of the shared Datenschutzerklärung. Run it after every change of the text, so these stay in sync:
 *   1. the line «Stand dieser Version: …» in chapter 18 (`sections/privacy18changes`, plus tenant copies)
 *   2. `app-config/{tenant}.privacyPolicyVersion` = YYYY-MM of the date — only with --ask-members, because a
 *      new value asks EVERY member of every tenant to confirm the statement again
 *
 * Usage:
 *   node scripts/set-privacy-version.mjs 2.1.0 2026-12-24                          # dry run (default)
 *   node scripts/set-privacy-version.mjs 2.1.0 2026-12-24 --apply                  # chapter 18
 *   node scripts/set-privacy-version.mjs 2.1.0 2026-12-24 --ask-members --apply    # chapter 18 + app configs
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { SECTION_ID, parseArgs, planConfig, planSection, versionTexts } from './set-privacy-version.logic.mjs';

const cli = parseArgs(process.argv.slice(2));
if (cli.error) {
  console.error(cli.error);
  process.exit(1);
}
const { apply, askMembers } = cli;
const { line, policyVersion } = versionTexts(cli.version, cli.date);

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

/** Plans one document and, if `write`, updates it in the same transaction. */
async function run(ref, plan, patch, write) {
  const p = await db.runTransaction(async (tx) => {
    const res = plan((await tx.get(ref)).data());
    if (write && res.action === 'update') tx.update(ref, patch(res));
    return res;
  });
  return `[${p.action === 'update' && apply && !write ? 'NOT WRITTEN' : p.action.toUpperCase()}] ${ref.path} — ${p.reason}`;
}

const copies = await db.collection('sections').where('name', '==', SECTION_ID).get();
for (const id of new Set([SECTION_ID, ...copies.docs.map((d) => d.id)])) {
  console.log(await run(db.collection('sections').doc(id), (d) => planSection(d, line), (p) => ({ 'properties.blocks': p.blocks }), apply));
}

console.log(`\nprivacyPolicyVersion${askMembers ? '' : ' (only written with --ask-members)'}:`);
for (const { ref } of (await db.collection('app-config').select().get()).docs) {
  console.log(await run(ref, (d) => planConfig(d, policyVersion), () => ({ privacyPolicyVersion: policyVersion }), apply && askMembers));
}
