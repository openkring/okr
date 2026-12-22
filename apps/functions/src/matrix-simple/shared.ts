// apps/functions/src/matrix-simple/shared.ts
//
// Shared configuration, authorization gates, and Synapse admin/client helpers
// for all matrix-simple modules (credentials, rooms, push, membership-sync).

import { HttpsError } from 'firebase-functions/v2/https';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';

import { DateFormat, getTodayStr, isActiveMembership, MATRIX_PUSH_APP_ID, objectsToPhotos, SYSTEM_TENANT, trustUhuMarker, UHU_TENANT } from '@okr/shared-util-core';

// Type-only: room-admission.ts imports this module at runtime, so a value import would be a cycle.
import type { RoomFacts, TenantRoomScope } from './room-admission';

export const matrixAdminToken = defineSecret('MATRIX_ADMIN_TOKEN');
// Shared secret embedded in the Matrix push-gateway URL (SEC-2). Synapse stores the
// secret-bearing URL via registerMatrixPusher and POSTs to it; matrixPushGateway rejects
// any call that does not carry this secret as a path segment. Never sent to the client.
export const pushGatewaySecret = defineSecret('MATRIX_PUSH_GATEWAY_SECRET');
export const MATRIX_HOMESERVER = process.env.MATRIX_HOMESERVER || 'https://matrix.bkchat.etke.host';

/** App id used for the HTTP pusher; must match the value matrixPushGateway accepts. */
/** The shared pusher app_id; the iOS portal appends its tenant (`pusherAppIdFor`, design 2026-12-13 §7). */
export const PUSH_APP_ID = MATRIX_PUSH_APP_ID;
/**
 * Origin that serves the push-gateway endpoint. Synapse requires the pusher URL path to be
 * EXACTLY `/_matrix/push/v1/notify`, which the bare `cloudfunctions.net/matrixPushGateway`
 * path cannot satisfy — so the gateway is exposed through a Firebase Hosting rewrite
 * (`/_matrix/push/v1/notify` -> matrixPushGateway) on this origin, and the shared secret
 * travels as a query parameter (ignored by Synapse's path check).
 */
export const PUSH_GATEWAY_BASE = process.env.MATRIX_PUSH_GATEWAY_BASE || 'https://scs-app-54aef.web.app';

/**
 * Resolve the Matrix user localpart for a Firebase UID, requiring a provisioned
 * user. The localpart is Person.okey (via users/{uid}.personKey), which is the
 * single consistent identity across all chat scenarios (group chat, direct chat,
 * chat overview).
 *
 * SEC-3: this is the provisioning gate. It throws (never falls back to the raw
 * Firebase UID) when the user has no `users/{uid}` doc or no `personKey`. The old
 * UID fallback was a second avenue for duplicate `@<uid>` accounts (S1) — a
 * caller without a personKey must be fixed in provisioning, not given a stray
 * Matrix account.
 */
export async function requireUserPersonKey(firebaseUid: string, fnName: string): Promise<string> {
  const doc = await getFirestore().collection('users').doc(firebaseUid).get();
  if (!doc.exists) {
    console.error(`${fnName}: uid ${firebaseUid} has no user profile`);
    throw new HttpsError('permission-denied', 'No user profile.');
  }
  const personKey = doc.data()?.personKey as string | undefined;
  if (!personKey) {
    console.error(`${fnName}: uid ${firebaseUid} has no personKey on its user profile`);
    throw new HttpsError('failed-precondition', 'User profile has no linked person.');
  }
  return personKey;
}

/**
 * Like {@link requireUserPersonKey} but returns the value lowercased, ready to use as
 * the Matrix localpart. NOTE: Matrix localparts are lowercased, but Firestore doc IDs
 * are case-sensitive — do NOT use the return value to look up `persons/{personKey}`;
 * use {@link requireUserPersonKey} (the raw key) for that.
 */
export async function requireMatrixLocalpart(firebaseUid: string, fnName: string): Promise<string> {
  return (await requireUserPersonKey(firebaseUid, fnName)).toLowerCase();
}

/**
 * Resolve a Matrix display name ("Firstname Lastname") from `persons/{personKey}`.
 * The `personKey` must be the raw (case-sensitive) Firestore doc id, not the lowercased
 * Matrix localpart. Returns undefined when the person doc is missing or has no name.
 */
export async function resolvePersonDisplayName(personKey: string): Promise<string | undefined> {
  try {
    const d = (await getFirestore().collection('persons').doc(personKey).get()).data();
    const full = [d?.['firstName'], d?.['lastName']].filter(Boolean).join(' ').trim();
    return full || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Set a Matrix user's display name via the Synapse admin API (idempotent).
 * Best-effort by default: on failure it logs and returns false rather than throwing,
 * so a display-name sync never breaks the surrounding flow (e.g. token exchange).
 */
export async function setMatrixDisplayName(
  matrixUserId: string,
  displayName: string,
  adminToken: string,
): Promise<boolean> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v2/users/${encodeURIComponent(matrixUserId)}`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayname: displayName }),
    }
  );
  if (!resp.ok) {
    console.warn(`setMatrixDisplayName: failed for ${matrixUserId} → ${resp.status}: ${await resp.text()}`);
    return false;
  }
  return true;
}

/**
 * imgix CDN host that serves avatar images from Firebase Storage. Same base the app
 * (`env.services.imgixBaseUrl`) and the vCard export use — kept as a constant here
 * because Cloud Functions don't load the per-tenant client environment.
 */
const AVATAR_IMGIX_BASE = process.env.MATRIX_AVATAR_IMGIX_BASE || 'https://bkaiser.imgix.net';

/**
 * Build the public avatar URL for an avatar `storagePath`. The resulting https URL
 * renders directly in the app's Matrix client (its `getAvatarUrl` calls
 * `mxcUrlToHttp(..., allowDirectLinks=true)`), which is why we can store an https
 * URL in Matrix's `avatar_url` instead of uploading to the Synapse media repo.
 */
export function personAvatarUrl(storagePath: string): string {
  return `${AVATAR_IMGIX_BASE}/${storagePath}?fm=jpg&w=256&h=256&fit=crop&crop=faces&auto=compress`;
}

/**
 * Resolve a person's avatar URL from the `avatars` collection. The `personKey` must be the
 * raw (case-sensitive) Firestore doc id. Returns undefined when the person has no avatar
 * doc or the doc carries no `storagePath`.
 *
 * Avatar doc ids come in two shapes (see avatar.util.avatarDocId): the bare `person.<key>`
 * is the shared default, `<tenant>.person.<key>` is one tenant's own picture. Matrix is a
 * single homeserver with ONE identity per person, so the shared default wins here and the
 * caller's tenant avatars are only a fallback — a per-tenant picture is a presentation
 * choice inside that app, not the person's global identity.
 *
 * @param personKey the person's Firestore doc id
 * @param tenantIds the caller's tenants, used only as a fallback source
 */
export async function resolvePersonAvatarUrl(personKey: string, tenantIds: string[] = []): Promise<string | undefined> {
  try {
    if (await objectsToPhotoPublication(personKey)) return undefined;
    const db = getFirestore();
    const ids = [`person.${personKey}`, ...tenantIds.map(tenantId => `${tenantId}.person.${personKey}`)];
    const snaps = await db.getAll(...ids.map(id => db.collection('avatars').doc(id)));
    for (const snap of snaps) {
      const storagePath = snap.data()?.['storagePath'] as string | undefined;
      if (storagePath) return personAvatarUrl(storagePath);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** The caller's tenants from users/{uid}; empty when the doc is missing. */
export async function getUserTenants(uid: string): Promise<string[]> {
  try {
    const doc = await getFirestore().collection('users').doc(uid).get();
    return (doc.data()?.['tenants'] ?? []) as string[];
  } catch {
    return [];
  }
}

/**
 * Honour the photo declaration (`persons.usageImages`, spec 1.19 D-P4-10) before copying a
 * member's picture into the Matrix homeserver.
 *
 * The declaration is organisational, not a rule — but this is one of the few places where the
 * code can honour it at no cost, and it is the place where it matters most: pushing the avatar
 * to Synapse (etke.cc) copies the picture into a **second system**, with its own rooms, its own
 * media repo and its own retention, without the member ever asking for it.
 *
 * Only `Protected` (2) skips: that tier is the outright objection to publication. `Restricted`
 * (1) means "inside the club, yes; published, no", and the members-only chat is inside the club.
 * A missing value is `Public` — legacy person documents carry no `usageImages`, and someone who
 * never expressed anything has not objected.
 */
async function objectsToPhotoPublication(personKey: string): Promise<boolean> {
  try {
    const person = (await getFirestore().collection('persons').doc(personKey).get()).data();
    return objectsToPhotos(person?.['usageImages']);
  } catch {
    return false;   // never let a failed lookup block the ordinary avatar sync
  }
}

/**
 * Set a Matrix user's avatar_url via the Synapse admin API (idempotent).
 * Best-effort by default: on failure it logs and returns false rather than throwing,
 * so an avatar sync never breaks the surrounding flow (e.g. token exchange).
 */
export async function setMatrixAvatarUrl(
  matrixUserId: string,
  avatarUrl: string,
  adminToken: string,
): Promise<boolean> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v2/users/${encodeURIComponent(matrixUserId)}`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ avatar_url: avatarUrl }),
    }
  );
  if (!resp.ok) {
    console.warn(`setMatrixAvatarUrl: failed for ${matrixUserId} → ${resp.status}: ${await resp.text()}`);
    return false;
  }
  return true;
}

