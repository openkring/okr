#!/usr/bin/env node
/**
 * Removes persons from ONE tenant, with their addresses, memberships and other relationships.
 * Follows the deleting-models rule: a document shared with another tenant only loses this tenant,
 * any other one is archived (isArchived: true). Nothing is deleted permanently by this script.
 *
 * Archiving the active club membership makes the cloud function close the login: it deletes
 * users/{uid}, ends the group memberships and opens the exit task of the treasurer.
 *
 * Dry run by default; --write applies it and first saves the old field values to --backup=<file>.
 *   node scripts/remove-persons-from-tenant.mjs --tenant=scs --persons=<okey>,<okey> [--write --backup=<file>]
 * Requires: gcloud auth application-default login
 */
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { existsSync, writeFileSync } from 'node:fs';

const flag = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? '';
const tenant = flag('tenant');
const keys = flag('persons').split(',').filter(Boolean);
const write = process.argv.includes('--write');
const backup = flag('backup');
if (!tenant || keys.length === 0) throw new Error('--tenant and --persons are required');
if (write && (!backup || existsSync(backup))) throw new Error('--write needs --backup=<new file>');

initializeApp({ credential: applicationDefault(), projectId: 'bkaiser-org' });
const db = getFirestore();

/** Same rule as getDeletePatch in @okr/shared-util-core. */
function deletePatch(tenants = []) {
  if (tenants.includes('system')) return undefined;
  const rest = tenants.filter((t) => t !== tenant);
  return rest.length > 0 ? { tenants: rest } : { isArchived: true };
}

/** [collection, field holding the person, value prefix] in the order they are written; persons come last. */
const RELATIONS = [
  ['memberships', 'memberKey', ''],
  ['invitations', 'inviteeKey', ''],
  ['personal-rels', 'subjectKey', ''],
  ['personal-rels', 'objectKey', ''],
  ['workrels', 'subjectKey', ''],
  ['workrels', 'objectKey', ''],
  ['ownerships', 'ownerKey', ''],
  ['addresses', 'parentKey', 'person.'],
];

const plan = new Map(); // path -> { ref, patch, before }
function add(doc, patch) {
  // an archived document shared with another tenant still has to lose this tenant
  if (!patch || plan.has(doc.ref.path) || (patch.isArchived && doc.get('isArchived') === true)) return;
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, doc.get(k) ?? null]));
  plan.set(doc.ref.path, { ref: doc.ref, patch, before });
}
const inTenant = (doc) => (doc.get('tenants') ?? []).includes(tenant);

for (const key of keys) {
  const person = await db.doc(`persons/${key}`).get();
  if (!person.exists || !inTenant(person)) throw new Error(`persons/${key} is not in tenant ${tenant}`);
  console.log(`\n${person.get('firstName')} ${person.get('lastName')} (${key})`);
  const from = plan.size;
  for (const [collection, field, prefix] of RELATIONS) {
    const found = await db.collection(collection).where(field, '==', prefix + key).get();
    for (const doc of found.docs) if (inTenant(doc)) add(doc, deletePatch(doc.get('tenants')));
  }
  for (const id of [`person.${key}`, `${tenant}.person.${key}`]) {
    const avatar = await db.doc(`avatars/${id}`).get();
    if (avatar.exists && inTenant(avatar)) add(avatar, deletePatch(avatar.get('tenants')));
  }
  const groups = await db.collection('groups').where('tenants', 'array-contains', tenant).get();
  for (const doc of groups.docs) {
    const admins = doc.get('admins') ?? [];
    const rest = admins.filter((a) => a.key !== key);
    if (rest.length < admins.length) add(doc, { admins: rest });
  }
  add(person, deletePatch(person.get('tenants')));
  for (const [path, { patch }] of [...plan].slice(from)) {
    console.log(`  ${path}  ${patch.admins ? `admins -> ${patch.admins.length} left` : JSON.stringify(patch)}`);
  }
}

console.log(`\n${plan.size} documents`);
if (!write) {
  console.log('Dry run, nothing written.');
} else {
  writeFileSync(backup, JSON.stringify([...plan].map(([path, { before }]) => ({ path, before })), null, 2), { flag: 'wx', mode: 0o600 });
  const batch = db.batch();
  for (const { ref, patch } of plan.values()) batch.update(ref, patch);
  await batch.commit();
  console.log(`Written. Old values: ${backup}`);
}
