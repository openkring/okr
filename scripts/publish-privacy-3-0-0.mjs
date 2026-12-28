/**
 * ONE-TIME: publishes version 3.0.0 of the shared Datenschutzerklärung (draft and decisions:
 * planning/reference/2026-12-08-datenschutzerklaerung-revision.md). One batch, all or nothing:
 *   1. the 21 shared sections `privacy…`, plus tenant copies of them, get the text of privacy-3-0-0/text.md
 *   2. `sections/<tenant>_privacy_operator` is created per tenant: who is responsible (OPERATORS in the logic file)
 *   3. `pages/privacy` lists `@TID@_privacy_operator` instead of `privacy_operator`
 *   4. `app-config/{tenant}.privacyPolicyVersion` = YYYY-MM of the date: EVERY member is asked to confirm again
 * The old documents are saved to a file before anything is written.
 *
 * Usage:
 *   node scripts/publish-privacy-3-0-0.mjs 2026-12-28            # dry run (default)
 *   node scripts/publish-privacy-3-0-0.mjs 2026-12-28 --apply
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { OPERATORS, PAGE_ID, missingOperators, parseChapters, planOperator, planPage, planSection } from './publish-privacy-3-0-0.logic.mjs';
import { parseArgs, planConfig, versionTexts } from './set-privacy-version.logic.mjs';

const cli = parseArgs(['3.0.0', ...process.argv.slice(2)]);
if (cli.error) {
  console.error(cli.error.replace('Second argument', 'First argument'));
  process.exit(1);
}
const here = dirname(fileURLToPath(import.meta.url));
const { policyVersion } = versionTexts(cli.version, cli.date);
const chapters = parseChapters(readFileSync(join(here, 'privacy-3-0-0/text.md'), 'utf8'), cli.date.split('-').reverse().join('.'));

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
console.log(cli.apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

const sections = db.collection('sections');
const plans = [];
const add = (snap, plan) => plans.push({ snap, ...plan });

for (const [key, html] of chapters) {
  const copies = await sections.where('name', '==', key).get();
  for (const id of new Set([key, ...copies.docs.map((d) => d.id)])) {
    const snap = await sections.doc(id).get();
    add(snap, planSection(snap.data(), html));
  }
}
const template = (await sections.doc('privacy03operator').get()).data();
for (const [tenantId, operator] of Object.entries(OPERATORS)) {
  const snap = await sections.doc(`${tenantId}_privacy_operator`).get();
  add(snap, planOperator(snap.data(), template, tenantId, operator));
}
const page = await db.collection('pages').doc(PAGE_ID).get();
add(page, planPage(page.data()));
for (const tenantId of missingOperators(page.data())) add(page, { action: 'error', reason: `no operator defined for tenant ${tenantId}` });
for (const snap of (await db.collection('app-config').get()).docs) {
  const plan = planConfig(snap.data(), policyVersion);
  add(snap, { ...plan, patch: { privacyPolicyVersion: policyVersion } });
}

for (const p of plans) console.log(`[${p.action.toUpperCase()}] ${p.snap.ref.path} — ${p.reason}`);
if (plans.some((p) => p.action === 'error')) {
  console.error('\nNothing written: fix the errors above first.');
  process.exit(1);
}
const writes = plans.filter((p) => p.action === 'update' || p.action === 'create');
console.log(`\n${writes.length} documents to write.`);

if (cli.apply && writes.length) {
  const dir = join(here, '../dist/privacy-3-0-0');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `before-${Date.now()}.json`);
  // app-config is saved with the changed field only: the rest is not touched and does not belong in a file.
  const old = ({ ref, data }) => (ref.parent.id === 'app-config' ? { privacyPolicyVersion: data?.privacyPolicyVersion } : (data ?? null));
  writeFileSync(file, JSON.stringify(Object.fromEntries(writes.map((p) => [p.snap.ref.path, old({ ref: p.snap.ref, data: p.snap.data() })])), null, 2));
  console.log(`Old documents saved: ${file}`);

  const batch = db.batch();
  for (const p of writes) {
    // The precondition refuses the whole batch if somebody edited a document since it was read.
    if (p.action === 'create') batch.create(p.snap.ref, p.patch);
    else batch.update(p.snap.ref, p.patch, { lastUpdateTime: p.snap.updateTime });
  }
  await batch.commit();
  console.log('Done. Re-run without --apply: every line must read SKIP.');
}