/**
 * Download an image from `imageUrl` and upload it to the Synapse media repo, returning
 * the resulting `mxc://` content URI. Used to convert an app-hosted imgix avatar into a
 * spec-compliant Matrix `avatar_url` that Element and bridges can render (a plain https
 * `avatar_url` renders only in our own client, which opts into mxcUrlToHttp allowDirectLinks).
 *
 * `token` must be a Matrix *access token* (the admin user's token works — it has
 * media-upload capability). Throws on any non-OK response so callers can decide whether
 * to swallow the error (best-effort avatar sync) or surface it.
 */
export async function uploadUrlToMatrixMedia(imageUrl: string, token: string): Promise<string> {
  const imgResp = await fetch(imageUrl);
  if (!imgResp.ok) throw new Error(`uploadUrlToMatrixMedia: source fetch failed ${imgResp.status}`);
  const contentType = imgResp.headers.get('content-type') || 'image/jpeg';
  const bytes = Buffer.from(await imgResp.arrayBuffer());

  const uploadResp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/media/v3/upload?filename=avatar.jpg`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType },
      body: bytes,
    }
  );
  if (!uploadResp.ok) {
    throw new Error(`uploadUrlToMatrixMedia: upload failed ${uploadResp.status}: ${await uploadResp.text()}`);
  }
  const { content_uri } = await uploadResp.json() as { content_uri: string };
  if (!content_uri?.startsWith('mxc://')) {
    throw new Error(`uploadUrlToMatrixMedia: unexpected content_uri "${content_uri}"`);
  }
  return content_uri;
}

/**
 * Resolve a person's avatar as an `mxc://` URI: look up the imgix URL from
 * `avatars/person.<personKey>` (via {@link resolvePersonAvatarUrl}) and upload it to the
 * Synapse media repo. Returns undefined when the person has no avatar. May throw on upload
 * failure; callers wrap it so avatar sync never breaks the surrounding flow.
 */
export async function resolvePersonAvatarMxc(personKey: string, token: string, tenantIds: string[] = []): Promise<string | undefined> {
  const httpUrl = await resolvePersonAvatarUrl(personKey, tenantIds);
  if (!httpUrl) return undefined;
  return uploadUrlToMatrixMedia(httpUrl, token);
}

/**
 * Load the caller's roles map from users/{uid}. Empty object if the doc is missing.
 * Authorization in this project is derived from the user document's `roles` map
 * (the same model the client and Firestore rules use) — NOT from Firebase Auth
 * custom claims, which are never minted anywhere in this codebase.
 */
export async function getCallerRoles(uid: string): Promise<Record<string, boolean>> {
  try {
    const doc = await getFirestore().collection('users').doc(uid).get();
    return (doc.data()?.roles ?? {}) as Record<string, boolean>;
  } catch {
    return {};
  }
}

/** Throw unless the authenticated caller holds at least one of `allowedRoles`. Returns the uid. */
export async function requireRole(
  request: { auth?: { uid?: string } },
  fnName: string,
  allowedRoles: string[],
): Promise<string> {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Not authenticated with Firebase');
  const roles = await getCallerRoles(uid);
  if (!allowedRoles.some((r) => roles[r] === true)) {
    console.error(`${fnName}: uid ${uid} lacks required role(s): ${allowedRoles.join(', ')}`);
    throw new HttpsError('permission-denied', `Requires one of roles: ${allowedRoles.join(', ')}.`);
  }
  return uid;
}

/** Throw unless the caller is a provisioned app user (has a users/{uid} doc). Returns the uid. */
export async function requireProvisionedUser(
  request: { auth?: { uid?: string } },
  fnName: string,
): Promise<string> {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Not authenticated with Firebase');
  const doc = await getFirestore().collection('users').doc(uid).get();
  if (!doc.exists) {
    console.error(`${fnName}: uid ${uid} has no user profile`);
    throw new HttpsError('permission-denied', 'No user profile.');
  }
  return uid;
}

/**
 * Validate a required string parameter of a callable (C-hygiene, design review #6).
 * Throws HttpsError('invalid-argument') when missing, not a string, empty, or
 * unreasonably long (these values end up interpolated into Matrix ids/URLs).
 */
export function requireParam(value: unknown, name: string, maxLen = 512): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpsError('invalid-argument', `${name} is required`);
  }
  if (value.length > maxLen) {
    throw new HttpsError('invalid-argument', `${name} exceeds maximum length of ${maxLen}`);
  }
  return value;
}

/**
 * The persons of the tenants by Matrix localpart: Matrix ids are lowercased, Firestore keys are not.
 * Used wherever a room member must be turned back into the case-sensitive personKey.
 */
export async function personKeysByLocalpart(db: Firestore, tenants: string[]): Promise<Map<string, string>> {
  const snaps = await Promise.all(tenants.map((t) => db.collection('persons').where('tenants', 'array-contains', t).select().get()));
  return new Map(snaps.flatMap((s) => s.docs.map((d) => [d.id.toLowerCase(), d.id] as [string, string])));
}

/**
 * Basic per-uid, per-function rate limiting (design review #6). In-memory sliding
 * window — per Cloud Functions instance, reset on cold start. This is a burst brake
 * against runaway clients and scripted abuse behind a valid App Check token, not a
 * distributed quota (which would need a Firestore/Redis backend).
 */
const rateBuckets = new Map<string, number[]>();

export function checkRateLimit(uid: string, fnName: string, max: number, windowMs = 60_000): void {
  const now = Date.now();
  const key = `${fnName}:${uid}`;
  const hits = (rateBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= max) {
    console.warn(`${fnName}: rate limit exceeded for uid ${uid} (${hits.length}/${max} per ${windowMs}ms)`);
    throw new HttpsError('resource-exhausted', 'Too many requests — please retry later.');
  }
  hits.push(now);
  rateBuckets.set(key, hits);
  // Opportunistic pruning so the map does not grow unboundedly on long-lived instances.
  if (rateBuckets.size > 10_000) {
    for (const [k, v] of rateBuckets) {
      if (v.every((t) => now - t >= windowMs)) rateBuckets.delete(k);
    }
  }
}

/**
 * Single source of truth for a group's Matrix room alias localpart.
 * Matrix alias localparts may only contain [a-z0-9._~-]; the group okey may contain
 * uppercase/spaces/other characters, so it is lowercased and sanitised. ALL CFs must
 * derive the alias through this helper — divergent derivation was a cause of S5
 * duplicate rooms (some CFs used the raw `#group_<okey>`).
 */
export function groupRoomAliasLocalpart(groupId: string): string {
  return `group_${groupId.toLowerCase().replace(/[^a-z0-9._~-]/g, '_')}`;
}

/**
 * Alias localpart of an "ask room": the private room between ONE person and a whole
 * group, used by groups with `chatMode: 'ask'` (Notfall, Support, Vorstand, …).
 * One room per (group, person), reused for every later conversation — so the alias is
 * the room's identity and nothing has to be persisted on the group doc.
 * Same sanitising rule as `groupRoomAliasLocalpart` (Matrix alias localparts are
 * limited to [a-z0-9._~-]).
 */
export function askRoomAliasLocalpart(groupId: string, personKey: string): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9._~-]/g, '_');
  return `ask_${clean(groupId)}_${clean(personKey)}`;
}

/**
 * Alias localpart of a person's notes room («Notizen an mich»): one per (person, tenant).
 * Client twin: `notesRoomAliasLocalpart` in libs/chat/util/src/lib/bookmark.util.ts —
 * functions cannot import libs/chat, so the two must stay identical.
 */
export function notesRoomAliasLocalpart(tenantId: string, personKey: string): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9._=-]/g, '_');
  return `notes_${clean(tenantId)}_${clean(personKey)}`;
}

/**
 * Look up a room by its full alias (`#local:host`) via the directory API.
 * Returns the room id, or undefined when the alias is unclaimed or the lookup fails.
 */
