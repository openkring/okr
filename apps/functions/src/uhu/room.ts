// apps/functions/src/uhu/room.ts
//
// The UHU chat (spec 1.188 §8): one Matrix DM per accepted request, created by @bk2-bot like the notes room
// (matrix-simple/notes-room.ts), never by a person — the creator of a version-12 room can never be removed.
// Both persons are force-joined. The marker `org.okr.tenant` is the neutral `['uhu']` (ruling R12, spec 1.188
// §13): room state is readable by both persons, so naming the requester's club there would disclose it even
// when the requester chose not to show it. A `uhu` marker shows the room in every app of its two members
// (`filterRoomsOfTenant`) and lets every one of their pushers through (`pusherAdmitsRoom`); no tenant admin
// can act on it (`roomAdmitsTenant`). The persons may post and redact their own messages; every state change
// (name, marker, power levels, invites) stays with the bot.

import { UHU_TENANT } from '@okr/shared-util-core';

import {
  MATRIX_HOMESERVER,
  OKR_TENANT_EVENT,
  ensureAdminInRoom,
  ensureMatrixUserExists,
  forceJoinUserToRoom,
} from '../matrix-simple/shared';

export const UHU_ROOM_VERSION = '12';
const BOT = 100;

/** `@<personKey lowercased>:<server>` — one Matrix account per person, across all tenants. */
export function matrixIdOf(personKey: string, hostname: string): string {
  return `@${personKey.toLowerCase()}:${hostname}`;
}

/** Power levels of a UHU DM: the persons (users_default 0) post; all state, invites and kicks need the bot. */
export function uhuRoomPowerLevels(): Record<string, unknown> {
  return {
    users_default: 0,
    events_default: 0,
    state_default: BOT,
    invite: BOT,
    kick: BOT,
    ban: BOT,
    redact: BOT,
    events: {
      'm.room.name': BOT,
      'm.room.topic': BOT,
      'm.room.avatar': BOT,
      'm.room.canonical_alias': BOT,
      'm.room.power_levels': BOT,
      'm.room.history_visibility': BOT,
      'm.room.join_rules': BOT,
      'm.room.encryption': BOT,
      'm.room.tombstone': BOT,
      'm.room.server_acl': BOT,
      [OKR_TENANT_EVENT]: BOT,
    },
  };
}

/** The marker of every UHU DM: neutral, never a club id (ruling R12). */
export const UHU_ROOM_MARKER: readonly string[] = [UHU_TENANT];

/**
 * Create the DM as @bk2-bot and force-join both persons. Returns the room id. On a join failure the
 * half-made room is deleted again and the error rethrown.
 */
export async function createUhuRoom(p: {
  title: string; requesterPersonKey: string; helperPersonKey: string; hostname: string; adminToken: string;
}): Promise<string> {
  const requesterId = matrixIdOf(p.requesterPersonKey, p.hostname);
  const helperId = matrixIdOf(p.helperPersonKey, p.hostname);
  await ensureMatrixUserExists(requesterId, p.adminToken, { personKey: p.requesterPersonKey });
  await ensureMatrixUserExists(helperId, p.adminToken, { personKey: p.helperPersonKey });

  const resp = await fetch(`${MATRIX_HOMESERVER}/_matrix/client/v3/createRoom`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${p.adminToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `UHU: ${p.title.trim()}`,
      preset: 'private_chat',
      visibility: 'private',
      is_direct: true,
      creation_content: { 'm.federate': false },
      initial_state: [
        { type: OKR_TENANT_EVENT, state_key: '', content: { tenants: [...UHU_ROOM_MARKER] } },
      ],
      room_version: UHU_ROOM_VERSION,
      power_level_content_override: uhuRoomPowerLevels(),
    }),
  });
  if (!resp.ok) throw new Error(`createUhuRoom: createRoom → ${resp.status}: ${await resp.text()}`);
  const roomId = ((await resp.json()) as { room_id: string }).room_id;
  try {
    await ensureAdminInRoom(roomId, p.adminToken);
    await forceJoinUserToRoom(roomId, requesterId, p.adminToken);
    await forceJoinUserToRoom(roomId, helperId, p.adminToken);
  } catch (err) {
    await deleteUhuRoom(roomId, p.adminToken, 'UHU-Chat konnte nicht eingerichtet werden');
    throw err;
  }
  return roomId;
}

/** Delete and purge a room this module created (a lost race or a request that changed meanwhile). Never throws. */
export async function deleteUhuRoom(roomId: string, adminToken: string, reason: string): Promise<void> {
  try {
    const resp = await fetch(`${MATRIX_HOMESERVER}/_synapse/admin/v2/rooms/${encodeURIComponent(roomId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ block: false, purge: true, message: reason }),
    });
    if (!resp.ok) console.warn(`deleteUhuRoom: ${roomId} → ${resp.status}`);
  } catch (err) {
    console.warn(`deleteUhuRoom: ${roomId} failed`, err);
  }
}

/** Post a text message as @bk2-bot; `txnId` makes a retry post once. Throws on a non-2xx. */
export async function postUhuMessage(roomId: string, body: string, txnId: string, adminToken: string): Promise<void> {
  const resp = await fetch(
    `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${encodeURIComponent(txnId)}`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ msgtype: 'm.notice', body }),
    },
  );
  if (!resp.ok) throw new Error(`postUhuMessage ${roomId} → ${resp.status}`);
}
