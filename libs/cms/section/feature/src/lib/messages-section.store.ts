import { Injector, computed, inject } from '@angular/core';
import { lazyService, resourceParams } from '@okr/shared-util-angular';
import { rxResource } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { catchError, combineLatest, from, map, of, startWith, switchMap } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { ChatStatusService } from '@okr/shared-data-access';
import { chatBlockedMessage, chatBlockedSince } from '@okr/shared-util-core';
import { MatrixRoom, PersonModel } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { SECTION_I18N_KEYS } from '@okr/cms-section-util';

type ChatUtil = typeof import('@okr/chat-util');

type MessagesSnapshot = {
  status: 'loading' | 'error' | 'ready';
  /** unread rooms of EVERY tenant — the tenant filter is applied in `rooms` below */
  rooms: MatrixRoom[];
  chatUtil?: ChatUtil;
  /** whether the user hid a room (spec 1.109 §10.1) — hidden rooms stay off the dashboard */
  isHidden?: (roomId: string) => boolean;
};

export type MessagesState = {
  maxItems: number | undefined; // max items to show, undefined means all
};

export const initialState: MessagesState = {
  maxItems: undefined,
};

export const MessagesStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    chatStatus: inject(ChatStatusService),
    // Lazy: a static import here would drag matrix-js-sdk before the LCP (spec 1.49, F1).
    matrixService: lazyService(inject(Injector), () =>
      import('@okr/chat-data-access').then(m => m.MatrixChatService)),
    i18n: inject(I18nService).translateAll(SECTION_I18N_KEYS)
  })),
  withProps((store) => ({
    roomsWithUnreadResource: rxResource({
      // 1.107: re-runs when the block flips. Blocked ⇒ no chunk load, no ensureInitialized call;
      // lifted ⇒ the stream starts again and reconnects.
      params: resourceParams(() => ({ blocked: store.chatStatus.isEffectivelyBlocked(store.appStore.currentUser()?.personKey) })),
      stream: ({ params }) => {
        if (params.blocked) return of<MessagesSnapshot>({ status: 'ready', rooms: [] });
        // chat-util is loaded with the service, not statically: its barrel reaches into
        // matrix-js-sdk, which must stay out of the dashboard's eager bundle (spec 1.49, F1).
        return from(Promise.all([store.matrixService(), import('@okr/chat-util')])).pipe(
          switchMap(([svc, chatUtil]) => {
            // Start the Matrix client as soon as this section is on screen — the dashboard is
            // the landing page, so this is the earliest useful moment. Idempotent and
            // promise-cached (ARCH-1): a later chat page or the early-init listener reuse it.
            const init$ = from(svc.ensureInitialized()).pipe(
              map(() => false),
              catchError(err => {
                console.warn('MessagesStore: Matrix init failed', err);
                return of(true);
              }),
              startWith(false),
            );
            const isHidden = (roomId: string): boolean => svc.isRoomHidden(roomId);
            return combineLatest([svc.rooms, svc.roomsLoaded, svc.syncState, init$]).pipe(
              map(([rooms, roomsLoaded, syncState, initFailed]): MessagesSnapshot => {
                // `rooms` is [] before the initial sync, which is indistinguishable from a
                // user without unread rooms — only roomsLoaded tells the two apart.
                if (!roomsLoaded) {
                  return { status: initFailed || syncState === 'ERROR' ? 'error' : 'loading', rooms: [], chatUtil, isHidden };
                }
                const unreadRooms = rooms
                  .filter(r => r.unreadCount > 0)
                  .sort((a, b) => {
                    // Most recent last message first
                    const aTime = a.lastMessage?.timestamp ?? 0;
                    const bTime = b.lastMessage?.timestamp ?? 0;
                    return bTime - aTime;
                  });
                return { status: 'ready', rooms: unreadRooms, chatUtil, isHidden };
              }),
            );
          }),
        );
      }
    })
  })),

  withComputed((state) => {
    return {
      // `svc.rooms` is the RAW joined-room list and spans every tenant (one Matrix account per
      // person). Filter it exactly like MatrixChatStore.rooms does, or the dashboard shows
      // unread rooms of another tenant's app — the "second leak" of the matrix-chat skill.
      // Hidden rooms are dropped too, like the menu badge (`unmutedUnreadCount$`) does.
      rooms: computed(() => {
        const snapshot = state.roomsWithUnreadResource.value();
        if (!snapshot?.chatUtil) return [];
        const { filterRoomsOfTenant, serverNameOf } = snapshot.chatUtil;
        const rooms = filterRoomsOfTenant(
          snapshot.rooms,
          state.appStore.allGroupsAndChats(),
          new Set(state.appStore.allPersons().map((p: PersonModel) => p.okey.toLowerCase())),
          state.appStore.tenantId(),
          serverNameOf(state.appStore.env.services.matrixHomeserver),
        ).filter(r => !snapshot.isHidden?.(r.roomId));
        const maxItems = state.maxItems();
        return maxItems !== undefined ? rooms.slice(0, maxItems) : rooms;
      }),
      // Loading until the room list reflects the initial sync (module load + client start +
      // first /sync); never "no messages" before that.
      isLoading: computed(() => (state.roomsWithUnreadResource.value()?.status ?? 'loading') === 'loading'),
      hasError: computed(() => state.roomsWithUnreadResource.value()?.status === 'error'),
      currentUser: computed(() => state.appStore.currentUser()),
      // 1.107 global chat block (exempt testers see the normal list)
      isBlocked: computed(() => state.chatStatus.isEffectivelyBlocked(state.appStore.currentUser()?.personKey)),
      blockedMessage: computed(() => chatBlockedMessage(state.chatStatus.message(), state.i18n.chat_blocked_default())),
      blockedSince: computed(() => chatBlockedSince(state.chatStatus.status()?.blockedAt, state.i18n.chat_blocked_since())),
    }
  }),

  withMethods((store) => {
    return {
      setConfig(maxItems?: number): void {
        patchState(store, { maxItems });
      },
    }
  })
);
