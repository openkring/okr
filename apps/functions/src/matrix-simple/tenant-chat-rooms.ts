// apps/functions/src/matrix-simple/tenant-chat-rooms.ts
//
// Closing an account (account-sync) ends a person's access to the tenant's reserved chat rooms:
// the club chat (hidden group `<tenant>_all`) and the support room (`<tenant>_support`), including
// every ask room of support — their own and, if they were a supporter, everybody else's.

import { hiddenGroupKey } from '@okr/shared-util-core';

import {
  askRoomAliasLocalpart,
  ensureAdminInRoom,
  kickFromAskRooms,
  kickUserFromRoom,
  matrixAdminToken,
  resolveGroupRoom,
  resolveRoomAlias,
  serverHostname,
} from './shared';

const REASON = 'Account closed';

/**
 * Kick `personKey` out of the tenant's club chat, the support room and all ask rooms of support.
 * Rooms that do not exist are skipped. Never throws: a Matrix hiccup must not fail the account
 * closing, so every room is tried on its own and failures are only logged.
 *
 * @returns the room ids the person was actually kicked from (ask rooms of others are not listed).
 */
export async function removeFromTenantChatRooms(tenantId: string, personKey: string): Promise<string[]> {
  const kicked: string[] = [];
  try {
    const adminToken = matrixAdminToken.value();
    const hostname = serverHostname();
    const matrixUserId = `@${personKey.toLowerCase()}:${hostname}`;

    const kick = async (roomId: string): Promise<void> => {
      try {
        await ensureAdminInRoom(roomId, adminToken);
        if (await kickUserFromRoom(roomId, matrixUserId, adminToken, REASON)) kicked.push(roomId);
      } catch (error) {
        console.error(`removeFromTenantChatRooms: failed to kick ${matrixUserId} from ${roomId}:`, error);
      }
    };

    const supportKey = hiddenGroupKey(tenantId, 'support');
    for (const groupKey of [hiddenGroupKey(tenantId, 'all'), supportKey]) {
      try {
        const roomId = await resolveGroupRoom(groupKey, hostname, adminToken, { create: false });
        if (roomId) await kick(roomId);
      } catch (error) {
        console.error(`removeFromTenantChatRooms: cannot resolve the room of ${groupKey}:`, error);
      }
    }

    // their own ask room of support (the shared helper below skips it on purpose)
    try {
      const ownAsk = await resolveRoomAlias(`#${askRoomAliasLocalpart(supportKey, personKey)}:${hostname}`, adminToken);
      if (ownAsk) await kick(ownAsk);
    } catch (error) {
      console.error(`removeFromTenantChatRooms: own ask room of ${supportKey} failed:`, error);
    }

    // ask rooms of other people, in case they were a supporter
    try {
      await kickFromAskRooms(supportKey, personKey, matrixUserId, adminToken);
    } catch (error) {
      console.error(`removeFromTenantChatRooms: ask rooms of ${supportKey} failed:`, error);
    }
  } catch (error) {
    console.error(`removeFromTenantChatRooms: ${personKey} in ${tenantId} failed:`, error);
  }
  return kicked;
}
