// apps/functions/src/matrix-simple/rooms.ts
//
// Group-room lifecycle and admin room management: resolve/create, access,
// invite/kick, rename, list, details, members, delete, aliases.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';

import {
  matrixAdminToken,
  MATRIX_HOMESERVER,
  requireUserPersonKey,
  requireRole,
  ensureMatrixUserExists,
  resolveGroupRoom,
  resolveChatRoomForPerson,
  activeGroupMemberKeys,
  ensureAdminInRoom,
  ensurePersonInRoom,
  forceJoinUserToRoom,
  kickUserFromRoom,
  requireParam,
  checkRateLimit,
  serverHostname,
  requireRoomInTenant,
  getRoomTenantsBatch,
  getUserTenants,
  roomAdmitsTenant,
} from './shared';
import { fetchBotUserId, isPersonalNotesRoom, requireNotPersonalNotesRoom } from './notes-room';

import { onSecureCall } from '../_shared/secure-call';
/**
 * Matrix power level a caller must hold to ring a kiosk device. 100 = room admin.
 * Kept in sync with KIOSK_CALLER_MIN_POWER_LEVEL in `@okr/chat-data-access`, which is the
 * kiosk client's local mirror of this rule (libs cannot be imported here).
 */
const KIOSK_ADMIN_POWER_LEVEL = 100;