export async function resolveRoomAlias(
  alias: string, adminToken: string, opts: { strict?: boolean } = {},
): Promise<string | undefined> {
  try {
    const resp = await fetch(
      `${MATRIX_HOMESERVER}/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    if (resp.ok) return ((await resp.json()) as { room_id: string }).room_id;
    // strict: only a definite «no such alias» is an answer; anything else is a failure to retry.
    if (opts.strict && resp.status !== 404) throw new Error(`resolveRoomAlias ${alias} → ${resp.status}`);
  } catch (error) {
    if (opts.strict) throw error;
    /* treat as not found */
  }
  return undefined;
}

/** personKeys with an active (not archived, not expired) membership in the given group. */
export async function activeGroupMemberKeys(groupId: string): Promise<string[]> {
  const snap = await getFirestore()
    .collection('memberships')
    .where('orgKey', '==', groupId)
    .where('orgModelType', '==', 'group')
    .where('memberModelType', '==', 'person')
    .get();
  const today = getTodayStr(DateFormat.StoreDate);
  return snap.docs
    .map((d) => d.data() as { memberKey: string; dateOfExit?: string; isArchived?: boolean })
    .filter((m) => isActiveMembership(m, today))
    .map((m) => m.memberKey);
}

/**
 * Resolve (or create) the ask room between `personKey` and the group — the room a
 * non-member gets instead of the shared group room when `group.chatMode === 'ask'`.
 *
 * Identified solely by its canonical alias (see `askRoomAliasLocalpart`); there is no
 * per-person field on the group doc to persist a room id into. On creation the whole
 * group is force-joined, so notification and read scope is exactly "the group + this
 * one person" — Matrix does that for us, no push-side filtering needed.
 *
 * ponytail: members who join the group LATER are not back-joined into existing ask
 * rooms — they see new requesters only. Add a reconcile pass over
 * `_synapse/admin/v1/rooms?search_term=ask_<groupId>_` if that starts to bite.
 */
export async function resolveAskRoom(
  groupId: string,
  personKey: string,
  hostname: string,
  adminToken: string,
  opts: { create?: boolean } = {},
): Promise<string | undefined> {
  const authHeader = { Authorization: `Bearer ${adminToken}` };
  const localpart = askRoomAliasLocalpart(groupId, personKey);
  const alias = `#${localpart}:${hostname}`;

  const existing = await resolveRoomAlias(alias, adminToken);
  if (existing) return existing;

  if (!opts.create) return undefined;

  const groupSnap = await getFirestore().collection('groups').doc(groupId).get();
  if (!groupSnap.exists) throw new HttpsError('not-found', `Group ${groupId} not found`);
  const groupName = (groupSnap.data()?.['name'] as string | undefined) || groupId;
  const personName = (await resolvePersonDisplayName(personKey)) ?? personKey;

  const createResp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/createRoom`,
    {
      method: 'POST',
      headers: { ...authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `${groupName} · ${personName}`,
        room_alias_name: localpart,
        preset: 'private_chat',
        visibility: 'private',
        creation_content: { 'm.federate': false },
        initial_state: [
          { type: OKR_TENANT_EVENT, state_key: '', content: { tenants: groupSnap.data()?.['tenants'] ?? [] } },
        ],
      }),
    }
  );
  if (!createResp.ok) {
    throw new HttpsError('internal', `Failed to create ask room for group ${groupId}: ${await createResp.text()}`);
  }
  const roomId = (await createResp.json() as { room_id: string }).room_id;

  await ensureAdminInRoom(roomId, adminToken);
  for (const memberKey of await activeGroupMemberKeys(groupId)) {
    const memberId = `@${memberKey.toLowerCase()}:${hostname}`;
    try {
      await ensureMatrixUserExists(memberId, adminToken, { personKey: memberKey });
      await forceJoinUserToRoom(roomId, memberId, adminToken);
    } catch (error) {
      // One unreachable member must not stop the requester from getting their room.
      console.error(`resolveAskRoom: failed to join ${memberId} into ${roomId}:`, error);
    }
  }
  console.log(`resolveAskRoom: created ${roomId} (${alias}) for group ${groupId}`);
  return roomId;
}

/**
 * The ask rooms of `groupId` that a person who LOSES their membership must be removed from.
 *
 * `resolveAskRoom` force-joins the whole group into every requester's room, and until now
 * nothing ever undid that: `onMembershipWritten` kicked from the SHARED room only, so an
 * ex-member kept reading — and being notified about — every ask room that existed while they
 * were on the group. Six of them sat in two ex-Notfall-members' room lists in Sep 2026.
 *
 * Their OWN room is deliberately kept: `#ask_<group>_<themselves>` is that person's channel to
 * the group, not a perk of membership, and evicting them from it would silently delete a
 * conversation they started.
 *
 * Identification is by canonical alias only. An ask room without one cannot be told apart from
 * any other room, and guessing by NAME is what the room-identity rule forbids.
 */
export function askRoomsToLeave(
  rooms: Array<{ room_id: string; canonical_alias?: string | null }>,
  groupId: string,
  personKey: string,
): string[] {
  const prefix = askRoomAliasLocalpart(groupId, ''); // 'ask_<group>_'
  const own = askRoomAliasLocalpart(groupId, personKey);
  return rooms
    .filter((r) => {
      const localpart = (r.canonical_alias ?? '').split(':')[0].replace(/^#/, '');
      return localpart.startsWith(prefix) && localpart !== own;
    })
    .map((r) => r.room_id);
}

/**
 * Kick `personKey` out of every ask room of `groupId` except their own.
 *
 * Errors are swallowed per room: one unreachable room must not stop the rest, and the caller
 * (a Firestore trigger) must not retry-storm over a Matrix hiccup.
 */
export async function kickFromAskRooms(
  groupId: string,
  personKey: string,
  matrixUserId: string,
  adminToken: string,
): Promise<number> {
  const prefix = askRoomAliasLocalpart(groupId, '');
  const listResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms?search_term=${encodeURIComponent(prefix)}&limit=500`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  if (!listResp.ok) {
    console.error(`kickFromAskRooms: room list failed for group ${groupId}: ${await listResp.text()}`);
    return 0;
  }
  const { rooms = [] } = await listResp.json() as {
    rooms?: Array<{ room_id: string; canonical_alias?: string | null }>;
  };

  let kicked = 0;
  for (const roomId of askRoomsToLeave(rooms, groupId, personKey)) {
    try {
      await ensureAdminInRoom(roomId, adminToken);
      if (await kickUserFromRoom(roomId, matrixUserId, adminToken, 'Membership ended')) kicked++;
    } catch (error) {
      console.error(`kickFromAskRooms: failed to kick ${matrixUserId} from ${roomId}:`, error);
    }
  }
  console.log(`kickFromAskRooms: ${matrixUserId} removed from ${kicked} ask room(s) of group ${groupId}`);
  return kicked;
}

/**
 * Ensure a Matrix account exists for `matrixUserId`, provisioning it via the Synapse
 * admin API if missing. The display name is resolved from `persons/{personKey}` when a
 * personKey is given, else from the Firebase user record when a firebaseUid is given.
 */
export async function ensureMatrixUserExists(
  matrixUserId: string,
  adminToken: string,
  opts: { personKey?: string; firebaseUid?: string } = {},
): Promise<void> {
  const checkResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v2/users/${encodeURIComponent(matrixUserId)}`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  if (checkResp.ok) return;

  let displayName = opts.personKey ?? matrixUserId.split(':')[0].substring(1);
  if (opts.personKey) {
    try {
      const d = (await getFirestore().collection('persons').doc(opts.personKey).get()).data();
      const full = [d?.['firstName'], d?.['lastName']].filter(Boolean).join(' ');
      if (full) displayName = full;
    } catch { /* fallback to personKey */ }
  } else if (opts.firebaseUid) {
    try {
      const u = await getAuth().getUser(opts.firebaseUid);
      displayName = u.displayName || u.email?.split('@')[0] || opts.firebaseUid;
    } catch { /* fallback to localpart */ }
  }

  const createResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v2/users/${encodeURIComponent(matrixUserId)}`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayname: displayName, admin: false, deactivated: false }),
    }
  );
  if (!createResp.ok) {
    throw new HttpsError('internal', `Failed to provision Matrix user ${matrixUserId}: ${await createResp.text()}`);
  }
  console.log(`ensureMatrixUserExists: provisioned ${matrixUserId} (${displayName})`);
}

/**
 * Resolve the Matrix room for a group, in order of trust:
 *   1. `groups/{groupId}.matrixRoomId` (verified to still exist on the homeserver)
 *   2. canonical alias `#group_<sanitised-id>`
 *   3. Synapse admin name-search for a room named exactly `groupId` — legacy only: rooms are
 *      created with the group's DISPLAY name since 2026-09, so this step finds nothing for
 *      anything created after that. It stays for the pre-2026-09 rooms that were named by key
 *      and never got an alias; steps 1 and 2 carry every current room.
 *   4. create a new invite-only room (only when `opts.create` is true)
 *
 * The room's `m.room.name` is the group's display name ("Kandidat:innen & Instrukt."), NOT the
 * okey — the okey is a normalised key (`scs_kandidatinnenin`) and reading it in the room list,
 * the chat title and the push notification was plainly confusing. Free text is safe here:
 * `m.room.name` has no charset rule, unlike the alias localpart (see
 * `groupRoomAliasLocalpart`), and ask rooms have carried names with blanks since 2026-08.
 * Nothing may DERIVE an id from this string — the alias and `matrixRoomId` are the identity.
 *
 * On any successful resolve/create the room ID is persisted back to the group doc, so
 * every CF converges on one room and subsequent lookups are O(1). This is the durable
 * fix for S5 (duplicate group rooms from divergent alias/name lookups).
 *
 * Returns undefined when the room cannot be found and `opts.create` is false.
 */
export async function resolveGroupRoom(
  groupId: string,
  hostname: string,
  adminToken: string,
  opts: { create?: boolean } = {},
): Promise<string | undefined> {
  const authHeader = { Authorization: `Bearer ${adminToken}` };
  const groupRef = getFirestore().collection('groups').doc(groupId);
  const groupSnap = await groupRef.get();
  if (!groupSnap.exists && opts.create) {
    throw new HttpsError('not-found', `Group ${groupId} not found`);
  }
  const stored = groupSnap.data()?.['matrixRoomId'] as string | undefined;

  // 1. Stored room id — verify it still exists (a purged room must not be returned)
  if (stored) {
    const checkResp = await fetch(
      `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(stored)}`,
      { headers: authHeader }
    );
    if (checkResp.ok) return stored;
    console.warn(`resolveGroupRoom: stored matrixRoomId ${stored} for group ${groupId} no longer exists, re-resolving`);
  }

  let roomId: string | undefined;

  // 2. Canonical alias
  const alias = `#${groupRoomAliasLocalpart(groupId)}:${hostname}`;
  try {
    const aliasResp = await fetch(
      `${MATRIX_HOMESERVER}/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`,
      { headers: authHeader }
    );
    if (aliasResp.ok) roomId = (await aliasResp.json() as { room_id: string }).room_id;
  } catch { /* fall through to name search */ }

  // 3. Name search by groupId
  if (!roomId) {
    const searchResp = await fetch(
      `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms?search_term=${encodeURIComponent(groupId)}&limit=20`,
      { headers: authHeader }
    );
    if (searchResp.ok) {
      const data = await searchResp.json() as { rooms: Array<{ room_id: string; name: string }> };
      const match = data.rooms?.find(r => r.name === groupId);
      if (match) roomId = match.room_id;
    }
  }

  // 4. Create
  if (!roomId && opts.create) {
    const createResp = await fetch(
      `${MATRIX_HOMESERVER}/_matrix/client/v3/createRoom`,
      {
        method: 'POST',
        headers: { ...authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Display name, not the key — see the note on this function.
          name: (groupSnap.data()?.['name'] as string | undefined)?.trim() || groupId,
          room_alias_name: groupRoomAliasLocalpart(groupId),
          // invite-only (SEC-1): admin force-join works without a public join_rule.
          preset: 'private_chat',
          visibility: 'private',
          creation_content: { 'm.federate': false },
          // Tenant marker (see OKR_TENANT_EVENT): the group's tenants become the room's.
          initial_state: [
            { type: OKR_TENANT_EVENT, state_key: '', content: { tenants: groupSnap.data()?.['tenants'] ?? [] } },
          ],
        }),
      }
    );
    if (!createResp.ok) {
      throw new HttpsError('internal', `Failed to create room for group ${groupId}: ${await createResp.text()}`);
    }
    roomId = (await createResp.json() as { room_id: string }).room_id;
    console.log(`resolveGroupRoom: created room ${roomId} for group ${groupId}`);
  }

  // Persist back so all CFs agree and future lookups are O(1)
  if (roomId && roomId !== stored && groupSnap.exists) {
    await groupRef.update({ matrixRoomId: roomId }).catch(err =>
      console.warn(`resolveGroupRoom: failed to persist matrixRoomId for group ${groupId}:`, err)
    );
  }

  return roomId;
}

/**
 * Which room does this person get in this group?
 *
 * Members always share the group room — an 'ask' group is open to everyone, not private to
 * everyone. Only a NON-member of an ask group gets their own room with the whole group.
 * Pure on purpose: the decision is the part worth testing, the fetching is not.
 */
export function useAskRoom(chatMode: string | undefined, memberKeys: string[], personKey: string): boolean {
  if (chatMode !== 'ask') return false;
  const localpart = personKey.toLowerCase();
  return !memberKeys.some((k) => k.toLowerCase() === localpart);
}

/**
 * The room a person reaches a group through — the single source of this decision.
 *
 * Both callers (the `requestGroupRoomAccess` callable and the workflow outbox) MUST go through
 * here: two copies of this branch drifting apart is what produced duplicate rooms once (S5).
 *
 * A group admin without a formal membership counts as a member here too — otherwise an admin
 * who opens their own 'ask' group's chat would get pulled into a personal ask-room instead of
 * landing where every other admin/member does.
 */
export async function resolveChatRoomForPerson(
  groupId: string,
  personKey: string,
  hostname: string,
  adminToken: string,
  opts: { create?: boolean } = {},
): Promise<string | undefined> {
  const groupData = (await getFirestore().collection('groups').doc(groupId).get()).data();
  const memberKeys = await activeGroupMemberKeys(groupId);
  const adminKeys = ((groupData?.['admins'] ?? []) as Array<{ key?: string }>)
    .map((a) => a.key)
    .filter((k): k is string => !!k);
  const ask = useAskRoom(groupData?.['chatMode'] as string | undefined, [...memberKeys, ...adminKeys], personKey);
  return ask
    ? resolveAskRoom(groupId, personKey, hostname, adminToken, opts)
    : resolveGroupRoom(groupId, hostname, adminToken, opts);
}

/**
 * Set a room's display name (`m.room.name`). Best-effort: a failure only leaves the previous
 * name in place. Requires power in the room — call `ensureAdminInRoom` first.
 *
 * Free text by design (blanks, umlauts, `&`, `:`): the Matrix name field has no charset rule.
 * Never derive an id from a room name; use the canonical alias or `matrixRoomId`.
 */
export async function setRoomName(roomId: string, name: string, adminToken: string): Promise<boolean> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.name`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }
  );
  if (!resp.ok) {
    console.warn(`setRoomName: failed for ${roomId} → ${resp.status}: ${await resp.text()}`);
    return false;
  }
  return true;
}

/** Set a room's topic (`m.room.topic`). Best-effort like {@link setRoomName}; needs power in the room. */
export async function setRoomTopic(roomId: string, topic: string, adminToken: string): Promise<boolean> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.topic`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic }),
    }
  );
  if (!resp.ok) {
    console.warn(`setRoomTopic: failed for ${roomId} → ${resp.status}: ${await resp.text()}`);
    return false;
  }
  return true;
}

