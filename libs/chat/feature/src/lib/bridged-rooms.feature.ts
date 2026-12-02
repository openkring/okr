import { computed, Signal } from '@angular/core';

import { MatrixRoom } from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';
import type { MatrixChatService } from '@okr/chat-data-access';
import { bridgedRoomsToOffer, isForeignRoom, MatrixChatI18n } from '@okr/chat-util';

/**
 * «Verbundene Chats» in the room list: the user's bridged chats (Signal, WhatsApp, …) that no app
 * shows, because `filterRoomsOfTenant` hides an unassigned bridged room by default. The user can
 * bring one into this app; that sets the room's tenant marker with the user's OWN power, never
 * through the admin bot (it would join a private conversation). The store wiring lives in
 * `matrix-chat.store.ts`, the logic here.
 */

/** One offered chat, and whether this user may set its marker (the bridge decides the power). */
export interface BridgedRoomOffer {
  room: MatrixRoom;
  canShow: boolean;
}

/** What the computeds read from the store. */
export interface BridgedRoomsComputedDeps {
  /** The UNFILTERED room list: the offered rooms are exactly the ones the tenant filter hides. */
  roomsResource: { value: Signal<MatrixRoom[] | undefined> };
  homeServer: Signal<string>;
  matrixService: MatrixChatService;
}

export function bridgedRoomsComputeds(s: BridgedRoomsComputedDeps) {
  const bridgedRooms = computed((): BridgedRoomOffer[] =>
    bridgedRoomsToOffer(s.roomsResource.value() ?? [])
      .filter(room => !isForeignRoom(room.roomId, s.homeServer()))
      .map(room => ({ room, canShow: s.matrixService.canSetRoomTenantMarker(room.roomId) })));
  return { bridgedRooms };
}

/** What the methods use from the store. */
export interface BridgedRoomsMethodDeps {
  matrixService: MatrixChatService;
  i18n: MatrixChatI18n;
  alertService: AlertService;
}

export function bridgedRoomsMethods(store: BridgedRoomsMethodDeps) {
  return {
    /** «In dieser App zeigen»: the chat moves from «Verbundene Chats» into the room list. */
    async showBridgedRoomHere(roomId: string): Promise<void> {
      if (!store.matrixService.canSetRoomTenantMarker(roomId)) return;
      try {
        await store.matrixService.assignDirectRoomToApp(roomId);
      } catch (error) {
        console.error('MatrixChatStore.showBridgedRoomHere: failed:', error);
        await store.alertService.showToast(store.i18n.details_error());
      }
    },
  };
}