/**
 * Request access to the Matrix room for a specific group.
 *
 * The caller must be authenticated with Firebase. The function looks up the
 * Matrix room by the group ID (searching by room name, then by canonical alias),
 * creates it if it doesn't exist yet, and force-joins the caller using the
 * Synapse admin "join" API so no manual invite-accept is needed.
 *
 * Call this from the client whenever the user opens a group chat tab and the
 * room is not yet in their joined-rooms list.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleRequestGroupRoomAccess(request: CallableRequest<any>): Promise<{ roomId: string; joined: boolean }> {
  const firebaseUid = request.auth?.uid;
  if (!firebaseUid) {
    throw new HttpsError('unauthenticated', 'Not authenticated with Firebase');
  }

  const { groupId } = request.data as { groupId: string };
  if (!groupId) {
    throw new HttpsError('invalid-argument', 'groupId is required');
  }

  // Authorization: the only requirement for group-chat access is being a provisioned
  // system user. Group chats legitimately include non-members and past-members (e.g.
  // training-course participants), so membership is NOT required. SEC-1 (invite-only
  // rooms) ensures non-system Matrix accounts still cannot reach the room.
  // SEC-3: the localpart MUST come from the personKey — no UID fallback, or this
  // becomes a second avenue for duplicate `@<uid>` accounts (S1).
  checkRateLimit(firebaseUid, 'requestGroupRoomAccess', 30);
  // Raw (case-sensitive) key for Firestore lookups, lowercased for the Matrix localpart.
  const personKey = await requireUserPersonKey(firebaseUid, 'requestGroupRoomAccess');
  const localpart = personKey.toLowerCase();

  const hostname = new URL(MATRIX_HOMESERVER).hostname.replace('matrix.', '');
  const matrixUserId = `@${localpart}:${hostname}`;
  const adminToken = matrixAdminToken.value();

  console.log(`requestGroupRoomAccess: uid=${firebaseUid}, matrixUserId=${matrixUserId}, groupId=${groupId}`);

  // Ensure the Matrix account exists (first chat access provisions it)
  await ensureMatrixUserExists(matrixUserId, adminToken, { firebaseUid });

  // `chatMode` decides what a NON-member gets (members always land in the shared room):
  //  - 'shared'  (default): force-joined into the group room — open, topical rooms.
  //  - 'ask':    their own room with the whole group — reachable by all, confidential
  //              per requester (Notfall, Support, Vorstand, Kommissionen).
  //  - 'members': refused. The room mirrors the member list exactly (a boat crew).
  //
  // 'shared' and 'ask' admit non-members PERMANENTLY — nothing here or elsewhere ever
  // removes them again, which is why a group room drifts from its member list. That is
  // deliberate for course participants; 'members' is the opt-out for groups where it is not.
  //
  // 'members' groups are closed and need the explicit permission check below — the room
  // resolution further down (`resolveChatRoomForPerson`) never denies access, it only
  // picks which room a member/admin lands in.
  const groupData = (await getFirestore().collection('groups').doc(groupId).get()).data();
  const chatMode = (groupData?.['chatMode'] as string) ?? 'shared';
  if (chatMode === 'members') {
    const memberKeys = await activeGroupMemberKeys(groupId);
    // A group admin without a membership must not be locked out of their own group's chat.
    const admins = (groupData?.['admins'] ?? []) as Array<{ key?: string }>;
    const isMember =
      memberKeys.some((k) => k.toLowerCase() === localpart) ||
      admins.some((a) => a.key?.toLowerCase() === localpart);
    if (!isMember) {
      console.warn(`requestGroupRoomAccess: ${matrixUserId} has no membership in closed group ${groupId}`);
      throw new HttpsError('permission-denied', `Group ${groupId} is members-only.`);
    }
  }

  const roomId = await resolveChatRoomForPerson(groupId, personKey, hostname, adminToken, { create: true });
  if (!roomId) throw new HttpsError('not-found', `No room for group ${groupId}`);

  // Steps 3-6 (provision, get the admin in, invite, force-join) are shared with the
  // workflow outbox's openChat action — see ensurePersonInRoom.
  try {
    await ensurePersonInRoom(roomId, personKey, hostname, adminToken);
  } catch (error) {
    const errText = error instanceof Error ? error.message : String(error);
    console.error(`requestGroupRoomAccess: Admin join failed for ${matrixUserId} in room ${roomId}: ${errText}`);
    throw new HttpsError('internal', `Room access denied for group ${groupId}: ${errText}`);
  }

  console.log(`requestGroupRoomAccess: User ${matrixUserId} joined room ${roomId} for group ${groupId}`);
  return { roomId, joined: true };
}

export const requestGroupRoomAccess = onSecureCall('requestGroupRoomAccess',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleRequestGroupRoomAccess,
);

/**
 * Invite a specific person (by personKey) to the Matrix room of a group.
 * Called server-side when a new group membership is created, so the member
 * gets access to the group chat immediately without having to open the chat tab first.
 * Provisions the Matrix user account if it doesn't exist yet.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleInvitePersonToGroupRoom(request: CallableRequest<any>): Promise<{ roomId: string; joined: boolean }> {
  // Group-membership management — performed by member/group admins.
  await requireRole(request, 'invitePersonToGroupRoom', ['admin', 'memberAdmin', 'groupAdmin']);

  const { groupId, personKey } = request.data as { groupId: string; personKey: string };
  requireParam(groupId, 'groupId');
  requireParam(personKey, 'personKey');

  const hostname = new URL(MATRIX_HOMESERVER).hostname.replace('matrix.', '');
  const matrixUserId = `@${personKey.toLowerCase()}:${hostname}`;
  const adminToken = matrixAdminToken.value();

  console.log(`invitePersonToGroupRoom: groupId=${groupId}, personKey=${personKey}, matrixUserId=${matrixUserId}`);

  // Step 1: Provision the Matrix user if needed
  await ensureMatrixUserExists(matrixUserId, adminToken, { personKey });

  // Step 2: Resolve (or create) the group's room — single source of truth (fixes S5)
  const roomId = await resolveGroupRoom(groupId, hostname, adminToken, { create: true });
  if (!roomId) throw new HttpsError('internal', `No room for group ${groupId}`);

  // Step 3: Ensure admin is in the room, then force-join the person (ARCH-5 helpers)
  await ensureAdminInRoom(roomId, adminToken);
  await forceJoinUserToRoom(roomId, matrixUserId, adminToken);

  console.log(`invitePersonToGroupRoom: ${matrixUserId} joined room ${roomId}`);
  return { roomId, joined: true };
}

export const invitePersonToGroupRoom = onSecureCall('invitePersonToGroupRoom',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleInvitePersonToGroupRoom,
);

/**
 * Remove a specific person (by personKey) from the Matrix room of a group.
 * Called when a group membership is ended so the member loses access to the group chat.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleKickPersonFromGroupRoom(request: CallableRequest<any>): Promise<{ roomId: string; kicked: boolean }> {
  // Group-membership management — performed by member/group admins.
  await requireRole(request, 'kickPersonFromGroupRoom', ['admin', 'memberAdmin', 'groupAdmin']);

  const { groupId, personKey } = request.data as { groupId: string; personKey: string };
  requireParam(groupId, 'groupId');
  requireParam(personKey, 'personKey');

  const hostname = new URL(MATRIX_HOMESERVER).hostname.replace('matrix.', '');
  const matrixUserId = `@${personKey.toLowerCase()}:${hostname}`;
  const adminToken = matrixAdminToken.value();

  console.log(`kickPersonFromGroupRoom: groupId=${groupId}, personKey=${personKey}, matrixUserId=${matrixUserId}`);

  // Step 1: Resolve the group's room (do not create — nothing to kick from if absent)
  const roomId = await resolveGroupRoom(groupId, hostname, adminToken, { create: false });
  if (!roomId) {
    console.warn(`kickPersonFromGroupRoom: No room found for group "${groupId}", nothing to kick from`);
    return { roomId: '', kicked: false };
  }

  // Step 2: Ensure admin is in the room, then kick (ARCH-5 helpers; M_NOT_IN_ROOM tolerated)
  await ensureAdminInRoom(roomId, adminToken);
  const kicked = await kickUserFromRoom(roomId, matrixUserId, adminToken, 'Membership ended');
  console.log(`kickPersonFromGroupRoom: ${matrixUserId} ${kicked ? 'kicked from' : 'was not in'} room ${roomId}`);
  return { roomId, kicked };
}

export const kickPersonFromGroupRoom = onSecureCall('kickPersonFromGroupRoom',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleKickPersonFromGroupRoom,
);

/**
 * Rename an existing Matrix room for a given group.
 * Finds the room by alias (#group_<groupId>:<hostname>) or by name search,
 * ensures the admin is in the room, then updates the m.room.name state event.
 * Optionally also registers a canonical alias for the new name.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleRenameMatrixRoom(request: CallableRequest<any>): Promise<{ roomId: string; name: string }> {
  const uid = await requireRole(request, 'renameMatrixRoom', ['admin']);

  // Accepts EITHER a roomId (AOC's room list, which knows no group) or a groupId. The AOC
  // room actions always send roomId; requiring groupId is what made every rename from that
  // screen fail with 400 invalid-argument.
  const { groupId, roomId: roomIdArg, name } = request.data as { groupId?: string; roomId?: string; name: string };
  requireParam(name, 'name');
  if (!groupId && !roomIdArg) throw new HttpsError('invalid-argument', 'Either roomId or groupId is required');

  const adminToken = matrixAdminToken.value();
  const hostname = new URL(MATRIX_HOMESERVER).hostname.replace('matrix.', '');

  // Step 1: Resolve the room — given directly, or via the group (do not create)
  const roomId = roomIdArg ?? await resolveGroupRoom(groupId!, hostname, adminToken, { create: false });
  if (!roomId) throw new HttpsError('not-found', `No room found for group "${groupId}"`);

  // The AOC room list sends a raw roomId, so the group document never constrains which room
  // this reaches — gate on the room's own marker, which covers both entry shapes.
  await requireRoomInTenant(roomId, uid, 'renameMatrixRoom', adminToken);

  // Step 2: Ensure the admin is in the room (needed to send state events; ARCH-5 helper)
  await ensureAdminInRoom(roomId, adminToken);

  // Step 3: Set the room name via m.room.name state event
  const nameResp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.name`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }
  );
  if (!nameResp.ok) {
    throw new HttpsError('internal', `Failed to rename room ${roomId}: ${await nameResp.text()}`);
  }

  console.log(`renameMatrixRoom: Room ${roomId} renamed to "${name}"`);
  return { roomId, name };
}

export const renameMatrixRoom = onSecureCall('renameMatrixRoom',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleRenameMatrixRoom,
);

export interface AdminRoom {
  roomId: string;
  name: string;
  canonicalAlias?: string;
  joinedMembers: number;
  creator?: string;
  public: boolean;
  /**
   * Label for a room that carries no `m.room.name` — `DM: Anna Muster ↔ Bruno Kaiser`, or
   * `Raum: …` for a nameless multi-person room. Derived for display only, NEVER written to
   * room state: a DM has no name by design (each side shows the other person), and our own
   * client treats "has a name" as "is not a DM" (isDirectRoom), so naming one would make it
   * render as a group room.
   */
  derivedName?: string;
}