/**
 * Custom room state event carrying the okr tenants a room belongs to: `{ tenants: string[] }`.
 * One Matrix account serves a person in EVERY tenant, so without this marker the joined-room
 * list of the scs app and the p13 app are identical. Kept in sync with `OKR_TENANT_EVENT` in
 * `@okr/chat-util` (libs cannot be imported here).
 */
export const OKR_TENANT_EVENT = 'org.okr.tenant';

/**
 * Stamp a room with the tenants it belongs to. Best-effort: a failure only means the room
 * stays unmarked, and unmarked rooms remain visible in every tenant (never hidden).
 *
 * An EMPTY `tenants` array is written, not rejected, and means "this room belongs to no okr
 * app" — `filterRoomsOfTenant` hides it everywhere. That is a different statement from having
 * no marker at all (= not classified, stays visible), and it is the only way to express either
 * of the two cases that need it: a bridged personal chat that was deliberately unassigned, and
 * the room of an archived group, which keeps its history instead of being purged for a
 * reversible action. Refusing it — as this did before — silently turned both into "visible in
 * every tenant", the opposite of the intent.
 */
export async function setRoomTenants(roomId: string, tenants: string[], adminToken: string): Promise<boolean> {
  await ensureAdminInRoom(roomId, adminToken);

  const put = () => fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${OKR_TENANT_EVENT}/`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenants }),
    }
  );

  let resp = await put();
  if (resp.status === 403) {
    // The admin had to join this room just now, and the membership is not visible to the
    // very next request yet — the write then 403s even though the join succeeded. Observed
    // on 8 group rooms in the first backfill run: they stayed unmarked and reappeared as
    // "to assign" on the next scan, while a second run wrote them without complaint.
    // One short retry turns that two-run dance into one.
    const firstErr = await resp.text();
    await new Promise(resolve => setTimeout(resolve, 1000));
    resp = await put();
    if (!resp.ok) {
      console.warn(`setRoomTenants: ${roomId} → 403 (${firstErr}); retry → ${resp.status}: ${await resp.text()}`);
      return false;
    }
    console.log(`setRoomTenants: ${roomId} written on retry after join`);
  } else if (!resp.ok) {
    console.warn(`setRoomTenants: failed for ${roomId} → ${resp.status}: ${await resp.text()}`);
    return false;
  }
  return true;
}

/**
 * Read the tenants marker of a room, distinguishing ABSENT from EMPTY.
 *
 *  - `undefined` — no marker: the room was never classified and stays visible in every tenant.
 *  - `[]`        — marker present, no tenant: deliberately assigned to no okr app, hidden
 *                  everywhere (an unassigned bridged chat, or an archived group's room).
 *  - `[...]`     — the tenants the room belongs to.
 *
 * Callers that must not touch an already-decided room need this distinction; `getRoomTenants`
 * flattens both empty cases to `[]` and is the right choice only for admission checks.
 */
export async function getRoomTenantMarker(
  roomId: string, adminToken: string, opts: { strict?: boolean } = {},
): Promise<string[] | undefined> {
  // The ADMIN state API, not the client one: the bot is not a member of a DM (or of any room a
  // member created), and the client API answers 403 «not in room» there — which read as
  // «unmarked» and let the push gateway deliver an elab DM to the scs app.
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/state`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  // strict: 404 = unknown room, no marker (a definite answer); any other failure throws instead of reading as «unmarked».
  if (!resp.ok) {
    if (opts.strict && resp.status !== 404) throw new Error(`getRoomTenantMarker ${roomId} → ${resp.status}`);
    return undefined;
  }
  const body = await resp.json() as { state?: RoomStateEvent[] };
  // The bot's id is needed only to vet a `uhu` entry (R12); a whoami failure trusts no `uhu`, or throws when strict.
  let botUserId: string | undefined;
  if (rawMarker(body.state)?.tenants?.includes(UHU_TENANT)) {
    botUserId = await fetchBotUserId(adminToken).catch((e: unknown) => { if (opts.strict) throw e; return undefined; });
  }
  return markerFromRoomState(body.state, botUserId);
}

