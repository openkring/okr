/**
 * Demo content and settings for the App Store review of the Kring portal (TOC 1.179, submission pack §5).
 * Only the demo tenants `okr` and `kring`.
 *
 * Per tenant: two invented persons, one group with a chat, its calendar with 12 future events, one task,
 * and in app-config: listedInPortal = true, accountDeletion = 'request', AI blocks off (E2–E4).
 *
 * Usage:
 *   node scripts/seed-appstore-review-1179.mjs                  # dry run (default)
 *   node scripts/seed-appstore-review-1179.mjs --tenant=okr     # one tenant only
 *   node scripts/seed-appstore-review-1179.mjs --apply          # perform the writes
 *
 * Creates NO login. It writes group memberships only: a membership in the organisation itself would open an
 * account (functions auth/account-sync.ts). Writing the group memberships opens the group's chat room and a
 * chat account per demo person (onMembershipDocWritten). A re-run changes nothing except dates already past.
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import { buildDocs, parseArgs, planConfig, planDoc } from './seed-appstore-review-1179.logic.mjs';

const cli = parseArgs(process.argv.slice(2));
if (cli.error) {
  console.error(cli.error);
  process.exit(1);
}

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
// yyyyMMdd in local time, as getTodayStr(DateFormat.StoreDate) writes it
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(new Date()).replaceAll('-', '');
console.log(cli.apply ? 'APPLY MODE' : 'DRY RUN (no writes) — pass --apply to write.');

for (const tenant of cli.tenants) {
  console.log(`\n== ${tenant}`);
  const docs = buildDocs(tenant, today);
  const snaps = await db.getAll(...docs.map((d) => db.doc(d.path)));
  const plans = docs.map((d, i) => planDoc(d, snaps[i].exists ? snaps[i].data() : undefined, today));
  const config = planConfig(tenant, (await db.doc(`app-config/${tenant}`).get()).data());

  for (const p of plans) console.log(`[${p.action.toUpperCase()}] ${p.path}${p.reason ? ` — ${p.reason}` : ` — ${p.data.name ?? p.data.label ?? `${p.data.firstName ?? p.data.memberName1} ${p.data.lastName ?? p.data.memberName2}`}${p.data.startDate ? ` ${p.data.startDate}` : ''}`}`);
  console.log(`[${config.action.toUpperCase()}] ${config.path} — ${config.reason || `set ${JSON.stringify(config.set)}, remove blocks ${JSON.stringify(config.removeBlocks)}`}`);

  if (plans.some((p) => p.action === 'warn') || config.action === 'warn') {
    console.log(`${tenant}: WARN above — nothing written for this tenant.`);
    process.exitCode = 1;
    continue;
  }
  if (!cli.apply) continue;

  // In order and one by one: the group must exist before the memberships that open its chat room.
  for (const p of plans) {
    if (p.action === 'create') await db.doc(p.path).create(p.data);
    if (p.action === 'update') await db.doc(p.path).update(p.patch);
  }
  if (config.action === 'config') {
    const patch = { ...config.set };
    if (config.removeBlocks.length) patch.enabledFeatures = FieldValue.arrayRemove(...config.removeBlocks);
    await db.doc(config.path).update(patch);
  }
  console.log(`${tenant}: written.`);
}
console.log('\nDone.');