/**
 * List Matrix rooms. If personKey is given, returns only rooms where that person
 * is a member. Otherwise returns all rooms in the installation (up to 1000).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleListMatrixRooms(request: CallableRequest<any>): Promise<{ rooms: AdminRoom[]; total: number }> {
  const uid = await requireRole(request, 'listMatrixRooms', ['admin']);

  const { personKey } = request.data as { personKey?: string };
  const adminToken = matrixAdminToken.value();
  const callerTenants = await getUserTenants(uid);

  /**
   * Reduce a homeserver-global listing to what this tenant may see.
   *
   * `/_synapse/admin/v1/rooms` returns EVERY room on the homeserver, so an elab admin was
   * handed scs's full room inventory — names, aliases, member counts, creators — and the
   * room ids that every other callable in this file then accepts. Filtering here is what
   * makes those per-room gates meaningful rather than merely correct.
   *
   * Unmarked rooms are kept and flagged (see roomAdmitsTenant): they are already visible in
   * every tenant, and this listing is where an admin finds them to run the backfill.
   */
  const scopeToTenant = async (allRooms: AdminRoom[]): Promise<AdminRoom[]> => {
    // Genuine «Notizen an mich» rooms carry the tenant marker but are nobody's admin business.
    // Only a #notes_ alias triggers the check; a check that fails keeps the room listed —
    // listing exposes no content, and reading/deleting still fail closed per room.
    const candidates = allRooms.filter(r => r.canonicalAlias?.startsWith('#notes_'));
    const personal = new Set<string>();
    if (candidates.length > 0) {
      const botUserId = await fetchBotUserId(adminToken).catch(() => undefined);
      if (botUserId) {
        await Promise.all(candidates.map(async (r) => {
          const isPersonal = await isPersonalNotesRoom(r.roomId, r.canonicalAlias, adminToken, botUserId).catch(() => false);
          if (isPersonal) personal.add(r.roomId);
        }));
      }
    }
    const rooms = allRooms.filter(r => !personal.has(r.roomId));
    const markers = await getRoomTenantsBatch(rooms.map(r => r.roomId), adminToken);
    const kept = rooms.filter(r => roomAdmitsTenant(markers.get(r.roomId) ?? [], callerTenants));
    const unmarked = kept.filter(r => (markers.get(r.roomId) ?? []).length === 0).length;
    if (kept.length !== rooms.length || unmarked > 0) {
      console.warn(`listMatrixRooms: ${rooms.length} rooms on the homeserver, ${kept.length} for ${callerTenants.join(',')}, ${unmarked} unmarked`);
    }
    return kept;
  };

  // Helper: fetch all rooms from the admin API (paginated, max 1000)
  async function fetchAllRooms(): Promise<AdminRoom[]> {
    const rooms: AdminRoom[] = [];
    let from = 0;
    const limit = 100;

    while (true) {
      const resp = await fetch(
        `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms?limit=${limit}&from=${from}`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      if (!resp.ok) throw new HttpsError('internal', `Failed to list rooms: ${await resp.text()}`);
      const data = await resp.json() as {
        rooms: Array<{ room_id: string; name: string; canonical_alias?: string; joined_members: number; creator?: string; public: boolean }>;
        next_batch?: number;
        total_rooms: number;
      };
      for (const r of data.rooms) {
        rooms.push({ roomId: r.room_id, name: r.name, canonicalAlias: r.canonical_alias, joinedMembers: r.joined_members, creator: r.creator, public: r.public });
      }
      if (!data.next_batch || rooms.length >= 1000) break;
      from = data.next_batch;
    }
    return rooms;
  }

  if (personKey) {
    const hostname = new URL(MATRIX_HOMESERVER).hostname.replace('matrix.', '');
    const matrixUserId = `@${personKey.toLowerCase()}:${hostname}`;

    // Get the room IDs the user belongs to
    const joinedResp = await fetch(
      `${MATRIX_HOMESERVER}/_synapse/admin/v1/users/${encodeURIComponent(matrixUserId)}/joined_rooms`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    if (!joinedResp.ok) {
      if (joinedResp.status === 404) return { rooms: [], total: 0 }; // user not found
      throw new HttpsError('internal', `Failed to get joined rooms for ${matrixUserId}: ${await joinedResp.text()}`);
    }
    const { joined_rooms: joinedRoomIds } = await joinedResp.json() as { joined_rooms: string[]; total: number };
    if (joinedRoomIds.length === 0) return { rooms: [], total: 0 };

    // Fetch details for each joined room via the per-room admin endpoint
    const joinedSet = new Set(joinedRoomIds);
    const allRooms = await fetchAllRooms();
    const filtered = await scopeToTenant(allRooms.filter(r => joinedSet.has(r.roomId)));
    await addDerivedNames(filtered, adminToken);
    return { rooms: filtered, total: filtered.length };
  }

  const rooms = await scopeToTenant(await fetchAllRooms());
  await addDerivedNames(rooms, adminToken);
  return { rooms, total: rooms.length };
}

export const listMatrixRooms = onSecureCall('listMatrixRooms',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleListMatrixRooms,
);


/** Service/bot accounts that must not appear in a derived room label. */
const LABEL_HIDDEN_LOCALPARTS = new Set(['bk2-bot', 'baibot', 'signalbot']);

/**
 * Fill `derivedName` on every room that has no `m.room.name`, so the admin room list shows
 * "DM: Anna Muster ↔ Bruno Kaiser" instead of a blank row and an opaque room id.
 *
 * A Matrix localpart IS the person okey (lowercased), so one read of `persons` resolves every
 * member to a real name. Bridge puppets (`@signal_…`) have no person, so they fall back to their
 * Matrix profile display name — mautrix fills it with the real contact name, which turns
 * "DM: signal_9f3a-…" into "DM: Maria Gauer". Mutates `rooms` in place; failures are swallowed —
 * a missing label must never fail the list.
 */
async function addDerivedNames(rooms: AdminRoom[], adminToken: string): Promise<void> {
  const unnamed = rooms.filter(r => !r.name).slice(0, 120);
  if (!unnamed.length) return;
  try {
    // Project to the two name fields: a full read of `persons` (every tenant, every field)
    // was what pushed matrixAdmin past its 256 MiB limit on the unfiltered list (SCS-K1).
    const personsSnap = await getFirestore().collection('persons').select('firstName', 'lastName').get();
    const nameByKey = new Map<string, string>();
    for (const doc of personsSnap.docs) {
      const full = [doc.get('firstName'), doc.get('lastName')].filter(Boolean).join(' ').trim();
      if (full) nameByKey.set(doc.id.toLowerCase(), full);
    }

    // Matrix profile lookups for members that are not okr persons (bridge puppets), cached
    // per localpart because the same contact recurs across rooms. The promise is cached, not
    // the value, so rooms resolving in parallel share one request per contact.
    const profileCache = new Map<string, Promise<string>>();
    const resolveProfile = (localpart: string): Promise<string> => {
      let pending = profileCache.get(localpart);
      if (!pending) {
        pending = (async () => {
          try {
            const userId = `@${localpart}:${serverHostname()}`;
            const resp = await fetch(
              `${MATRIX_HOMESERVER}/_matrix/client/v3/profile/${encodeURIComponent(userId)}/displayname`,
              { headers: { Authorization: `Bearer ${adminToken}` } }
            );
            if (resp.ok) return (await resp.json() as { displayname?: string }).displayname || localpart;
          } catch { /* keep the localpart */ }
          return localpart;
        })();
        profileCache.set(localpart, pending);
      }
      return pending;
    };

    // Bounded fan-out (like getRoomTenantsBatch): 120 rooms at once, each with its own
    // member list and profile lookups in flight, was the other half of the OOM (SCS-K1).
    const queue = [...unnamed];
    const labelRoom = async (room: AdminRoom): Promise<void> => {
      const resp = await fetch(
        `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(room.roomId)}/members`,
        { headers: { Authorization: `Bearer ${adminToken}` } }
      );
      if (!resp.ok) return;
      const { members } = await resp.json() as { members: string[] };
      const localparts = members
        .map(m => m.split(':')[0].replace(/^@/, '').toLowerCase())
        .filter(localpart => !LABEL_HIDDEN_LOCALPARTS.has(localpart));
      const labels = await Promise.all(
        localparts.map(async localpart => nameByKey.get(localpart) ?? await resolveProfile(localpart))
      );
      if (!labels.length) return;
      room.derivedName = labels.length <= 2
        ? `DM: ${labels.join(' ↔ ')}`
        : `Raum: ${labels.slice(0, 3).join(', ')}${labels.length > 3 ? ` (+${labels.length - 3})` : ''}`;
    };
    await Promise.all(Array.from({ length: Math.min(8, queue.length) }, async () => {
      for (let room = queue.shift(); room !== undefined; room = queue.shift()) {
        await labelRoom(room).catch(() => undefined);
      }
    }));
  } catch (err) {
    console.warn('addDerivedNames: could not derive room labels:', err);
  }
}

export interface RoomDetails {
  id: string;
  name: string;
  normalizedName: string;
  isDirect: boolean;        // always false server-side; DM info lives in client account data
  isPublic: boolean;
  creator: string;
  avatarUrl?: string;
  aliases: string[];
  topic?: string;
  numberOfJoinedMembers: number;
  numberOfInvitedMembers: number;
}

export interface RoomMemberInfo {
  userId: string;
  displayName: string;
  avatarUrl?: string;
  membership: string;
  powerLevel: number;
}

export interface MemberDetails {
  userId: string;
  name: string;
  rawDisplayName: string;
  powerLevel: number;       // 0 when no roomId provided
  membership?: string;      // only available when roomId provided
  avatarUrl?: string;
}

/**
 * Return details for a single Matrix room.
 * Combines the admin rooms endpoint with the room state to populate all fields.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleGetRoomDetails(request: CallableRequest<any>): Promise<RoomDetails> {
  const uid = await requireRole(request, 'getRoomDetails', ['admin']);
  const { roomId } = request.data as { roomId: string };
  requireParam(roomId, 'roomId');

  const adminToken = matrixAdminToken.value();
  await requireRoomInTenant(roomId, uid, 'getRoomDetails', adminToken);

  // Basic room info
  const infoResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  if (!infoResp.ok) throw new HttpsError('not-found', `Room not found: ${await infoResp.text()}`);
  const info = await infoResp.json() as {
    room_id: string; name: string; canonical_alias?: string;
    joined_members: number; creator: string; public: boolean;
  };

  // Room state events — avatar, topic, aliases, invited member count
  const stateResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/state`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  let avatarUrl: string | undefined;
  let topic: string | undefined;
  const aliases: string[] = [];
  let numberOfInvitedMembers = 0;

  if (stateResp.ok) {
    const stateData = await stateResp.json() as { state: Array<{ type: string; state_key: string; content: Record<string, unknown> }> };
    for (const event of stateData.state ?? []) {
      if (event.type === 'm.room.avatar' && event.state_key === '') avatarUrl = event.content['url'] as string | undefined;
      if (event.type === 'm.room.topic' && event.state_key === '') topic = event.content['topic'] as string | undefined;
      if (event.type === 'm.room.aliases') aliases.push(...((event.content['aliases'] as string[]) ?? []));
      if (event.type === 'm.room.member' && event.content['membership'] === 'invite') numberOfInvitedMembers++;
    }
    if (info.canonical_alias && !aliases.includes(info.canonical_alias)) aliases.unshift(info.canonical_alias);
  }

  return {
    id: info.room_id,
    name: info.name ?? '',
    normalizedName: (info.name ?? '').toLowerCase().trim(),
    isDirect: false,
    isPublic: info.public ?? false,
    creator: info.creator ?? '',
    avatarUrl,
    aliases,
    topic,
    numberOfJoinedMembers: info.joined_members ?? 0,
    numberOfInvitedMembers,
  };
}

export const getRoomDetails = onSecureCall('getRoomDetails',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleGetRoomDetails,
);

/**
 * Return all members of a Matrix room with their display name, avatar,
 * membership status, and power level — all derived from room state in one request.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleGetAllMembersFromRoom(request: CallableRequest<any>): Promise<{ members: RoomMemberInfo[]; total: number }> {
  const uid = await requireRole(request, 'getAllMembersFromRoom', ['admin']);
  const { roomId } = request.data as { roomId: string };
  requireParam(roomId, 'roomId');

  const adminToken = matrixAdminToken.value();
  await requireRoomInTenant(roomId, uid, 'getAllMembersFromRoom', adminToken);
  const stateResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/state`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  if (!stateResp.ok) throw new HttpsError('internal', `Failed to get room state: ${await stateResp.text()}`);

  const stateData = await stateResp.json() as { state: Array<{ type: string; state_key: string; content: Record<string, unknown> }> };
  const events = stateData.state ?? [];

  // Extract power levels (single event, state_key = '')
  const powerEvent = events.find(e => e.type === 'm.room.power_levels' && e.state_key === '');
  const userPowerLevels = (powerEvent?.content?.['users'] ?? {}) as Record<string, number>;
  const defaultPowerLevel = (powerEvent?.content?.['users_default'] ?? 0) as number;

  // Build member list from m.room.member state events
  const members: RoomMemberInfo[] = events
    .filter(e => e.type === 'm.room.member' && ['join', 'invite', 'ban'].includes(e.content['membership'] as string))
    .map(e => ({
      userId: e.state_key,
      displayName: (e.content['displayname'] as string | undefined) ?? e.state_key.split(':')[0].substring(1),
      avatarUrl: (e.content['avatar_url'] as string | undefined),
      membership: (e.content['membership'] as string),
      powerLevel: userPowerLevels[e.state_key] ?? defaultPowerLevel,
    }));

  return { members, total: members.length };
}

export const getAllMembersFromRoom = onSecureCall('getAllMembersFromRoom',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleGetAllMembersFromRoom,
);

/**
 * Return profile details for a Matrix user.
 * If roomId is also provided, the power level and membership are resolved from that room's state.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleGetMemberDetails(request: CallableRequest<any>): Promise<MemberDetails> {
  const uid = await requireRole(request, 'getMemberDetails', ['admin']);
  const { userId, roomId } = request.data as { userId: string; roomId?: string };
  requireParam(userId, 'userId');

  const adminToken = matrixAdminToken.value();
  // Only the room-scoped half needs a gate: the profile itself is a person's display name
  // and avatar, and persons are deliberately shared across tenants. The power level and
  // membership below, however, are room state.
  if (roomId) await requireRoomInTenant(roomId, uid, 'getMemberDetails', adminToken);

  // User profile from admin API
  const userResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v2/users/${encodeURIComponent(userId)}`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  if (!userResp.ok) throw new HttpsError('not-found', `User not found: ${await userResp.text()}`);
  const user = await userResp.json() as { displayname?: string; avatar_url?: string };
  const displayName = user.displayname ?? userId.split(':')[0].substring(1);

  // Room-specific data (power level and membership) — only if roomId provided
  let powerLevel = 0;
  let membership: string | undefined;

  if (roomId) {
    const stateResp = await fetch(
      `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/state`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    );
    if (stateResp.ok) {
      const stateData = await stateResp.json() as { state: Array<{ type: string; state_key: string; content: Record<string, unknown> }> };
      const events = stateData.state ?? [];
      const powerEvent = events.find(e => e.type === 'm.room.power_levels' && e.state_key === '');
      const userPowerLevels = (powerEvent?.content?.['users'] ?? {}) as Record<string, number>;
      const defaultPowerLevel = (powerEvent?.content?.['users_default'] ?? 0) as number;
      powerLevel = userPowerLevels[userId] ?? defaultPowerLevel;
      const memberEvent = events.find(e => e.type === 'm.room.member' && e.state_key === userId);
      membership = memberEvent?.content?.['membership'] as string | undefined;
    }
  }

  return {
    userId,
    name: displayName,
    rawDisplayName: displayName,
    powerLevel,
    membership,
    avatarUrl: user.avatar_url,
  };
}

export const getMemberDetails = onSecureCall('getMemberDetails',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleGetMemberDetails,
);

export interface RoomMessageInfo {
  eventId: string;
  /** Matrix user id of the sender, e.g. '@kaiser:bkchat.etke.host'. */
  sender: string;
  /** The sender's display name in this room, falling back to the localpart. */
  senderName: string;
  /** Plain-text body. Empty for an event whose content was redacted. */
  body: string;
  /** 'm.text', 'm.image', 'm.file', 'm.audio', 'm.video', 'm.location', ... */
  msgtype: string;
  /** mxc:// URI for a media message; the client resolves it with the admin token. */
  url?: string;
  /** origin_server_ts, milliseconds since epoch. */
  timestamp: number;
  isRedacted: boolean;
}