interface RoomStateEvent { type?: string; state_key?: string; content?: unknown; sender?: string }

/** The marker event's tenants (unvetted) and sender; `tenants` is undefined when absent or malformed. */
function rawMarker(state: RoomStateEvent[] | undefined): { tenants?: string[]; sender?: string } | undefined {
  const event = state?.find(e => e.type === OKR_TENANT_EVENT && (e.state_key ?? '') === '');
  if (!event) return undefined;
  const tenants = (event.content as { tenants?: unknown } | undefined)?.tenants;
  return { tenants: Array.isArray(tenants) ? tenants as string[] : undefined, sender: event.sender };
}

/**
 * The tenants marker within a room's full state (`undefined` = no marker); see `getRoomTenantMarker`.
 * A `uhu` entry counts only when the bot (`botUserId`, from the admin token's whoami) wrote the marker
 * (`trustUhuMarker`, ruling R12); without a bot id no `uhu` entry counts.
 */
export function markerFromRoomState(state: RoomStateEvent[] | undefined, botUserId?: string): string[] | undefined {
  const raw = rawMarker(state);
  return raw?.tenants ? trustUhuMarker(raw.tenants, raw.sender, botUserId) : undefined;
}

/** Per-instance cache of the admin token's Matrix id (keyed by token, so a rotated secret re-asks). */
const botUserIds = new Map<string, Promise<string>>();

/** The Matrix id of the admin-token account (@bk2-bot), cached per token. Throws when whoami fails (not cached). */
export function fetchBotUserId(adminToken: string): Promise<string> {
  let cached = botUserIds.get(adminToken);
  if (!cached) {
    cached = (async () => {
      const who = await fetch(`${MATRIX_HOMESERVER}/_matrix/client/v3/account/whoami`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const userId = who.ok ? ((await who.json()) as { user_id?: string }).user_id : undefined;
      if (!userId) throw new Error(`whoami → ${who.status}`);
      return userId;
    })();
    botUserIds.set(adminToken, cached);
    cached.catch(() => botUserIds.delete(adminToken));
  }
  return cached;
}

/**
 * Currently JOINED members of a room (full Matrix ids), via the Synapse admin API.
 * Verified 2026-10-03 against Synapse source: the admin `/members` servlet calls
 * `store.get_users_in_room`, which selects `current_state_events` with `membership = 'join'` —
 * invited, left, banned and knocking users are NOT included. Throws on any non-2xx so
 * access checks can fail closed.
 */
export async function getJoinedMemberIds(roomId: string, adminToken: string, timeoutMs?: number): Promise<Set<string>> {
  const res = await fetch(`${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/members`, {
    headers: { Authorization: `Bearer ${adminToken}` },
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
  if (!res.ok) throw new Error(`getJoinedMemberIds: ${res.status} for ${roomId}`);
  const body = (await res.json()) as { members?: string[] };
  return new Set(body.members ?? []);
}

/**
 * A room's display name and canonical alias via the Synapse admin room-details API — the read
 * `getRoomDetails` and `assignMatrixRoomTenants` already use; it needs no membership, so the bot
 * is never joined into a DM just to read its name. Undefined on any failure (callers fall back).
 */
export async function getRoomSummary(
  roomId: string,
  adminToken: string,
): Promise<{ name: string; canonicalAlias: string; creator: string } | undefined> {
  try {
    const res = await fetch(`${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      // Bounded: callers on the push path treat «unknown» as protected and still send.
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { name?: string | null; canonical_alias?: string | null; creator?: string | null };
    return { name: String(body.name ?? ''), canonicalAlias: String(body.canonical_alias ?? ''), creator: String(body.creator ?? '') };
  } catch {
    return undefined;
  }
}

/** Read the tenants marker of a room; empty array when the room is unmarked OR assigned to none. */
export async function getRoomTenants(roomId: string, adminToken: string): Promise<string[]> {
  return (await getRoomTenantMarker(roomId, adminToken)) ?? [];
}

/**
 * Whether a room's `org.okr.tenant` marker admits a caller holding `callerTenants`.
 *
 * Pure, so the policy is unit-testable. Two rules:
 *
 *  - a MARKED room admits only the tenants on its marker;
 *  - an UNMARKED room admits everyone — deliberately.
 *
 * The second rule looks like a hole and is not. `filterRoomsOfTenant` already shows unmarked
 * rooms in EVERY tenant (rule "else keep"), so refusing them here would remove the admin's
 * ability to inspect and repair a room without removing anyone's exposure to it — and it
 * would break the documented runbook (delete a stale room, stamp a marker, claim an alias),
 * which is the only way an unmarked room ever becomes marked. The fix for an unmarked room
 * is `backfillMatrixRoomTenants`, not a denial here. Callers log a warning so the gap is
 * visible rather than silent.
 */
export function roomAdmitsTenant(roomTenants: string[], callerTenants: string[]): boolean {
  if (roomTenants.length === 0) return true;
  return roomTenants.some((t) => callerTenants.includes(t));
}

/**
 * Whether `matrixPushGateway` may deliver a room's message to a pusher registered by the app of
 * `pusherTenant` (spec 1.93 §3). Pure, so the three marker states are unit-testable:
 *
 *  - no marker (`undefined`: unclassified, or the read failed) → deliver, as before;
 *  - marker `[]` (deliberately assigned to no app)               → deliver to nobody;
 *  - marker `[...]`                                              → only those tenants' apps;
 *  - marker naming `uhu` (a UHU DM, spec 1.188, ruling R12)      → every app: the room has
 *    exactly two members and Synapse pushes only to them, so each gets it in all their apps.
 *
 * A pusher registered before the tenant was put into its `data` carries none → deliver; every
 * app start re-registers its pusher, so this case dies out without a migration.
 */
export function pusherAdmitsRoom(roomMarker: string[] | undefined, pusherTenant: string | undefined): boolean {
  if (roomMarker === undefined || !pusherTenant) return true;
  return roomMarker.includes(pusherTenant) || roomMarker.includes(UHU_TENANT);
}

/**
 * Throw unless the caller's tenant may act on `roomId`.
 *
 * Synapse knows nothing about tenants: its admin API is homeserver-global, and every
 * admin callable here holds the ONE `@bk2-bot` token. So an `admin` of tenant elab could
 * list, inspect, rename and DELETE tenant scs's rooms — `admin` is a per-tenant role on a
 * single-tenant user, but the API it reached was not. This is the check that closes that,
 * using the same `org.okr.tenant` marker the client filter reads.
 *
 * Returns the room's marker so the caller can log it.
 */
export async function requireRoomInTenant(
  roomId: string,
  uid: string,
  fnName: string,
  adminToken: string,
): Promise<string[]> {
  const [roomTenants, callerTenants] = await Promise.all([
    getRoomTenants(roomId, adminToken),
    getUserTenants(uid),
  ]);
  if (!roomAdmitsTenant(roomTenants, callerTenants)) {
    console.error(`${fnName}: uid ${uid} (${callerTenants.join(',')}) may not act on room ${roomId} (${roomTenants.join(',')})`);
    // 'not-found', not 'permission-denied': confirming that a room id exists in another
    // tenant is itself a disclosure.
    throw new HttpsError('not-found', 'Room not found.');
  }
  if (roomTenants.length === 0) {
    console.warn(`${fnName}: room ${roomId} carries no ${OKR_TENANT_EVENT} marker — visible to every tenant. Run backfillMatrixRoomTenants.`);
  }
  return roomTenants;
}

/**
 * Read the tenant marker of many rooms at once, bounded so a large homeserver cannot turn
 * one admin listing into a thousand serial round-trips.
 */
export async function getRoomTenantsBatch(
  roomIds: string[],
  adminToken: string,
  concurrency = 16,
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  const queue = [...roomIds];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      result.set(next, await getRoomTenants(next, adminToken).catch(() => []));
    }
  });
  await Promise.all(workers);
  return result;
}

/** Hostname used as the Matrix server_name (homeserver host without the `matrix.` prefix). */
export function serverHostname(): string {
  return new URL(MATRIX_HOMESERVER).hostname.replace('matrix.', '');
}

/**
 * Ensure the admin (whose token we hold) has joined the room, so subsequent
 * invite/kick/state client-API calls are permitted even in invite-only rooms (SEC-1).
 * Best-effort: failures are logged, not thrown (the follow-up call surfaces them).
 */
export async function ensureAdminInRoom(roomId: string, adminToken: string): Promise<void> {
  const whoamiResp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/account/whoami`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  if (!whoamiResp.ok) {
    console.warn(`ensureAdminInRoom: whoami failed → ${whoamiResp.status}`);
    return;
  }
  const { user_id: adminUserId } = await whoamiResp.json() as { user_id: string };
  if (!adminUserId) return;
  const joinResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v1/join/${encodeURIComponent(roomId)}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: adminUserId }),
    }
  );
  if (joinResp.ok) return;

  const joinErr = await joinResp.text();
  if (joinResp.status !== 403) {
    console.warn(`ensureAdminInRoom: join for ${adminUserId} → ${joinResp.status}: ${joinErr}`);
    return;
  }

  // 403 on an invite-only room the admin is not in yet: the admin-join API can only add a
  // user to a room the admin is already in. `make_room_admin` is the documented escalation —
  // it uses a local member that still holds power in the room to invite + promote the given
  // user (PL 100). It is what makes AOC room actions (rename, alias, invite) work on rooms
  // nobody explicitly added the bot to. Requires a local user with power in the room; if
  // there is none, Synapse says so and the follow-up call surfaces the real failure.
  const promote = () => fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/make_room_admin`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: adminUserId }),
    }
  );

  // Synapse rate-limits make_room_admin to roughly one call per minute. A backfill over
  // several rooms therefore gets one success and then a wall of
  // `429 M_LIMIT_EXCEEDED {retry_after_ms: ~60000}` — which looked like a permission problem
  // but is pure pacing. Wait out the interval Synapse names (capped, once) instead of failing.
  let promoteResp = await promote();
  if (promoteResp.status === 429) {
    const body = await promoteResp.text();
    let waitMs = 60_000;
    try { waitMs = (JSON.parse(body) as { retry_after_ms?: number }).retry_after_ms ?? waitMs; } catch { /* keep default */ }
    waitMs = Math.min(waitMs + 2_000, 90_000);
    console.log(`ensureAdminInRoom: make_room_admin rate-limited for ${roomId}, waiting ${Math.round(waitMs / 1000)}s`);
    await new Promise(resolve => setTimeout(resolve, waitMs));
    promoteResp = await promote();
  }
  if (!promoteResp.ok) {
    console.warn(`ensureAdminInRoom: join → 403 (${joinErr}); make_room_admin → ${promoteResp.status}: ${await promoteResp.text()}`);
    return;
  }

  // make_room_admin invites and promotes; the invite still has to be accepted.
  const retryResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v1/join/${encodeURIComponent(roomId)}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: adminUserId }),
    }
  );
  if (!retryResp.ok) {
    console.warn(`ensureAdminInRoom: join after make_room_admin → ${retryResp.status}: ${await retryResp.text()}`);
  } else {
    console.log(`ensureAdminInRoom: ${adminUserId} joined ${roomId} via make_room_admin`);
  }
}

/**
 * Invite + admin-force-join a Matrix user into a room. Idempotent: invite errors
 * are ignored ("already invited/joined"), join errors throw.
 */
export async function forceJoinUserToRoom(roomId: string, matrixUserId: string, adminToken: string): Promise<void> {
  // Invite first so the force-join succeeds on invite-only rooms (SEC-1).
  await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/invite`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: matrixUserId }),
    }
  );
  const joinResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v1/join/${encodeURIComponent(roomId)}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: matrixUserId }),
    }
  );
  if (!joinResp.ok) {
    const errText = await joinResp.text();
    // Idempotent: Synapse returns M_FORBIDDEN "<user> is already in the room." when the
    // target is already a member. That is the desired end-state, not a failure — treat it
    // as success (mirrors kickUserFromRoom tolerating M_NOT_IN_ROOM).
    if (errText.includes('already in the room')) {
      console.log(`forceJoinUserToRoom: ${matrixUserId} already in room ${roomId} (treated as joined)`);
      return;
    }
    throw new HttpsError('internal', `Failed to join ${matrixUserId} to room ${roomId}: ${errText}`);
  }
}

