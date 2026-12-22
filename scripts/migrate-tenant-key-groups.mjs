/**
 * ONE-OFF — moves a tenant's club-chat room from its org group (group keyed by the tenant id, e.g. `scs`)
 * onto the hidden group `<tenant>_all`, then retires the old group (plan 2.174, task 7;
 * design planning/specs/2026-12-22-tenant-key-groups-design.md §7).
 *
 * The room is never created, never deleted and never re-synced: `<tenant>_all` takes over the existing
 * `matrixRoomId`, so history and members stay. Planning is pure and unit-tested in
 * migrate-tenant-key-groups.logic.ts; this file only reads, prints the plan and applies it.
 *
 * ORDER PER TENANT (do not reorder — the plan pins it):
 *   1. create group `<t>_all` carrying the old group's `matrixRoomId` (or, when `<t>_all` already exists without a
 *      room, link it: partial update of `matrixRoomId` + `hasChat`)
 *   2. move the alias: add `#group_<t>_all:<host>`, then delete `#group_<t>:<host>`
 *   3. unlink the old group: `matrixRoomId: ''`, `hasChat: false`
 *      (+ calendars owned by `group.<t>` move to `org.<t>`)
 *   4. end the old group's memberships (dateOfExit = today)
 *   5. archive the old group (`isArchived: true`)
 * A group DOCUMENT is never deleted: the delete trigger purges the room. Step 3 must precede step 5, because
 * the chatCleanup trigger clears the room's tenant marker on archive from `after?.matrixRoomId ||
 * before?.matrixRoomId` — with the id already cleared it finds nothing to clear. The runner re-reads the old
 * group right before step 5 and refuses to archive while a room id is still on it.
 *
 * STOPS A TENANT (nothing is written) when
 *   - the plan has a blocker (`<t>_all` archived or holding another room, the new alias pointing elsewhere), or
 *   - some Synapse room is named EXACTLY like the old key (e.g. `scs`): `resolveGroupRoom`'s legacy name search
 *     would then resolve the old, unlinked group to that room again. Rename that room by hand first. The check
 *     includes the moved room itself.
 *
 * Idempotent: every step is planned only while its effect is missing, so a re-run after a partial success
 * continues where it stopped, and a finished tenant prints only the inventory.
 *
 * PREREQUISITES
 *   gcloud auth login                 # reads the MATRIX_ADMIN_TOKEN secret
 *   Application Default Credentials for project bkaiser-org (gcloud auth application-default login)
 *   A Firestore export (owner) before the first --write.
 *
 * USAGE (one tenant per run; scs, elab, p13)
 *   node scripts/migrate-tenant-key-groups.mjs --tenant=scs            # dry run, read only
 *   node scripts/migrate-tenant-key-groups.mjs --tenant=scs --write    # apply
 *
 * The planning logic is TypeScript; it is bundled with esbuild into dist/scripts/ on every start.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOGIC_OUT = resolve(ROOT, 'dist/scripts/migrate-tenant-key-groups.logic.mjs');
await build({
  entryPoints: [resolve(ROOT, 'scripts/migrate-tenant-key-groups.logic.ts')],
  outfile: LOGIC_OUT, bundle: true, platform: 'node', format: 'esm', packages: 'external',
  tsconfig: resolve(ROOT, 'tsconfig.base.json'), logLevel: 'error',
});
const { planTenantKeyGroupMigration, roomsNamedExactly } = await import(pathToFileURL(LOGIC_OUT).href);

const ARGS = process.argv.slice(2);
const value = (name) => ARGS.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const WRITE = ARGS.includes('--write');
const tenantId = value('tenant')?.trim();
if (!tenantId) {
  console.error('Missing --tenant=<id> (one of scs, elab, p13). See the header of this file for usage.');
  process.exit(1);
}

const HOMESERVER = process.env.MATRIX_HOMESERVER || 'https://matrix.bkchat.etke.host';
const SERVER_NAME = new URL(HOMESERVER).hostname.replace('matrix.', '');
// local (Europe/Zurich) calendar day, as the app's StoreDate
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date()).replaceAll('-', '');

const token = execFileSync('gcloud',
  ['secrets', 'versions', 'access', 'latest', '--secret=MATRIX_ADMIN_TOKEN', '--project=bkaiser-org'],
  { encoding: 'utf8' },
).trim();
const authHeader = { Authorization: `Bearer ${token}` };

async function matrix(path, init = {}, { allow404 = false } = {}) {
  const resp = await fetch(`${HOMESERVER}${path}`, {
    ...init,
    headers: { ...authHeader, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = await resp.text();
  if (resp.status === 404 && allow404) return undefined;
  if (!resp.ok) throw new Error(`${init.method ?? 'GET'} ${path} → ${resp.status}: ${body}`);
  return body ? JSON.parse(body) : {};
}
const aliasPath = (alias) => `/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`;
const resolveAlias = async (alias) => (await matrix(aliasPath(alias), {}, { allow404: true }))?.room_id;

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

// ------------------------------------------------------------------------------------------ read state
const docOf = async (collection, id) => {
  const snap = await db.collection(collection).doc(id).get();
  return snap.exists ? { okey: snap.id, ...snap.data() } : undefined;
};
const allKey = `${tenantId}_all`;
const orgGroup = await docOf('groups', tenantId);
const hiddenGroup = await docOf('groups', allKey);
const supportGroup = await docOf('groups', `${tenantId}_support`);

const calendarDocs = new Map();
const own = await docOf('calendars', tenantId);
if (own) calendarDocs.set(own.okey, own);
for (const snap of (await db.collection('calendars').where('owner', '==', `group.${tenantId}`).get()).docs) {
  calendarDocs.set(snap.id, { okey: snap.id, ...snap.data() });
}
const membershipSnap = await db.collection('memberships')
  .where('orgKey', '==', tenantId).where('orgModelType', '==', 'group').where('memberModelType', '==', 'person').get();
const pages = (await Promise.all([`${tenantId}_content`, `${tenantId}_chat`].map(id => docOf('pages', id)))).filter(Boolean);
const sections = (await Promise.all([`g-${tenantId}`].map(id => docOf('sections', id)))).filter(Boolean);
const menuItems = (await db.collection('menuItems').where('tenants', 'array-contains', tenantId).get()).docs
  .map(d => ({ okey: d.id, name: d.data().name, url: d.data().url }))
  .filter(m => String(m.url ?? '').includes('/group-view/'));
const albumSections = (await db.collection('sections').where('tenants', 'array-contains', tenantId).where('type', '==', 'album').get()).docs
  .filter(d => JSON.stringify(d.data()).includes(`a_${tenantId}`))
  .map(d => ({ okey: d.id, name: d.data().name }));

// ------------------------------------------------------------------------------------------ read Matrix
const roomId = (orgGroup?.matrixRoomId || hiddenGroup?.matrixRoomId || '').trim();
let roomName;
if (roomId) {
  roomName = (await matrix(`/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}`, {}, { allow404: true }))?.name;
}
const aliases = roomId
  ? { all: await resolveAlias(`#group_${allKey}:${SERVER_NAME}`), old: await resolveAlias(`#group_${tenantId}:${SERVER_NAME}`) }
  : undefined;

const plan = planTenantKeyGroupMigration({
  tenantId, serverName: SERVER_NAME, today: TODAY,
  orgGroup: orgGroup && { okey: orgGroup.okey, name: orgGroup.name ?? tenantId, matrixRoomId: orgGroup.matrixRoomId, hasChat: orgGroup.hasChat, isArchived: orgGroup.isArchived, postPolicy: orgGroup.postPolicy, notifyType: orgGroup.notifyType },
  hiddenGroup: hiddenGroup && { okey: hiddenGroup.okey, matrixRoomId: hiddenGroup.matrixRoomId, isArchived: hiddenGroup.isArchived, postPolicy: hiddenGroup.postPolicy, notifyType: hiddenGroup.notifyType },
  supportGroup: supportGroup && { okey: supportGroup.okey, name: supportGroup.name, chatMode: supportGroup.chatMode, isArchived: supportGroup.isArchived },
  aliases, roomName,
  calendars: [...calendarDocs.values()].map(c => ({ okey: c.okey, owner: c.owner ?? '' })),
  memberships: membershipSnap.docs.map(d => ({ okey: d.id, memberKey: d.data().memberKey, dateOfExit: d.data().dateOfExit, isArchived: d.data().isArchived, relLog: d.data().relLog })),
  pages, sections, menuItems, albumSections,
});

// ------------------------------------------------------------------------------------------ print the plan
const describe = (s) => {
  switch (s.kind) {
    case 'createHiddenGroup': return `1. create group ${s.groupKey} «${s.doc.name}» (room ${s.doc.matrixRoomId || 'none'}, postPolicy ${s.doc.postPolicy}, notifyType ${s.doc.notifyType})`;
    case 'updateHiddenGroup': return `1. link existing group ${s.groupKey} to room ${s.matrixRoomId} (matrixRoomId, hasChat true, postPolicy ${s.postPolicy}, notifyType ${s.notifyType})`;
    case 'moveAlias': return `2. alias on ${s.roomId}: ${s.add ? `add ${s.add}` : 'new alias already set'}${s.remove ? `, delete ${s.remove}` : ''}`;
    case 'unlinkOldGroup': return `3. unlink group ${s.groupKey}: matrixRoomId '', hasChat false`;
    case 'setCalendarOwner': return `3. calendar ${s.calendarKey}: owner → ${s.owner}`;
    case 'endMembership': return `4. end membership ${s.membershipKey} (person ${s.memberKey}), dateOfExit ${s.dateOfExit}, relLog +${s.dateOfExit}:X, relIsLast true`;
    case 'archiveGroup': return `5. archive group ${s.groupKey} (isArchived true; the document is kept)`;
    case 'setSupportAsk': return `6. support group ${s.groupKey}: chatMode → ask (the chatMode trigger then removes everyone but its members and admins from the old room)`;
    case 'report': return `   [${s.level}] ${s.text}`;
  }
};
console.log(`tenant ${tenantId}   homeserver ${HOMESERVER}   ${WRITE ? 'WRITE' : 'dry run'}`);
console.log(`moved room: ${roomId ? `${roomId}  display name «${roomName ?? '(no name)'}»` : 'none'}\n`);
for (const s of plan) console.log(describe(s));

const writes = plan.filter(s => s.kind !== 'report');
const blocked = plan.some(s => s.kind === 'report' && s.level === 'blocker');

// ------------------------------------------------------------------------------------------ name-collision check
// resolveGroupRoom step 3 matches a room whose name equals the group key exactly. After the move the old group
// carries no room id and no alias, so such a room would be resolved (and re-linked) for the old key again.
let collision = false;
if (writes.length) {
  const found = await matrix(`/_synapse/admin/v1/rooms?search_term=${encodeURIComponent(tenantId)}&limit=100`);
  const clashing = roomsNamedExactly(found.rooms ?? [], tenantId);
  if (clashing.length) {
    collision = true;
    console.log(`\nSTOP: ${clashing.length} room(s) are named exactly «${tenantId}»: ${clashing.map(r => r.room_id).join(', ')}`);
    console.log(`resolveGroupRoom('${tenantId}') would match them by name after the move. Rename the room by hand, then re-run.`);
  } else {
    console.log(`\nname check: no room is named exactly «${tenantId}».`);
  }
}

if (blocked || collision) {
  console.log(`\n${blocked ? 'BLOCKED by the plan' : 'BLOCKED by the name check'} — nothing written.`);
  process.exit(2);
}
if (!WRITE) {
  console.log(writes.length ? '\nDry run. Add --write to apply (after a Firestore export).' : '\nNothing to do.');
  process.exit(0);
}

// ------------------------------------------------------------------------------------------ apply
async function moveCanonicalAlias(roomId, from, to) {
  // Best effort: the canonical alias state event still names the old alias after it is deleted.
  try {
    const url = `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.canonical_alias/`;
    const current = await matrix(url, {}, { allow404: true });
    if (current?.alias !== from) return;
    await matrix(url, { method: 'PUT', body: JSON.stringify({ ...current, alias: to }) });
    console.log(`   canonical alias ${from} → ${to}`);
  } catch (error) {
    console.log(`   WARNING: canonical alias not updated (${String(error).slice(0, 160)}) — set it by hand if the room list shows the old one`);
  }
}

for (const s of writes) {
  console.log(`\n→ ${describe(s)}`);
  switch (s.kind) {
    case 'createHiddenGroup':
      await db.collection('groups').doc(s.groupKey).create(s.doc); // fails when it exists: never overwrite
      break;
    case 'updateHiddenGroup':
      await db.collection('groups').doc(s.groupKey).update({ matrixRoomId: s.matrixRoomId, hasChat: s.hasChat, postPolicy: s.postPolicy, notifyType: s.notifyType });
      break;
    case 'moveAlias':
      if (s.add) await matrix(aliasPath(s.add), { method: 'PUT', body: JSON.stringify({ room_id: s.roomId }) });
      if (s.remove) {
        await matrix(aliasPath(s.remove), { method: 'DELETE' });
        if (s.add) await moveCanonicalAlias(s.roomId, s.remove, s.add);
      }
      break;
    case 'unlinkOldGroup':
      await db.collection('groups').doc(s.groupKey).update({ matrixRoomId: '', hasChat: false });
      break;
    case 'setCalendarOwner':
      await db.collection('calendars').doc(s.calendarKey).update({ owner: s.owner });
      break;
    case 'endMembership':
      await db.collection('memberships').doc(s.membershipKey).update({ dateOfExit: s.dateOfExit, relLog: s.relLog, relIsLast: s.relIsLast });
      break;
    case 'archiveGroup': {
      // chatCleanup reads after?.matrixRoomId || before?.matrixRoomId: a room id still on the group would
      // make it clear the live room's tenant marker.
      const fresh = (await db.collection('groups').doc(s.groupKey).get()).data();
      if (fresh?.matrixRoomId) throw new Error(`group ${s.groupKey} still carries matrixRoomId ${fresh.matrixRoomId} — refusing to archive`);
      await db.collection('groups').doc(s.groupKey).update({ isArchived: true });
      break;
    }
    case 'setSupportAsk':
      await db.collection('groups').doc(s.groupKey).update({ chatMode: s.chatMode });
      break;
  }
}
console.log(`\n✔ ${writes.length} step(s) written for ${tenantId}. Re-run without --write to confirm only the inventory is left.`);
