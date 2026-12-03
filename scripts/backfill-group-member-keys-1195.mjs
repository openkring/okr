/**
 * ONE-TIME BACKFILL (spec 1.195 §4.3, §8) — sets `memberKeys` on every `groups` doc: the exact-case
 * `memberKey`s of the group's active person memberships (not archived, orgModelType 'group',
 * memberModelType 'person', no dateOfExit or dateOfExit >= today) that share a tenant with the
 * group, empty and duplicate keys dropped, sorted.
 *
 * WHY: firestore.rules grant list access to callers whose person key is in `groups/{key}.memberKeys`.
 * The `groupMemberKeys` handler of `onMembershipDocWritten` plus the nightly
 * `groupMemberKeysReconcile` job keep it current from now on; this script covers every group before
 * the rules go live (rules before backfill would deny every member). Keep the logic in step with
 * apps/functions/src/group/group-member-keys.ts and isActiveGroupMembership
 * (libs/project/task/util/src/lib/task-query.util.ts).
 *
 * Idempotent; only `memberKeys` is written (update(), never set()). Dry run by default.
 * Prints one line per group: UPDATE (with old → new count) or SKIP (already in sync).
 *
 * Usage:
 *   node scripts/backfill-group-member-keys-1195.mjs           # dry run
 *   node scripts/backfill-group-member-keys-1195.mjs --apply   # write
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { format } from 'date-fns';

const apply = process.argv.includes('--apply');
const BATCH_SIZE = 400;

/**
 * Today as StoreDate (yyyyMMdd) on the local clock — the same semantics as
 * getTodayStr(DateFormat.StoreDate) in @okr/shared-util-core (date-fns format of new Date()), which
 * the Cloud Functions use. A .mjs script cannot import the TS lib, so it calls date-fns directly.
 */
function todayStoreDate() {
  return format(new Date(), 'yyyyMMdd');
}

/** True when the membership shares at least one tenant with the group; missing tenants never match. */
function sharesTenant(membershipTenants, groupTenants) {
  if (!Array.isArray(membershipTenants) || !Array.isArray(groupTenants)) return false;
  return membershipTenants.some((t) => typeof t === 'string' && t !== '' && groupTenants.includes(t));
}

function isActiveGroupMembership(m, today) {
  if (m.isArchived || m.orgModelType !== 'group' || m.memberModelType !== 'person') return false;
  const exit = m.dateOfExit ?? '';
  return exit === '' || exit >= today;
}

function groupMemberKeys(memberships, today, groupTenants) {
  const keys = new Set();
  for (const m of memberships) {
    const key = m.memberKey;
    if (typeof key !== 'string' || key === '') continue;
    if (!sharesTenant(m.tenants, groupTenants)) continue;
    if (isActiveGroupMembership(m, today)) keys.add(key);
  }
  return [...keys].sort();
}

function needsUpdate(before, next) {
  const current = before ?? [];
  return current.length !== next.length || current.some((key, i) => key !== next[i]);
}

async function main() {
  if (!getApps().length) initializeApp();
  const db = getFirestore();
  const today = todayStoreDate();

  const groups = await db.collection('groups').get();
  // one read of all group memberships instead of one query per group
  const memberships = await db.collection('memberships').where('orgModelType', '==', 'group').get();
  const byGroup = new Map();
  for (const doc of memberships.docs) {
    const m = doc.data();
    if (typeof m.orgKey !== 'string' || m.orgKey === '') continue;
    if (!byGroup.has(m.orgKey)) byGroup.set(m.orgKey, []);
    byGroup.get(m.orgKey).push(m);
  }
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — groups.memberKeys · today ${today} · ${groups.size} groups · ${memberships.size} group memberships\n`);

  const todo = [];
  for (const doc of groups.docs) {
    const current = doc.get('memberKeys');
    const next = groupMemberKeys(byGroup.get(doc.id) ?? [], today, doc.get('tenants'));
    if (needsUpdate(current, next)) {
      todo.push({ ref: doc.ref, next });
      console.log(`  UPDATE ${doc.id} (${current === undefined ? 'absent' : current.length} → ${next.length})`);
    } else {
      console.log(`  SKIP   ${doc.id} (${next.length})`);
    }
  }
  console.log(`\n  to change: ${todo.length} · already in sync: ${groups.size - todo.length}`);

  if (apply) {
    for (let i = 0; i < todo.length; i += BATCH_SIZE) {
      const batch = db.batch();
      todo.slice(i, i + BATCH_SIZE).forEach(({ ref, next }) => batch.update(ref, { memberKeys: next }));
      await batch.commit();
      console.log(`  committed ${Math.min(i + BATCH_SIZE, todo.length)}/${todo.length}`);
    }
    console.log(`\nchanged: ${todo.length}`);
  } else {
    console.log('\nRe-run with --apply to write.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