/**
 * Admit a PERSON into a room: provision their Matrix account, get the admin into the room
 * (invites are only permitted from a member in invite-only rooms, SEC-1), then invite and
 * force-join the person.
 *
 * WHY SHARED. `resolveChatRoomForPerson` exists because two copies of the room-PICKING branch
 * drifted apart and produced duplicate rooms (S5). Admitting the person is the second half of
 * that same operation, and the price of a second copy was the workflow outbox posting a damage
 * report into a room the reporter was never in.
 *
 * @returns the Matrix user id that was admitted.
 */
export async function ensurePersonInRoom(
  roomId: string,
  personKey: string,
  hostname: string,
  adminToken: string,
): Promise<string> {
  const matrixUserId = `@${personKey.toLowerCase()}:${hostname}`;
  await ensureMatrixUserExists(matrixUserId, adminToken, { personKey });
  await ensureAdminInRoom(roomId, adminToken);
  await forceJoinUserToRoom(roomId, matrixUserId, adminToken);
  return matrixUserId;
}

/**
 * Kick a Matrix user from a room. Idempotent: M_NOT_IN_ROOM is tolerated.
 * @returns true if a kick actually happened.
 */
export async function kickUserFromRoom(roomId: string, matrixUserId: string, adminToken: string, reason: string): Promise<boolean> {
  const kickResp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/kick`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: matrixUserId, reason }),
    }
  );
  if (!kickResp.ok) {
    const errText = await kickResp.text();
    if (errText.includes('M_NOT_IN_ROOM') || errText.includes('not in room')) return false;
    throw new HttpsError('internal', `Failed to kick ${matrixUserId} from room ${roomId}: ${errText}`);
  }
  return true;
}

/** A Matrix failure that will never succeed on retry (bot left the room, event too large). */
export class MatrixTerminalError extends Error {}

function isTerminalMatrix(status: number, text: string): boolean {
  return status === 403 || text.includes('M_FORBIDDEN') || text.includes('M_TOO_LARGE');
}

/**
 * Posts an `m.text` rich reply into a room as the admin-token account (@bk2-bot). `txnId` makes
 * the PUT idempotent: a retry after a crash does not post twice. Throws on any non-2xx
 * (`MatrixTerminalError` for 403/M_FORBIDDEN/M_TOO_LARGE, which retrying cannot fix).
 */
export async function sendBotReply(
  roomId: string, inReplyToEventId: string, body: string, txnId: string, adminToken: string,
): Promise<void> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${encodeURIComponent(txnId)}`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'm.text', body, 'm.relates_to': { 'm.in_reply_to': { event_id: inReplyToEventId } } }),
    },
  );
  if (resp.ok) return;
  const text = await resp.text();
  const msg = `sendBotReply ${roomId} → ${resp.status}: ${text}`;
  throw isTerminalMatrix(resp.status, text) ? new MatrixTerminalError(msg) : new Error(msg);
}

/** Posts an `m.notice` into a room as the admin-token account; `txnId` as in {@link sendBotReply}. */
export async function sendBotNotice(roomId: string, body: string, txnId: string, adminToken: string): Promise<void> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${encodeURIComponent(txnId)}`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'm.notice', body }),
    },
  );
  if (!resp.ok) throw new Error(`sendBotNotice ${roomId} → ${resp.status}: ${await resp.text()}`);
}

/**
 * Fetches a live (not 404, not redacted) event; undefined when it is gone. Other failures throw —
 * a 5xx must not be read as «gone», or a transient outage would cancel the reminder.
 */
export async function getRoomEvent(
  roomId: string, eventId: string, adminToken: string,
): Promise<{ sender?: string; content: Record<string, unknown> } | undefined> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/event/${encodeURIComponent(eventId)}`,
    { headers: { Authorization: `Bearer ${adminToken}` } },
  );
  if (resp.status === 404) return undefined;
  if (!resp.ok) {
    const text = typeof resp.text === 'function' ? await resp.text() : '';
    const msg = `getRoomEvent ${roomId} ${eventId} → ${resp.status}`;
    throw isTerminalMatrix(resp.status, text) ? new MatrixTerminalError(msg) : new Error(msg);
  }
  const ev = (await resp.json()) as { sender?: string; content?: Record<string, unknown>; unsigned?: { redacted_because?: unknown } };
  if (ev.unsigned?.redacted_because) return undefined;
  if (!ev.content || Object.keys(ev.content).length === 0) return undefined;
  return { sender: ev.sender, content: ev.content };
}

/** Does the event still exist (not 404, not redacted)? See `getRoomEvent`. */
export async function roomEventExists(roomId: string, eventId: string, adminToken: string): Promise<boolean> {
  return (await getRoomEvent(roomId, eventId, adminToken)) !== undefined;
}

// ── Chat actions redesign (spec 1.109) ──────────────────────────────────────────────────────