/**
 * Read a room's message history WITHOUT joining it — the admin's read-only window into a
 * closed group chat.
 *
 * This exists because `requestGroupRoomAccess` deliberately refuses a tenant admin who is
 * not a member of a `chatMode: 'members'` group: that call force-joins, and a force-join is
 * itself an event — the admin would appear in a boat crew's room, permanently and visibly,
 * and start receiving its notifications. Reading through the Synapse admin API leaves no
 * trace in the room and changes no membership, which is the whole point.
 *
 * Paginates BACKWARDS from the live end (`dir=b`), so `messages[0]` is the newest. Pass the
 * previous response's `end` back as `from` to walk further into the past.
 *
 * Gated exactly like every other AOC room tool: the 'admin' role plus requireRoomInTenant,
 * so an admin of one tenant can never read another tenant's room.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleGetRoomMessages(request: CallableRequest<any>): Promise<{ messages: RoomMessageInfo[]; end?: string }> {
  const uid = await requireRole(request, 'getRoomMessages', ['admin']);
  const { roomId, limit, from } = request.data as { roomId: string; limit?: number; from?: string };
  requireParam(roomId, 'roomId');

  const adminToken = matrixAdminToken.value();
  await requireRoomInTenant(roomId, uid, 'getRoomMessages', adminToken);
  await requireNotPersonalNotesRoom(roomId, 'getRoomMessages', adminToken);

  // Synapse caps this server-side too; bound it here so one call cannot pull a whole room.
  const pageSize = Math.min(Math.max(limit ?? 50, 1), 200);
  const params = new URLSearchParams({ limit: String(pageSize), dir: 'b' });
  if (from) params.set('from', from);

  const [msgResp, stateResp] = await Promise.all([
    fetch(
      `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/messages?${params}`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    ),
    fetch(
      `${MATRIX_HOMESERVER}/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/state`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    ),
  ]);
  if (!msgResp.ok) throw new HttpsError('internal', `Failed to read messages: ${await msgResp.text()}`);

  // Display names come from the room's member state, not from each event: an event carries
  // the name the sender had WHEN THEY SENT IT, so a renamed person would show under two
  // names in one timeline.
  const names = new Map<string, string>();
  if (stateResp.ok) {
    const stateData = await stateResp.json() as { state: Array<{ type: string; state_key: string; content: Record<string, unknown> }> };
    for (const e of stateData.state ?? []) {
      if (e.type !== 'm.room.member') continue;
      const displayName = e.content['displayname'] as string | undefined;
      if (displayName) names.set(e.state_key, displayName);
    }
  }

  const data = await msgResp.json() as {
    chunk?: Array<{
      event_id: string;
      type: string;
      sender: string;
      origin_server_ts: number;
      content?: Record<string, unknown>;
      unsigned?: Record<string, unknown>;
    }>;
    end?: string;
  };

  const messages: RoomMessageInfo[] = (data.chunk ?? [])
    .filter(e => e.type === 'm.room.message')
    .map(e => {
      const content = e.content ?? {};
      // A redacted event keeps its place in the timeline with an empty content object —
      // show it as redacted rather than dropping it, so a deletion stays visible to the admin.
      const isRedacted = !!e.unsigned?.['redacted_because'] || Object.keys(content).length === 0;
      return {
        eventId: e.event_id,
        sender: e.sender,
        senderName: names.get(e.sender) ?? e.sender.split(':')[0].substring(1),
        body: (content['body'] as string | undefined) ?? '',
        msgtype: (content['msgtype'] as string | undefined) ?? 'm.text',
        url: content['url'] as string | undefined,
        timestamp: e.origin_server_ts,
        isRedacted,
      };
    });

  console.log(`getRoomMessages: uid ${uid} read ${messages.length} messages of ${roomId}`);
  return { messages, end: data.end };
}

export const getRoomMessages = onSecureCall('getRoomMessages',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleGetRoomMessages,
);

/**
 * Delete (purge) a Matrix room by its room ID.
 * Kicks all members, removes the room from all local users' room lists,
 * and purges all events from the Synapse database.
 * The deletion runs asynchronously on Synapse; this function returns the delete_id.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleDeleteMatrixRoom(request: CallableRequest<any>): Promise<{ deleteId: string }> {
  const uid = await requireRole(request, 'deleteMatrixRoom', ['admin']);

  const { roomId } = request.data as { roomId: string };
  requireParam(roomId, 'roomId');

  const adminToken = matrixAdminToken.value();
  // The most destructive callable in this file: DELETE + purge is irreversible, and the
  // Synapse admin API is homeserver-global. Without this, an admin of one tenant could
  // destroy another tenant's chat history.
  await requireRoomInTenant(roomId, uid, 'deleteMatrixRoom', adminToken);
  await requireNotPersonalNotesRoom(roomId, 'deleteMatrixRoom', adminToken);

  console.log(`deleteMatrixRoom: deleting room ${roomId}`);

  // Synapse removed `POST /_synapse/admin/v1/rooms/<id>/delete` — it answers M_UNRECOGNIZED
  // ("Unrecognized request", HTTP 404), which this function reported as a bare 500. The
  // replacement is the async v2 endpoint; it returns a delete_id to poll, same as before.
  const deleteResp = await fetch(
    `${MATRIX_HOMESERVER}/_synapse/admin/v2/rooms/${encodeURIComponent(roomId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        block: false,
        purge: true,
        message: 'Room deleted by administrator',
      }),
    }
  );

  if (!deleteResp.ok) {
    throw new HttpsError('internal', `Failed to delete room ${roomId}: ${await deleteResp.text()}`);
  }

  const data = await deleteResp.json() as { delete_id: string };
  console.log(`deleteMatrixRoom: room ${roomId} queued for deletion (delete_id=${data.delete_id})`);
  return { deleteId: data.delete_id };
}

export const deleteMatrixRoom = onSecureCall('deleteMatrixRoom',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleDeleteMatrixRoom,
);

/**
 * Add a local room alias to a Matrix room.
 * The alias will be in the form #aliasName:homeserver
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleAddMatrixRoomAlias(request: CallableRequest<any>): Promise<{ alias: string }> {
  const uid = await requireRole(request, 'addMatrixRoomAlias', ['admin']);

  const { roomId, aliasName } = request.data as { roomId: string; aliasName: string };
  requireParam(roomId, 'roomId');
  requireParam(aliasName, 'aliasName');

  await requireRoomInTenant(roomId, uid, 'addMatrixRoomAlias', matrixAdminToken.value());

  const hostname = new URL(MATRIX_HOMESERVER).hostname.replace('matrix.', '');
  // Sanitise: lowercase, replace spaces with hyphens, strip disallowed chars
  const sanitised = aliasName.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_.-]/g, '');
  const fullAlias = `#${sanitised}:${hostname}`;
  const adminToken = matrixAdminToken.value();

  console.log(`addMatrixRoomAlias: adding alias ${fullAlias} to room ${roomId}`);

  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/directory/room/${encodeURIComponent(fullAlias)}`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ room_id: roomId }),
    }
  );

  if (!resp.ok) {
    throw new HttpsError('internal', `Failed to add alias ${fullAlias} to room ${roomId}: ${await resp.text()}`);
  }

  console.log(`addMatrixRoomAlias: alias ${fullAlias} added to room ${roomId}`);
  return { alias: fullAlias };
}

export const addMatrixRoomAlias = onSecureCall('addMatrixRoomAlias',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleAddMatrixRoomAlias,
);

/**
 * Lock a kiosk call room down so that only admins can ring the kiosk device.
 *
 * A kiosk device answers incoming calls automatically (it is unattended, nobody can tap
 * "answer"), so "who may call it" is a security boundary, not a UI preference. The client-side
 * check in MatrixCallService is defence in depth; THIS is the enforcement: the homeserver
 * rejects an `m.call.invite` from anyone below power level 100, so a non-admin member of the
 * room — or a tampered client — cannot make the kiosk's camera and microphone go live.
 *
 * Idempotent: run it again after adding an admin. Existing power levels are merged, so any
 * unrelated per-user levels the room already carries survive.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function handleSetKioskCallRoomPolicy(request: CallableRequest<any>): Promise<{ roomId: string; adminUserIds: string[] }> {
  const uid = await requireRole(request, 'setKioskCallRoomPolicy', ['admin']);

  const { roomId, adminPersonKeys, kioskPersonKey } = request.data as {
    roomId: string;
    adminPersonKeys: string[];
    kioskPersonKey: string;
  };
  requireParam(roomId, 'roomId');
  requireParam(kioskPersonKey, 'kioskPersonKey');
  if (!Array.isArray(adminPersonKeys) || adminPersonKeys.length === 0) {
    throw new HttpsError('invalid-argument', 'adminPersonKeys must be a non-empty array');
  }

  const hostname = serverHostname();
  const adminToken = matrixAdminToken.value();
  await requireRoomInTenant(roomId, uid, 'setKioskCallRoomPolicy', adminToken);

  const mxid = (personKey: string) => `@${personKey.toLowerCase()}:${hostname}`;
  const adminUserIds = adminPersonKeys.map(key => mxid(requireParam(key, 'adminPersonKey')));

  await ensureAdminInRoom(roomId, adminToken);

  // Merge into the room's current power levels rather than overwriting them.
  const stateUrl = `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels/`;
  const currentResp = await fetch(stateUrl, { headers: { Authorization: `Bearer ${adminToken}` } });
  const current = currentResp.ok
    ? await currentResp.json() as { users?: Record<string, number>; events?: Record<string, number> }
    : {};

  const users: Record<string, number> = { ...current.users };
  for (const userId of adminUserIds) users[userId] = KIOSK_ADMIN_POWER_LEVEL;
  // The kiosk itself is a passive endpoint: it may talk, never invite, kick or call out.
  users[mxid(kioskPersonKey)] = 0;

  const body = {
    ...current,
    users,
    events: {
      ...current.events,
      // the actual gate — everything below is consistency, this line is the control
      'm.call.invite': KIOSK_ADMIN_POWER_LEVEL,
      'm.call.candidates': KIOSK_ADMIN_POWER_LEVEL,
      'm.room.power_levels': KIOSK_ADMIN_POWER_LEVEL,
    },
    invite: KIOSK_ADMIN_POWER_LEVEL,
    kick: KIOSK_ADMIN_POWER_LEVEL,
    ban: KIOSK_ADMIN_POWER_LEVEL,
  };

  const resp = await fetch(stateUrl, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    throw new HttpsError('internal', `Failed to set kiosk call policy on ${roomId}: ${await resp.text()}`);
  }

  console.log(`setKioskCallRoomPolicy: ${roomId} locked to ${adminUserIds.join(', ')}`);
  return { roomId, adminUserIds };
}

export const setKioskCallRoomPolicy = onSecureCall('setKioskCallRoomPolicy',
  {
    cors: true,
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [matrixAdminToken],
  },
  handleSetKioskCallRoomPolicy,
);