/**
 * Shared-pin expiry room state (state_key ''): `{ [eventId]: untilMs | null }` (spec 1.109 §6).
 * Kept in sync with `OKR_PIN_EXPIRY_EVENT` in libs/chat/util/src/lib/pin.util.ts.
 */
export const OKR_PIN_EXPIRY_EVENT = 'org.okr.pin_expiry';

/** The Matrix standard pinned-events room state: `{ pinned: string[] }`. */
export const MATRIX_PINNED_EVENTS = 'm.room.pinned_events';

/**
 * Global account data of a user's mutes (spec 1.109 §9). Kept in sync with `OKR_MUTE_EVENT` in
 * libs/chat/util/src/lib/mute.util.ts.
 */
export const OKR_MUTE_EVENT = 'org.okr.mute';

/** The room kinds `setChatPins` distinguishes (DMs write their pins directly, never via the callable). */
export type PinRoomKind = 'group' | 'pinboard' | 'adhoc' | 'notes' | 'other';

/**
 * Who may pin or unpin for everyone (spec 1.109 §6): every member of an ad-hoc chat; group admins
 * and `privileged`/`admin` in group rooms and pinboards; nobody in the notes room or an unknown
 * room (there only the expired-pin cleanup goes through the callable).
 */
export function mayPinForAll(kind: PinRoomKind, roles: Record<string, boolean>, isGroupAdmin: boolean): boolean {
  switch (kind) {
    case 'adhoc':
      return true;
    case 'group':
    case 'pinboard':
      return isGroupAdmin || roles['privileged'] === true || roles['admin'] === true;
    default:
      return false;
  }
}

/**
 * Support and Notfall rooms (alias localpart) can neither be muted nor hidden.
 * Keep in sync with `isProtectedRoomAlias` in libs/chat/util/src/lib/mute.util.ts.
 */
export function isProtectedRoomAlias(aliasLocalpart: string, tenantId: string): boolean {
  return [`group_${tenantId}_support`, 'support', 'group_support', `group_${tenantId}_notfall`, 'notfall'].includes(aliasLocalpart);
}

function isMuteUntil(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function muteActive(until: unknown, now: number): boolean {
  return isMuteUntil(until) && (until === null || until > now);
}

/**
 * Whether the user's `org.okr.mute` content silences a push for `roomId` in the app of `tenantId`.
 * Mirrors `isRoomMuted` + `parseMuteContent` in libs/chat/util/src/lib/mute.util.ts (keep in sync):
 * `all` is keyed per tenant, a room entry `{ until, byHide?, prevUntil? }` is active while
 * `until === null || until > now`, a protected room is never silenced, and a pusher without a
 * tenant only honours room entries. Malformed content silences nothing.
 */
export function muteBlocksPush(
  mute: Record<string, unknown> | undefined,
  roomId: string,
  tenantId: string | undefined,
  now: number,
  isProtected: boolean,
): boolean {
  if (isProtected || !isPlainRecord(mute)) return false;
  const rooms = mute['rooms'];
  if (isPlainRecord(rooms)) {
    const entry = rooms[roomId];
    if (isPlainRecord(entry) && muteActive(entry['until'], now)) return true;
  }
  const all = mute['all'];
  return !!tenantId && isPlainRecord(all) && muteActive(all[tenantId], now);
}

/**
 * The member who takes over `group.admins` of an ad-hoc chat when its admin leaves (spec 1.109
 * §8.3): the earliest `dateOfEntry` (StoreDate `yyyymmdd`, compares as a string); a tie goes to
 * the first in the input. Undefined when nobody remains.
 */
export function nextAdhocAdmin(remaining: { personKey: string; dateOfEntry: string }[]): string | undefined {
  let best: { personKey: string; dateOfEntry: string } | undefined;
  for (const m of remaining) {
    if (!best || (m.dateOfEntry ?? '') < (best.dateOfEntry ?? '')) best = m;
  }
  return best?.personKey;
}

/**
 * A small in-memory cache with a TTL and a hard size bound, for long-lived function instances
 * (the push gateway). Evicts the oldest insertion beyond `maxSize`. `get` returns a wrapper so a
 * cached `undefined` is still a hit. Time is a parameter.
 */
export class BoundedTtlCache<T> {
  private readonly entries = new Map<string, { value: T; expiresAt: number }>();

  public constructor(private readonly maxSize: number, private readonly ttlMs: number) {}

  public get size(): number {
    return this.entries.size;
  }

  public get(key: string, now: number): { value: T } | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (now >= hit.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return { value: hit.value };
  }

  public set(key: string, value: T, now: number, ttlMs = this.ttlMs): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: now + ttlMs });
    while (this.entries.size > this.maxSize) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

/**
 * Read one state event's content of a room via the client API with the admin token (the bot must
 * be in the room). `undefined` when the state is absent (404); any other failure THROWS, so a
 * caller that rewrites the state never mistakes an outage for «empty» and wipes it.
 */
export async function getRoomStateContent(
  roomId: string, eventType: string, adminToken: string,
): Promise<Record<string, unknown> | undefined> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${encodeURIComponent(eventType)}/`,
    { headers: { Authorization: `Bearer ${adminToken}` } },
  );
  if (resp.status === 404) return undefined;
  if (!resp.ok) throw new Error(`getRoomStateContent ${roomId} ${eventType} → ${resp.status}: ${await resp.text()}`);
  const content = await resp.json() as unknown;
  return isPlainRecord(content) ? content : undefined;
}

/** Write one state event (state_key '') as the bot. Throws on any non-2xx. */
export async function putRoomStateContent(
  roomId: string, eventType: string, content: Record<string, unknown>, adminToken: string,
): Promise<void> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${encodeURIComponent(eventType)}/`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(content),
    },
  );
  if (!resp.ok) throw new Error(`putRoomStateContent ${roomId} ${eventType} → ${resp.status}: ${await resp.text()}`);
}

/**
 * A user's global account data of `eventType` via the Synapse admin API (no user token needed).
 * Undefined when the user has none; throws on any failure (the gateway fails open on that).
 */
export async function getUserGlobalAccountData(
  matrixUserId: string, eventType: string, adminToken: string, timeoutMs = 3_000,
): Promise<Record<string, unknown> | undefined> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v1/users/${encodeURIComponent(matrixUserId)}/accountdata`,
    { headers: { Authorization: `Bearer ${adminToken}` }, signal: AbortSignal.timeout(timeoutMs) },
  );
  if (!resp.ok) throw new Error(`getUserGlobalAccountData ${matrixUserId} → ${resp.status}`);
  const body = await resp.json() as { account_data?: { global?: Record<string, unknown> } };
  const content = body.account_data?.global?.[eventType];
  return isPlainRecord(content) ? content : undefined;
}

// ---------------------------------------------------------------------------------------------
// Chat push gateway: which rooms the receiving app shows, and where a chat push leads
// (spec 1.127 2.1 / 2.3). Pure helpers first, then the two cached loaders.
// ---------------------------------------------------------------------------------------------

/**
 * Matrix `server_name` from the homeserver URL.
 * keep in sync with libs/chat/util/src/lib/chat.util.ts: serverNameOf
 */
export function serverNameOf(homeserverUrl: string): string {
  return homeserverUrl.replace(/^https?:\/\//, '').replace(/^matrix\./, '').replace(/\/+$/, '');
}

/**
 * The group okey a room alias points at (`#group_scs_notfall:host` -> `scs_notfall`), lowercased;
 * undefined for a non-group alias.
 * keep in sync with libs/chat/util/src/lib/chat.util.ts: groupKeyFromRoomAlias
 */
export function groupKeyFromRoomAlias(alias: string | undefined): string | undefined {
  const localpart = alias?.split(':')[0]?.replace(/^#/, '').toLowerCase();
  return localpart?.startsWith('group_') ? localpart.slice('group_'.length) : undefined;
}

/**
 * Deep link of a chat push: the group's `<okey>_chat` CMS page when `groupKey` names a group that
 * has one (the caller decides that, see `hasGroupChatPage` in push.ts), else the tenant's generic
 * chat page. `?selectedRoom` carries the Matrix room id either way, so the right room is
 * pre-selected whichever page opens. Shared by the video-call push and the chat push.
 */
export function chatDeepLink(roomId: string, groupKey?: string): string {
  const selected = `selectedRoom=${encodeURIComponent(roomId)}`;
  return groupKey ? `/private/${groupKey}_chat?${selected}` : `/private/chat?${selected}`;
}

/**
 * Room facts as cached per room: the DM counterpart is not a room fact — it depends on WHO
 * receives the push — so the cache holds the two joined members and each device derives its own
 * counterpart (`directCounterpartOf`).
 */
/**
 * Matrix accounts that legitimately live in every room and must never be reported/kicked.
 *
 * `okrbot` is the workflow bot (`workflow/matrix-bot.ts`): it joins a room to post an `openChat`
 * message and stays. Without it here, every room it has ever posted into reports the bot as an
 * `extra` — a stranger to prune — and `kickRoomMembers` would remove it, silently killing
 * workflow posts into that room. Found in 9 of 28 ask rooms by the 2026-09-18 audit.
 *
 * This list MIRRORS runtime identities it cannot read: the workflow bot's user id comes from
 * `whoami(MATRIX_BOT_TOKEN)`, so pointing that secret at a differently-named account silently
 * un-protects it. Keep them in step.
 */
export const SERVICE_ACCOUNT_LOCALPARTS = new Set(['bk2-bot', 'okrbot', 'bruno']);

/**
 * The members of a DM for the push gateway, mirroring the client's `MatrixDirectRoomService.isDirectRoom`
 * as far as the server can see it (spec 1.127, follow-up of phase 2): a room with a name is never a
 * DM (every group room is created with one), and service accounts (`isServiceAccount` on the client)
 * are not counterparts — so an admin or bot joined into a DM does not turn it into a group. Undefined
 * when the room is no DM: named, or not exactly 2 people besides the service accounts.
 * The client also reads `m.direct`, which is per-user account data the gateway does not read.
 */
export function dmMembersOf(roomName: string | undefined, joined: Iterable<string>): string[] | undefined {
  if ((roomName ?? '').trim().length > 0) return undefined;
  const people = [...joined].filter((id) => !SERVICE_ACCOUNT_LOCALPARTS.has(id.split(':')[0].replace(/^@/, '')));
  return people.length === 2 ? people : undefined;
}

export type CachedRoomFacts = Omit<RoomFacts, 'directCounterpart'> & {
  /** both people of a DM ({@link dmMembersOf}), only for a room without canonical alias */
  members?: string[];
};

/**
 * The DM counterpart for one pusher: the member that is not the pusher's owner. A pusher
 * registered before `matrixUserId` was put into its data falls back to the message sender — in a
 * 2-member room the sender of a pushed message is the receiver's counterpart. Undefined when the
 * room is no 2-member room or neither id is one of its members.
 */
export function directCounterpartOf(
  members: string[] | undefined,
  ownMatrixUserId: string | undefined,
  sender: string | undefined,
): string | undefined {
  if (members?.length !== 2) return undefined;
  const lower = members.map((m) => m.toLowerCase());
  if (ownMatrixUserId) {
    const own = lower.indexOf(ownMatrixUserId.toLowerCase());
    if (own >= 0) return members[1 - own];
  }
  if (sender && lower.includes(sender.toLowerCase())) return members[lower.indexOf(sender.toLowerCase())];
  return undefined;
}

/** A tenant scope older than this is reloaded once on a DM-counterpart miss (Review Focus 1). */
export const SCOPE_REFRESH_AFTER_MS = 60_000;

/**
 * Whether an unknown DM counterpart justifies reloading the tenant scope: a person who joined
 * the tenant minutes ago must not have their DMs dropped for the whole cache TTL. Only for a
 * counterpart not in `personKeys`, and only once the cached scope is older than 60 s — so a real
 * stranger costs at most one reload per minute.
 */
export function needsScopeRefresh(facts: RoomFacts | undefined, scope: TenantRoomScope, ageMs: number): boolean {
  if (!facts?.directCounterpart) return false;
  const localpart = facts.directCounterpart.split(':')[0].replace(/^@/, '').toLowerCase();
  return !scope.personKeys.has(localpart) && ageMs > SCOPE_REFRESH_AFTER_MS;
}

const GATEWAY_CACHE_TTL_MS = 5 * 60_000;
/** A failed read is cached briefly only: fail open now, retry soon, never hammer Synapse. */
const GATEWAY_FAILURE_TTL_MS = 10_000;
const SYNAPSE_READ_TIMEOUT_MS = 3_000;

/**
 * Runs `load` once per key while one is in flight: concurrent cold callers share the promise
 * (spec 1.127 M6). The entry is dropped when it settles — success lives on in the TTL cache, a
 * failure must let the next call retry.
 */
export function dedupeInFlight<T>(inFlight: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const running = inFlight.get(key);
  if (running) return running;
  const promise = load().finally(() => { inFlight.delete(key); });
  inFlight.set(key, promise);
  return promise;
}

export type CachedTenantScope = TenantRoomScope & { loadedAt: number };

const scopeCache = new BoundedTtlCache<CachedTenantScope | undefined>(200, GATEWAY_CACHE_TTL_MS);

/**
 * The rooms the app of `tenantId` shows, as the inputs of `admitsUnmarkedRoom` — read the way the
 * client sources them for `filterRoomsOfTenant`:
 *
 *  - groups = `AppStore.allGroupsAndChats()` = `groupsResource`: collection `groups`,
 *    `getSystemQuery(tenantId)` (not archived, tenants contains tenantId or 'system'), groups
 *    AND ad-hoc chats (no `kind` filter);
 *  - persons = `AppStore.allPersons()` = `personsResource`: collection `persons`, same query;
 *    okeys lowercased as the matrix-chat store does.
 *
 * keep in sync with libs/shared/feature/src/lib/app.store.ts: groupsResource, personsResource.
 * Cached 5 min per tenant; `refreshIfOlderThan` forces a reload of an older entry (DM counterpart
 * miss). `undefined` on failure (fail open), cached for 10 s.
 */
export async function loadTenantRoomScope(
  tenantId: string,
  options: { refreshIfOlderThan?: number } = {},
): Promise<CachedTenantScope | undefined> {
  const now = Date.now();
  const hit = scopeCache.get(tenantId, now);
  if (hit && !(hit.value && options.refreshIfOlderThan !== undefined && now - hit.value.loadedAt > options.refreshIfOlderThan)) {
    return hit.value;
  }
  return dedupeInFlight(scopeInFlight, tenantId, () => readTenantRoomScope(tenantId, now));
}

const scopeInFlight = new Map<string, Promise<CachedTenantScope | undefined>>();

async function readTenantRoomScope(tenantId: string, now: number): Promise<CachedTenantScope | undefined> {
  try {
    const db = getFirestore();
    // getSystemQuery(tenantId); the client's orderBy is kept so the read uses the same indexes.
    const scoped = (collection: string, orderBy: string) => db.collection(collection)
      .where('isArchived', '==', false)
      .where('tenants', 'array-contains-any', [tenantId, SYSTEM_TENANT])
      .orderBy(orderBy, 'asc');
    const [groups, persons] = await Promise.all([
      scoped('groups', 'name').select('matrixRoomId').get(),
      scoped('persons', 'lastName').select().get(),
    ]);
    const scope: CachedTenantScope = {
      groupRoomIds: new Set(groups.docs
        .map((d) => d.get('matrixRoomId') as string | undefined)
        .filter((id): id is string => !!id)),
      groupAliasLocalparts: new Set(groups.docs.map((d) => groupRoomAliasLocalpart(d.id))),
      personKeys: new Set(persons.docs.map((d) => d.id.toLowerCase())),
      serverName: serverNameOf(MATRIX_HOMESERVER),
      loadedAt: now,
    };
    scopeCache.set(tenantId, scope, now);
    return scope;
  } catch (err) {
    console.warn(`loadTenantRoomScope(${tenantId}) failed, admitting unmarked rooms:`, err);
    scopeCache.set(tenantId, undefined, now, GATEWAY_FAILURE_TTL_MS);
    return undefined;
  }
}

const roomFactsCache = new BoundedTtlCache<CachedRoomFacts | undefined>(2_000, GATEWAY_CACHE_TTL_MS);

/**
 * A room's facts for the push gateway: canonical alias and creator (`getRoomSummary`), plus — for
 * a room WITHOUT alias and name that is a DM ({@link dmMembersOf}) — its two people. Both Synapse reads
 * are bounded to 3 s. Cached 5 min per room; `undefined` when either read fails (the gateway then
 * delivers and treats the room as protected, fail open), cached for 10 s.
 */
export async function loadRoomFacts(roomId: string, adminToken: string): Promise<CachedRoomFacts | undefined> {
  const now = Date.now();
  const hit = roomFactsCache.get(roomId, now);
  if (hit) return hit.value;
  return dedupeInFlight(roomFactsInFlight, roomId, () => readRoomFacts(roomId, adminToken, now));
}

const roomFactsInFlight = new Map<string, Promise<CachedRoomFacts | undefined>>();

async function readRoomFacts(roomId: string, adminToken: string, now: number): Promise<CachedRoomFacts | undefined> {
  const fail = (why: unknown): undefined => {
    console.warn(`loadRoomFacts(${roomId}) failed, delivering:`, why);
    roomFactsCache.set(roomId, undefined, now, GATEWAY_FAILURE_TTL_MS);
    return undefined;
  };
  const summary = await getRoomSummary(roomId, adminToken);
  if (!summary) return fail('room summary unavailable');
  const facts: CachedRoomFacts = {
    roomId,
    ...(summary.canonicalAlias ? { canonicalAlias: summary.canonicalAlias } : {}),
    ...(summary.creator ? { creator: summary.creator } : {}),
  };
  if (!facts.canonicalAlias && !summary.name.trim()) {
    try {
      const members = dmMembersOf(summary.name, await getJoinedMemberIds(roomId, adminToken, SYNAPSE_READ_TIMEOUT_MS));
      if (members) facts.members = members;
    } catch (err) {
      return fail(err);
    }
  }
  roomFactsCache.set(roomId, facts, now);
  return facts;
}
