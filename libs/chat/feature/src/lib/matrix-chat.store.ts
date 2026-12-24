import { computed, effect, inject, Injectable, Injector, signal, untracked } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { combineLatest, catchError, filter, firstValueFrom, from, map, of, startWith, switchMap, take, timeout, timer } from 'rxjs';
import { Visibility, type MatrixCall } from 'matrix-js-sdk';
import { captureMessage } from '@sentry/angular';
import { ActionSheetController, AlertController, ModalController, ToastController } from '@ionic/angular';

import { AppStore } from '@okr/shared-feature';
import { AvatarInfo, ChatReminderModel, GroupModel, MatrixMessage, MatrixReadReceipt, MatrixRoom, MatrixUser, PersonModel } from '@okr/shared-models';
import { containsBlockedWord, debugMessage, fileSizeUnit, fill, formatDuration, getAvatarInfo, hasRole, isKioskOnly, isUserOfTenant, isHiddenGroupKey, warn } from '@okr/shared-util-core';
import { AlertService, confirm, copyToClipboardWithConfirmation, resourceParams } from '@okr/shared-util-angular';
import { I18nService } from '@okr/shared-i18n';

import { ActivityService } from '@okr/activity-data-access';
import { GroupService } from '@okr/subject-group-data-access';
import { AvatarService } from '@okr/avatar-data-access';
import { ChatReminderService, isServiceAccount, MatrixChatService, MatrixPinsService, MatrixRoomPrefsService, MatrixJumpResult, MatrixPollData } from '@okr/chat-data-access';
import { AvailablePinboard, AdhocChatFormModel, newAdhocChatForm, PollDef, filterRoomsOfTenant, serverNameOf, withoutBlocked, withoutBlockedPreviews, MATRIX_CHAT_I18N_KEYS, MatrixChatI18n, ChatSettingsFormModel, chatSettingsPatch, MentionRef, callableErrorCode, escapeHtml, pinboardBroadcastCount, pinboardReplyDraft, isAlbumVideoFile, isVideoLimitError, isVideoUploadError, isOwnNotesRoom, NotesRoomOwner, buildBookmarkContent, buildForwardContent, isForwardable, videoAlbumFallsBackToSynapse, fileTransferRoomPreset, fileTransferCardStatusOf, isFileReadable, readBookmark, reminderTitle, PinPreview, chatVideoCallMode, ChatVideoCallMode } from '@okr/chat-util';

import { ChatFileTransferCard, ChatSettingsModal, EmojiPickerModal, MessageEditModal } from '@okr/chat-ui';
// Quick file transfer (spec 1.115 §4.5): the callable client and the pure open helper are light and
// needed inside a tap (the tab must open synchronously); the transfer FEATURE (store + send modals)
// is imported dynamically in openFileTransfer and stays out of the chat bundle.
import { FileTransferService, fileTransferFailureOf } from '@okr/content-file-transfer-data-access';
import { FileTransferOpenEvent, openFileTransferFile } from '@okr/content-file-transfer-util';
import { FeatureStore } from '@okr/tenant-feature';
import { VideoCallService } from '@okr/video-data-access';
import { VideoCallLauncherService } from '@okr/video-feature';
import { isVideoEnabledIn, missedCallOutcome } from '@okr/video-util';

import { RoomEditModal } from './room-edit.modal';
import { MessageInfoModal } from './message-info.modal';
import { buildMessageInfoProps } from './message-info.feature';
import { PIN_CLOCK_MS, pinComputeds, pinMethods, previewOfMessage } from './pins.feature';
import { roomDetailsComputeds, roomDetailsMethods } from './room-details.feature';
import { roomMuteComputeds, roomMuteMethods } from './room-mute.feature';
import { bridgedRoomsComputeds, bridgedRoomsMethods } from './bridged-rooms.feature';

export type { MatrixChatI18n };

export type MatrixChatState = {
  currentRoomId: string | undefined;
  selectedThreadId: string | undefined;
  replyToMessage: MatrixMessage | undefined;
  hasMoreHistory: boolean;
  /** The message a jump landed on, to scroll to and highlight (spec 1.104 §4.4). */
  jumpTarget: string | undefined;
  /** True from the start of a jump until it settled — no read receipt in between. */
  jumpPending: boolean;
  /** A jumped-to thread reply, highlighted in the thread list. */
  threadJumpTarget: string | undefined;
  /** «Ab hier ungelesen» (spec 1.104 §6): the divider sits above this message until the room changes. */
  unreadDividerEventId: string | undefined;
  /** Set when «Ab hier ungelesen» left a room: the chat page shows the room list and opens no room by itself. */
  roomListRequested: boolean;
  /** Quick file-transfer cards seen in this session, by transferKey — one `getFileTransfer` per key. */
  fileTransferCards: Record<string, ChatFileTransferCard>;
}

/** How long the sync loop must stay in ERROR before the chat shows a connection error. */
const SYNC_ERROR_GRACE_MS = 10_000;
/**
 * SOS alarms this session has already answered, as `<eventId>:<kind>` — a second tap on the
 * number (redial) or on «Ich übernehme» must not post the same reply again.
 */
const answeredAlarms = new Set<string>();
/**
 * How long the caller's device waits after the call view closed for the call's final states (the caller's
 * `leaveVideoCall` writes them) before it gives up on the missed-call notice (spec 1.187 §8).
 */
const MISSED_NOTICE_WAIT_MS = 15_000;

export const _MatrixChatStore = signalStore(
  // C-9: isMatrixInitialized is NOT stored here — it is a computed derived from the
  // MatrixChatService.initialized observable (the single source of truth), so it can
  // never drift out of sync with the actual client whichever path initialized it.
  withState((): MatrixChatState => ({
    currentRoomId: undefined,
    selectedThreadId: undefined,
    replyToMessage: undefined,
    hasMoreHistory: true,
    jumpTarget: undefined,
    jumpPending: false,
    threadJumpTarget: undefined,
    unreadDividerEventId: undefined,
    roomListRequested: false,
    fileTransferCards: {},
  })),
  withProps(() => ({
    appStore: inject(AppStore),
    activityService: inject(ActivityService),
    matrixService: inject(MatrixChatService),
    roomPrefs: inject(MatrixRoomPrefsService),
    pinsService: inject(MatrixPinsService),
    groupService: inject(GroupService),
    actionSheetController: inject(ActionSheetController),
    /** Coarse clock for pin expiry (spec 1.109 §6): an expired pin disappears within a minute. */
    pinClock: toSignal(timer(0, PIN_CLOCK_MS).pipe(map(() => Date.now())), { initialValue: Date.now() }),
    reminderService: inject(ChatReminderService),
    avatarService: inject(AvatarService),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    toastController: inject(ToastController),
    alertService: inject(AlertService),
    i18nService: inject(I18nService),
    injector: inject(Injector),
    featureStore: inject(FeatureStore),
    fileTransferService: inject(FileTransferService),
    /** `tenant:person` for which a notes room is being resolved or was resolved; '' when none. */
    notesRoomRequestedFor: signal(''),
  })),
  // C-9: derive isMatrixInitialized from the service's single `initialized` observable.
  // Defined before the resource block below so receipts/messages resources can depend on it.
  // The sync getter is the fallback for the first synchronous read before the resource emits
  // (matches the previous withState factory snapshot of matrixService.isInitialized).
  withProps((store) => {
    const initializedResource = rxResource({ stream: () => store.matrixService.initialized });
    return {
      initializedResource,
      isMatrixInitialized: computed(() => initializedResource.value() ?? store.matrixService.isInitialized),
    };
  }),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(MATRIX_CHAT_I18N_KEYS),
    // The SDK flips to ERROR after three failed /sync polls or one failed keep-alive and
    // recovers on its own (keep-alive → CATCHUP → SYNCING), usually within a second. A
    // transient flap should not flash "Verbindungsfehler"; the badge only becomes an error
    // once the state has stayed ERROR for SYNC_ERROR_GRACE_MS. Until then it reads as
    // reconnecting. Readiness checks elsewhere only look for PREPARED/SYNCING/STOPPED,
    // so the substitution is invisible to them.
    syncStateResource: rxResource({
      stream: () => store.matrixService.syncState.pipe(
        switchMap(state => state === 'ERROR'
          ? timer(SYNC_ERROR_GRACE_MS).pipe(map(() => 'ERROR'), startWith('RECONNECTING'))
          : of(state)),
      ),
    }),
    roomsResource: rxResource({ stream: () => store.matrixService.rooms }),
    // Pinnwaende, denen man beitreten koennte (opt-in oder verlassen). Nur wenn Matrix laeuft
    // und der Benutzer kein reiner Kiosk-Benutzer ist; Fehler -> leere Liste.
    availablePinboardsResource: rxResource({
      params: resourceParams(() => ({
        tenantId: store.appStore.tenantId() ?? '',
        // a login of another tenant is refused by the callable (spec 1.228 D2) and signed out by AppStore
        ready: store.isMatrixInitialized() && !isKioskOnly(store.appStore.currentUser())
          && isUserOfTenant(store.appStore.currentUser(), store.appStore.tenantId() ?? ''),
      })),
      stream: ({ params }) => {
        if (!params.tenantId || !params.ready) return of([] as AvailablePinboard[]);
        return from(store.matrixService.listAvailablePinboards(params.tenantId)).pipe(
          catchError(error => {
            console.warn('MatrixChatStore.availablePinboards: load failed:', error);
            return of([] as AvailablePinboard[]);
          }),
        );
      },
    }),
    roomStateVersionResource: rxResource({ stream: () => store.matrixService.roomStateVersion }),
    imageUrlResource: rxResource({
      params: () => ({
        user: store.appStore.currentUser(),
        imgixBaseUrl: store.appStore.services.imgixBaseUrl(),
      }),
      stream: ({ params }) => {
        const { user, imgixBaseUrl } = params;
        if (!user) return of(undefined);
        return store.avatarService.getRelStorageUrl(`person.${user.personKey}`).pipe(
          switchMap(relStorageUrl =>
            of(relStorageUrl ? `${imgixBaseUrl}/${relStorageUrl}` : undefined)
          )
        );
      },
    }),
    activeCallResource: rxResource({ stream: () => store.matrixService.activeCall }),
    callStateResource: rxResource({ stream: () => store.matrixService.callState }),
    callFeedsResource: rxResource({ stream: () => store.matrixService.callFeeds }),
    typingResource: rxResource({ stream: () => store.matrixService.typing }),
    failedMediaResource: rxResource({ stream: () => store.matrixService.failedMediaIds }),
    blockedResource: rxResource({ stream: () => store.matrixService.blockedUserIds }),
    jumpStateResource: rxResource({ stream: () => store.matrixService.jumpState }),
    /** Bumped on every jump start, room change and «Zum neusten»: a jump still loading is then stale. */
    jumpSeq: { value: 0 },

    receiptsResource: rxResource({
      params: () => ({
        currentRoomId: store.currentRoomId(),
        isMatrixInitialized: store.isMatrixInitialized(),
      }),
      stream: ({ params }) => {
        const { currentRoomId, isMatrixInitialized } = params;
        if (!currentRoomId || !isMatrixInitialized) return of(new Map<string, MatrixReadReceipt[]>());
        return store.matrixService.getReadReceiptsForRoom(currentRoomId);
      },
    }),

    /**
     * Get messages for current room - returns an Observable that switches when room changes.
     * isMatrixInitialized is included in params so the resource re-fires when Matrix
     * becomes ready (fixing the race condition where setCurrentRoom is called before
     * the client is initialized, leaving an empty cached subject that never retries).
     */
    messagesResource: rxResource({
      params: () => ({
        currentRoomId: store.currentRoomId(),
        isMatrixInitialized: store.isMatrixInitialized(),
      }),
      stream: ({ params }) => {
        const { currentRoomId, isMatrixInitialized } = params;
        if (!currentRoomId || !isMatrixInitialized) return of([]);
        console.log(`MatrixChatStore: Switching to messages for room ${currentRoomId}`);
        // Filtered at the source, so threads, counts, pins and the banner never see a blocked sender.
        return combineLatest([store.matrixService.getMessagesForRoom(currentRoomId), store.matrixService.blockedUserIds]).pipe(
          map(([messages, blocked]) => messages && withoutBlocked(messages, blocked)),
        );
      },
    }),
  })),
  withComputed((state) => {
    return {
      currentUser: computed(() => state.appStore.currentUser()),
      imgixBaseUrl: computed(() => state.appStore.services.imgixBaseUrl()),
      syncState: computed(() => state.syncStateResource.value() || 'STOPPED'),
      availablePinboards: computed(() => state.availablePinboardsResource.value() ?? []),
      // One Matrix account spans all tenants, so the raw list contains other tenants' group
      // rooms and DMs too — filtered down to this tenant (see filterRoomsOfTenant).
      // Everything derived from `rooms` (unread badges included) inherits the filter.
      // Hidden rooms stay in here; the room list shows `visibleRooms` (room-mute.feature.ts).
      /** Matrix ids of the people this user blocked. */
      blockedUserIds: computed((): ReadonlySet<string> => state.blockedResource.value() ?? new Set<string>()),
      rooms: computed(() => withoutBlockedPreviews(filterRoomsOfTenant(
        state.roomsResource.value() || [],
        // Ad-hoc-Chats gehoeren dazu: sie sind Gruppendokumente mit `kind: 'chat'` und
        // werden ueber Alias/matrixRoomId aufgeloest wie jeder andere Gruppenraum.
        state.appStore.allGroupsAndChats(),
        new Set(state.appStore.allPersons().map((p: PersonModel) => p.okey.toLowerCase())),
        state.appStore.tenantId(),
        // Raeume fremder Homeserver sind keine okr-Raeume und koennen auch nicht markiert
        // werden — nur hier laesst sich das entscheiden. Inline berechnet, weil `homeServer`
        // im selben withComputed-Block definiert wird und sich nicht selbst lesen kann.
        serverNameOf(state.appStore.env.services.matrixHomeserver),
      ), state.blockedResource.value())),
      imageUrl: computed(() => state.imageUrlResource.value()),
      activeCall: computed(() => state.activeCallResource.value() as MatrixCall | null | undefined),
      callState: computed(() => state.callStateResource.value()),
      callFeeds: computed(() => state.callFeedsResource.value() ?? []),
      isInCall: computed(() => !!state.activeCallResource.value()),
      // Matrix server_name used in user IDs (e.g. @user:bkchat.etke.host).
      homeServer: computed(() => serverNameOf(state.appStore.env.services.matrixHomeserver)),
      messages: computed(() =>
        (state.messagesResource.value() ?? []).filter(
          m => m.relatesTo?.relationType !== 'm.thread'
        )
      ),
      /** Whether the open room shows a jumped (non-live) timeline (spec 1.104 §4.4). */
      isJumped: computed(() => {
        const roomId = state.currentRoomId();
        return !!roomId && state.jumpStateResource.value()?.roomId === roomId;
      }),
      /** New messages that arrived while the jumped timeline is shown — the «Zum neusten» count. */
      jumpNewCount: computed(() => {
        const jump = state.jumpStateResource.value();
        return jump && jump.roomId === state.currentRoomId() ? jump.newCount : 0;
      }),
      /** Attachments whose download failed — their tile shows the error, the rest show "loading". */
      failedMediaIds: computed((): ReadonlySet<string> => state.failedMediaResource.value() ?? new Set<string>()),
      typingUsers: computed(() => {
        const notification = state.typingResource.value();
        if (!notification || notification.roomId !== state.currentRoomId()) return [];
        // Exclude the current user from the indicator, then resolve the internal
        // Matrix user IDs to the members' display names for rendering
        const currentUserId = state.matrixService.getCurrentUserId();
        return notification.users
          .filter(u => u !== currentUserId && !state.blockedResource.value()?.has(u))
          .map(u => state.matrixService.getMemberDisplayName(notification.roomId, u));
      }),
      isMessagesLoading: computed(() => {
        const roomId = state.currentRoomId();
        if (!roomId) return false;
        if (!state.isMatrixInitialized()) return true;
        return state.messagesResource.value() === null;
      }),

      receiptsByEventId: computed(() =>
        state.receiptsResource.value() ?? new Map<string, MatrixReadReceipt[]>()
      ),

      threadReplyCounts: computed(() => {
        const messages = state.messagesResource.value() ?? [];
        const counts = new Map<string, number>();
        for (const msg of messages) {
          if (msg.relatesTo?.relationType === 'm.thread' && msg.relatesTo.eventId) {
            counts.set(msg.relatesTo.eventId, (counts.get(msg.relatesTo.eventId) ?? 0) + 1);
          }
        }
        return counts;
      }),

      threadMessages: computed(() => {
        const threadId = state.selectedThreadId();
        if (!threadId) return [];
        return (state.messagesResource.value() ?? []).filter(m =>
          m.relatesTo?.relationType === 'm.thread' && m.relatesTo.eventId === threadId
        );
      }),

      threadRootMessage: computed(() => {
        const threadId = state.selectedThreadId();
        if (!threadId) return undefined;
        return (state.messagesResource.value() ?? []).find(m => m.eventId === threadId);
      }),

      /**
       * Persons that may be @-mentioned: the joined members of the current room, resolved
       * against the tenant's person list. Recomputed when the room or the sync state
       * changes, because the member list only fills in after the initial sync.
       */
      mentionCandidates: computed((): PersonModel[] => {
        const roomId = state.currentRoomId();
        if (!roomId || !state.isMatrixInitialized()) return [];
        state.roomStateVersionResource.value(); // re-run on every room-state event (membership, power levels)
        const keys = new Set(state.matrixService.getRoomMemberPersonKeys(roomId));
        return state.appStore.allPersons().filter((p) => keys.has(p.okey?.toLowerCase() ?? ''));
      }),

      /**
       * Whether the current room is a direct chat. The mention overlay (persons AND @room)
       * must never open in a DM — @ stays plain text there. Derived from the `rooms` list
       * entry's `isDirect` flag rather than a new service method.
       */
      isCurrentRoomDirect: computed(() => {
        const roomId = state.currentRoomId();
        if (!roomId) return false;
        return state.roomsResource.value()?.find((r) => r.roomId === roomId)?.isDirect ?? false;
      }),

      /**
       * Das Ad-hoc-Chat-Dokument des aktuellen Raums, sonst undefined
       * (planning/specs/2026-09-01-adhoc-chats-spec.md).
       *
       * Ad-hoc-Chats sind Gruppendokumente mit `kind: 'chat'`; `matrixRoomId` wird von
       * `createAdhocChat` geschrieben und ist damit die verlaessliche Verbindung vom Raum
       * zum Dokument. `kind ?? 'group'`, weil bestehende Gruppen das Feld nicht tragen.
       */
      currentAdhocChat: computed((): GroupModel | undefined => {
        const roomId = state.currentRoomId();
        if (!roomId) return undefined;
        return state.appStore.allGroupsAndChats().find((g: GroupModel) =>
          (g.kind ?? 'group') === 'chat' && g.matrixRoomId === roomId);
      }),

      /**
       * Die versteckte Gruppe (`<tenant>_all`, `<tenant>_support`) des aktuellen Raums, sonst undefined.
       * Sie hat keine Gruppenseite; ihre Chat-Einstellungen sind nur hier erreichbar. Treibt die Zeile
       * `chat-room-settings` im Chat-Kontextmenue.
       */
      currentHiddenGroup: computed((): GroupModel | undefined => {
        const roomId = state.currentRoomId();
        const tenantId = state.appStore.tenantId();
        if (!roomId || !tenantId) return undefined;
        return state.appStore.allGroupsAndChats().find((g: GroupModel) =>
          !g.isArchived && g.matrixRoomId === roomId && isHiddenGroupKey(g.okey, tenantId));
      }),

      /** Das Pinnwand-Dokument des aktuellen Raums, sonst undefined (spec 2026-10-11). */
      currentPinboard: computed((): GroupModel | undefined => {
        const roomId = state.currentRoomId();
        if (!roomId) return undefined;
        return state.appStore.allGroupsAndChats().find((g: GroupModel) =>
          (g.kind ?? 'group') === 'pinboard' && !g.isArchived && g.matrixRoomId === roomId);
      }),

      /**
       * Ist der aktuelle Raum ein Mitteilungskanal, in dem ich nicht schreiben darf?
       * Haengt an `roomStateVersionResource`, damit ein nachtraeglich eintreffendes oder
       * geaendertes Power-Levels-Event den Composer sofort umschaltet.
       */
      isCurrentRoomReadOnly: computed(() => {
        const roomId = state.currentRoomId();
        if (!roomId || !state.isMatrixInitialized()) return false;
        state.roomStateVersionResource.value(); // re-run on every room-state event
        return !state.matrixService.canPostInRoom(roomId);
      }),

      /**
       * The chat's video button (spec 1.187 §8, `chatVideoCallMode`): `matrix` in a kiosk call room (raised
       * `m.call.invite` power level — Logbuch, free, not gated by `video`), `jitsi` in every other room while the
       * `video` block is on (fail-closed) and the user is no kiosk-only account, `none` otherwise. Follows power-level
       * changes through `roomStateVersionResource`.
       */
      videoCallMode: computed((): ChatVideoCallMode => {
        const roomId = state.currentRoomId();
        if (!roomId) return 'none';
        state.roomStateVersionResource.value(); // re-run on every room-state event (power levels)
        return chatVideoCallMode({
          kioskCallRoom: state.isMatrixInitialized() && state.matrixService.isKioskCallRoom(roomId),
          videoEnabled: isVideoEnabledIn(state.appStore.appConfig()?.enabledFeatures),
          kioskOnly: isKioskOnly(state.appStore.currentUser()),
        });
      }),
    };
  }),

  withComputed((state) => {
    const notesOwner = (): NotesRoomOwner | undefined => {
      const tenantId = state.appStore.tenantId();
      const personKey = state.appStore.currentUser()?.personKey;
      return tenantId && personKey ? { tenantId, personKey, serverName: state.homeServer() } : undefined;
    };
    return {
      /** Who the notes room must belong to (also handed to the room list). */
      notesOwner: computed(() => notesOwner()),
      /**
       * The user's personal notes room of this tenant, once it has arrived via sync. Recognised
       * by its canonical alias AND the bot as creator (a squatted alias is not trusted).
       */
      notesRoom: computed((): MatrixRoom | undefined => {
        const owner = notesOwner();
        return owner ? state.rooms().find(r => isOwnNotesRoom(r, owner)) : undefined;
      }),
      /** Whether the open room is the user's own «Notizen an mich» room. */
      isCurrentRoomNotes: computed((): boolean => {
        const roomId = state.currentRoomId();
        const owner = notesOwner();
        return !!roomId && !!owner && state.rooms().some(r => r.roomId === roomId && isOwnNotesRoom(r, owner));
      }),
      matrixUser: computed((): MatrixUser | undefined => {
        const user = state.currentUser();
        if (!user) return undefined;
        return {
          id: `@${user.personKey.toLowerCase()}:${state.homeServer()}`,
          name: user.firstName + ' ' + user.lastName,
          imageUrl: state.imageUrl() ?? '',
        };
      }),

      /**
       * Whether the open room is pinned to the top of the room list (Matrix tag `m.favourite`).
       * Drives the label/icon of the `chat-room-pin` toggle in the chat context menu.
       */
      isCurrentRoomFavourite: computed(() => {
        const roomId = state.currentRoomId();
        if (!roomId) return false;
        return !!state.rooms().find(r => r.roomId === roomId)?.isFavourite;
      }),

      currentRoom: computed(() => {
        const roomId = state.currentRoomId();
        if (!roomId) return undefined;
        const rooms = state.rooms();
        // C-8: match strictly by roomId. currentRoomId is always a real Matrix room id
        // (set from the rooms list or a CF response), never a name/alias — the old
        // name fallback conflated the two id spaces and only worked by accident.
        const found = rooms.find(r => r.roomId === roomId);
        if (found) return found;
        // Fallback: room joined via CF but not yet in rooms$ (sync-delay window).
        // Return a stub so the   PFX doesn't show "select a room" while waiting.
        const sdkRoom = state.matrixService.getRoom(roomId);
        if (!sdkRoom) return undefined;
        return {
          roomId,
          name: sdkRoom.name || roomId,
          isDirect: false,
          unreadCount: 0,
          members: [],
          typingUsers: [],
        } as MatrixRoom;
      }),

      unreadRooms: computed(() => {
        return state.rooms().filter(r => r.unreadCount > 0);
      }),

    };
  }),

  // Pins (spec 1.109 §6): room kind, the «Für alle» right and the active pins — see pins.feature.ts.
  // Chat-Details (spec 1.109 §8): the page's context, sections and mute state — see room-details.feature.ts.
  // Mute and hide in the room list (spec 1.109 §9, §10.1): visible / hidden rooms, 🔕, badge total — see room-mute.feature.ts.
  // «Verbundene Chats»: the user's bridged chats no app shows yet — see bridged-rooms.feature.ts.
  // One feature with the pins: signalStore takes at most 15 features.
  withComputed((state) => {
    const pins = pinComputeds(state);
    return {
      ...pins, ...roomDetailsComputeds({ ...state, ...pins, isServiceAccount }), ...roomMuteComputeds(state),
      ...bridgedRoomsComputeds(state),
    };
  }),
  withProps((store) => ({
    /** Sender and snippet of the banner pin when it is not in the loaded timeline. */
    pinPreviewResource: rxResource({
      params: resourceParams(() => ({ roomId: store.currentRoomId() ?? '', eventId: store.currentPins()[0]?.eventId ?? '', blocked: store.blockedUserIds().size })),
      stream: ({ params }) => params.roomId && params.eventId
        ? from(store.matrixService.getEventPreview(params.roomId, params.eventId))
        : of(undefined),
    }),
  })),
  withComputed((state) => ({
    /** What the pin banner shows: the loaded message, else the fetched event, else a generic text. */
    bannerPreview: computed((): PinPreview => {
      const pin = state.currentPins()[0];
      if (!pin) return { senderName: '', snippet: '' };
      const loaded = (state.messagesResource.value() ?? []).find(m => m.eventId === pin.eventId && !m.isRedacted);
      if (loaded) return previewOfMessage(loaded);
      return state.pinPreviewResource.value() ?? { senderName: '', snippet: state.i18n.pin_unknown() };
    }),
  })),

  withComputed((state) => ({
    /**
     * Whether the room list shows the «Notizen an mich» placeholder row: the room does not exist
     * yet (or has not synced), Matrix is up and the user is not a kiosk device.
     */
    showNotesPlaceholder: computed(() =>
      !state.notesRoom()
      // Hidden while resolving and once resolved: the pending stub already shows the room.
      && state.notesRoomRequestedFor() !== `${state.appStore.tenantId()}:${state.appStore.currentUser()?.personKey}`
      && (state.syncState() === 'PREPARED' || state.syncState() === 'SYNCING')
      && !isKioskOnly(state.appStore.currentUser())),
  })),

  // Pending reminders (spec 1.104 §5): only subscribed while the notes room is open, so the
  // listener (and its read cost) exists exactly where the bell is shown. The query mirrors the
  // rules: own person, own tenant, pending.
  withProps((store) => ({
    /** Ids of the messages already saved in «Notizen an mich» — «Merken» is hidden for them. */
    bookmarkedIdsResource: rxResource({
      params: resourceParams(() => ({ notesRoomId: store.notesRoom()?.roomId ?? '' })),
      stream: ({ params }) => params.notesRoomId
        ? store.matrixService.bookmarkedMessageIds(params.notesRoomId)
        : of(new Set<string>()),
    }),
    pendingReminders: rxResource({
      params: resourceParams(() => ({
        active: store.isCurrentRoomNotes(),
        tenantId: store.appStore.tenantId() ?? '',
        personKey: store.appStore.currentUser()?.personKey ?? '',
      })),
      stream: ({ params }) => params.active && params.tenantId && params.personKey
        ? store.reminderService.listPending(params.personKey, params.tenantId)
        : of([] as ChatReminderModel[]),
    }),
  })),

  withComputed((state) => ({
    /** Whether `eventId` is already saved in «Notizen an mich». */
    bookmarkedMessageIds: computed((): Set<string> => state.bookmarkedIdsResource.value() ?? new Set<string>()),
    /** Pending reminders by the bookmark entry they belong to (`bookmarkEventId`). */
    remindersByEntry: computed((): Map<string, ChatReminderModel> =>
      new Map((state.pendingReminders.value() ?? []).map(r => [r.bookmarkEventId, r] as const))),
    /**
     * «Als Transfer senden» (spec 1.115 §4.5): only where the tenant has the file-transfer feature
     * (settled — never on the cold-start guess) and for a registered user who is not a kiosk device.
     */
    canSendTransfer: computed(() =>
      state.featureStore.settled()
      && state.featureStore.isEnabled()('file-transfer')
      && hasRole('registered', state.appStore.currentUser())
      && !isKioskOnly(state.appStore.currentUser())),
  })),

  withMethods((store) => {
    /** In-flight / settled `resolveNotesRoom`, keyed by `tenant:person` so a new login never reuses it. */
    let notesRoomCache: { key: string; promise: Promise<string> } | undefined;

    /** Lower-case okeys aller bekannten Personen — Raummitglieder ohne Person (Matrix-Admin-Dienstkonto) zaehlen nicht. */
    const knownPersonKeys = (): Set<string> => new Set(store.appStore.allPersons().map((p: PersonModel) => p.okey.toLowerCase()));

    /** Synchronous, TENANT-FILTERED snapshot of the rooms — bypasses the rxResource async lag. */
    const roomsSync = (): MatrixRoom[] => filterRoomsOfTenant(
      store.matrixService.roomsCurrentValue,
      store.appStore.allGroupsAndChats(),
      new Set(store.appStore.allPersons().map((p: PersonModel) => p.okey.toLowerCase())),
      store.appStore.tenantId(),
      store.homeServer(),
    );

    /**
     * Report an album-path failure to Sentry (console output never reaches it). Tags only: no
     * signed URL, no file name, no key containing "auth" (Sentry scrubs those).
     */
    const reportVideoAlbumFailure = (error: unknown, level: 'warning' | 'error'): void => {
      const httpStatus = isVideoUploadError(error) ? error.status : undefined;
      const code = httpStatus !== undefined ? 'put' : (callableErrorCode(error) ?? 'unknown');
      captureMessage(`MatrixChatStore.sendFile: chat video album ${level === 'warning' ? 'fallback to Synapse' : 'send failed'} (${code})`, {
        level,
        tags: { context: 'chat-video-album', code, ...(httpStatus !== undefined ? { httpStatus: String(httpStatus) } : {}) },
      });
    };

    /** The person whose transfer cards are cached in `fileTransferCards` (see resetFileTransferCardsFor). */
    let fileTransferCardsOwner = '';
    const resetFileTransferCardsFor = (personKey: string): void => {
      if (personKey === fileTransferCardsOwner) return;
      fileTransferCardsOwner = personKey;
      patchState(store, { fileTransferCards: {} });
    };

    /**
     * Opens the transfer form for the open room (spec 1.115 §4.5), with `files` preset. A group
     * room of this tenant presets its group and gets the card (`chatRoomId`); a DM, ad-hoc chat or
     * pinboard presets its members except me, and no card is posted. The transfer feature is
     * loaded on first use.
     */
    const openFileTransfer = async (files: File[] = []): Promise<void> => {
      const preset = fileTransferRoomPreset(
        store.currentRoomId() ?? '',
        store.currentRoomGroup(),
        store.mentionCandidates().map(p => p.okey),
        store.appStore.currentUser()?.personKey ?? '',
      );
      let transferStore;
      try {
        const { FileTransferStore } = await import('@okr/content-file-transfer-feature');
        transferStore = store.injector.get(FileTransferStore);
      } catch (error) {
        // stale chunk after a deploy, or offline
        warn(`MatrixChatStore.openFileTransfer: loading the transfer feature failed: ${error}`);
        await store.alertService.showToast(store.i18n.fileTransfer_unavailable());
        return;
      }
      await transferStore.openNew({ files, groupKeys: preset.groupKeys, personKeys: preset.personKeys }, preset.chatRoomId);
    };

    /** The plain «zu gross» toast (largest of the files), where no transfer can be offered. */
    const toastVideosTooLarge = async (files: File[]): Promise<void> => {
      const size = Math.max(...files.map(f => f.size));
      await store.alertService.showToast(fill(store.i18n.video_too_large(), { size: fileSizeUnit(size) }));
    };

    /**
     * Videos over the chat cap (MAX_CHAT_VIDEO_BYTES): ONE offer to send all readable ones as a
     * transfer. `unreadable` (failed the read probe right after the pick — a stale iOS handle)
     * and a tenant without transfers get the plain «zu gross» toast.
     */
    const offerVideosAsTransfer = async (readable: File[], unreadable: File[] = []): Promise<void> => {
      if (!store.canSendTransfer()) {
        const all = [...readable, ...unreadable];
        if (all.length > 0) await toastVideosTooLarge(all);
        return;
      }
      if (unreadable.length > 0) await toastVideosTooLarge(unreadable);
      if (readable.length === 0) return;
      const message = readable.length === 1
        ? fill(store.i18n.video_too_large_transfer(), { size: fileSizeUnit(readable[0].size) })
        : fill(store.i18n.video_too_large_transfer_many(), { count: String(readable.length) });
      const ok = await confirm(store.alertController, message, store.i18n.attach_transfer(), store.i18n.cancel(), true);
      if (ok) await openFileTransfer(readable);
    };

    /**
     * Send one video into the room album (spec 1.82 §8). Answers true when the send is settled
     * — sent, or refused with a toast — and false when the Synapse path should take the file
     * instead (the room album was archived/moved, or Synapse could not confirm the membership).
     * Never throws: every failure the member can see has its own toast here, so the callers'
     * generic "x Datei(en)" toast would only repeat it.
     */
    const sendVideoToAlbum = async (roomId: string, file: File, threadId?: string): Promise<boolean> => {
      // The TENANT-FILTERED list (matrix-chat skill): the raw service list spans every tenant.
      // Fallback: the synchronous snapshot while rooms() has not caught up yet (same filter).
      const roomName = (store.rooms().find(r => r.roomId === roomId) ?? roomsSync().find(r => r.roomId === roomId))?.name ?? '';
      try {
        await store.matrixService.sendVideoAsAlbumLink(roomId, roomName, file, threadId,
          () => void store.alertService.showToast(store.i18n.video_uploading()));
        debugMessage(`MatrixChatStore.sendFile: Sent video ${file.name} into the album of room ${roomId}`, store.currentUser());
        return true;
      } catch (error) {
        if (isVideoLimitError(error)) {
          // reached by a drop or a thread send; the composer splits oversize picks off earlier
          if (error.reason === 'size') {
            const readable = await isFileReadable(file);
            await offerVideosAsTransfer(readable ? [file] : [], readable ? [] : [file]);
          }
          else await store.alertService.showToast(fill(store.i18n.video_too_long(), { duration: formatDuration(error.actual) }));
          return true;
        }
        if (videoAlbumFallsBackToSynapse(error)) {
          warn(`MatrixChatStore.sendFile: room album unusable for ${roomId}, sending ${file.name} via Synapse: ${error}`);
          reportVideoAlbumFailure(error, 'warning');
          return false;
        }
        warn(`MatrixChatStore.sendFile: sending video ${file.name} into the album of ${roomId} failed: ${error}`);
        reportVideoAlbumFailure(error, 'error');
        await store.alertService.showToast(store.i18n.files_send_error());
        return true;
      }
    };

    /**
     * Leave the jumped timeline of a room and show its live end («Zum neusten»). Also before
     * sending from a jumped timeline: the sent message would otherwise land in a timeline that
     * is not on screen (spec 1.104 §4.4).
     */
    const leaveJump = (roomId: string): void => {
      if (!store.matrixService.isJumped(roomId)) return;
      store.jumpSeq.value++;
      patchState(store, { jumpTarget: undefined, jumpPending: false, hasMoreHistory: true });
      store.matrixService.returnToLive(roomId);
    };

    return {
      /******************************* Setters *************************** */

      /**
       * Synchronous snapshot of the rooms list — bypasses the rxResource async lag.
       *
       * TENANT-FILTERED, exactly like the `rooms` computed above, and it must stay that way:
       * `matrixService.roomsCurrentValue` is the RAW joined-room list, which spans every tenant
       * (one Matrix account per person, shared across tenants). Callers use this as a fallback
       * when `rooms()` is still empty, so an unfiltered snapshot would surface another tenant's
       * rooms precisely in the case where this tenant has none — e.g. auto-selecting an scs room
       * in the elab app while the room list itself correctly shows "no rooms found".
       */
      getRoomsSync(): MatrixRoom[] {
        return roomsSync();
      },

      /**
       * Room id of the personal notes room, creating it on first use. The open request is shared
       * per (tenant, person): concurrent and later calls reuse its id while the client still knows
       * the room. A failed request, a tenant/person change or a room the client has lost asks the
       * function again.
       */
      async ensureNotesRoomId(): Promise<string> {
        const existing = store.notesRoom();
        if (existing) return existing.roomId;
        const tenantId = store.appStore.tenantId();
        const user = store.appStore.currentUser();
        if (!tenantId || !user) throw new Error('MatrixChatStore.ensureNotesRoomId: no tenant or user');
        if (isKioskOnly(user)) throw new Error('MatrixChatStore.ensureNotesRoomId: kiosk user');
        const key = `${tenantId}:${user.personKey}`;
        if (notesRoomCache?.key === key) {
          const cachedId = await notesRoomCache.promise.catch(() => undefined);
          // Still the same request and the room is still known to the client: reuse it.
          if (cachedId && notesRoomCache?.key === key && store.matrixService.getRoom(cachedId)) return cachedId;
        }
        const promise = store.matrixService.resolveNotesRoom(tenantId, store.i18n.notes_room_name());
        notesRoomCache = { key, promise };
        store.notesRoomRequestedFor.set(key);
        try {
          return await promise;
        } catch (error) {
          if (notesRoomCache?.promise === promise) notesRoomCache = undefined;
          store.notesRoomRequestedFor.set('');
          throw error;
        }
      },

      /** Open the notes room, creating it first if it does not exist yet. */
      async openNotesRoom(): Promise<void> {
        try {
          const roomId = await this.ensureNotesRoomId();
          this.setCurrentRoom(roomId);
        } catch (error) {
          console.error('MatrixChatStore.openNotesRoom: failed', error);
          await store.alertService.showToast(store.i18n.notes_room_error());
        }
      },

      /**
       * @param markRead false when a jump follows (jumpToEvent): the receipt is then left to the
       * auto-receipt effect, which waits until the jump settled and the live end is on screen.
       */
      setCurrentRoom(roomId: string | undefined, markRead = true): void {
        // A pending reply and an open thread both point at a message in a *specific* room.
        // When the user switches rooms, that context no longer applies (and a reply would
        // even target an event that does not exist in the new room), so discard it — matching
        // every mainstream chat client. Only reset on an actual room change, so re-selecting
        // the current room does not nuke an in-progress reply.
        const previous = store.currentRoomId();
        if (roomId !== previous) {
          patchState(store, { replyToMessage: undefined, selectedThreadId: undefined, jumpTarget: undefined, jumpPending: false, threadJumpTarget: undefined, unreadDividerEventId: undefined });
          store.jumpSeq.value++;
          // Leaving a jumped room returns it to live; the next visit opens it as usual.
          if (previous && store.matrixService.isJumped(previous)) store.matrixService.returnToLive(previous);
        }
        // «Ab hier ungelesen» (spec 1.104 §6): a flagged room opens at the flagged message.
        // jumpToEvent switches the room itself (with markRead false, so this branch never
        // recurses), draws the divider, clears the flag and gates the read receipt.
        const unreadFrom = roomId && markRead ? store.matrixService.getUnreadFromEventId(roomId) : undefined;
        if (roomId && unreadFrom) {
          void this.jumpToEvent(roomId, unreadFrom);
          return;
        }
        patchState(store, { currentRoomId: roomId, hasMoreHistory: true });
        if (roomId && markRead) {
          store.matrixService.markRoomAsRead(roomId).catch(err =>
            console.warn('MatrixChatStore.setCurrentRoom: markRoomAsRead failed (non-critical):', err)
          );
        }
      },

      /**
       * Open a room at one message, however old (spec 1.104 §4.4): the list shows that
       * message's context instead of the live timeline, scrolled to it and highlighted. No read
       * receipt is sent for the jump — not here, and not by the auto-receipt effect while the
       * jumped timeline is shown. A deleted or unreadable message shows the `message_gone` toast
       * and leaves the room open on its live timeline.
       */
      async jumpToEvent(roomId: string, eventId: string): Promise<void> {
        // Every open path ends here or in setCurrentRoom (bookmark «Öffnen», matrix.to link,
        // eventId deep link, the flag itself): a flagged room is cleared on any of them.
        const flagged = store.matrixService.getUnreadFromEventId(roomId);
        this.setCurrentRoom(roomId, false);
        // After the room switch (which resets the divider): the divider marks the flagged message.
        if (flagged && flagged === eventId) patchState(store, { unreadDividerEventId: eventId });
        const seq = ++store.jumpSeq.value;
        patchState(store, { jumpPending: true, jumpTarget: undefined, threadJumpTarget: undefined });
        const load = async (id: string): Promise<MatrixJumpResult> => {
          try {
            return await store.matrixService.loadEventContext(roomId, id);
          } catch (error) {
            console.warn('MatrixChatStore.jumpToEvent: failed:', error);
            return 'error';
          }
        };
        const superseded = (): boolean => {
          if (seq === store.jumpSeq.value) return false;
          // Superseded (another jump, another room, «Zum neusten»): a jump that still landed
          // must not stay on screen behind the user's back.
          if (store.currentRoomId() !== roomId && store.matrixService.isJumped(roomId)) store.matrixService.returnToLive(roomId);
          return true;
        };

        const result = await load(eventId);
        // Clear the flag once the jump settled — but keep it after a transient error, so the
        // marker is not lost to a failed load ('gone': the message is deleted, nothing to keep).
        if (flagged && result !== 'error') {
          store.matrixService.clearUnreadFrom(roomId).catch(err =>
            console.warn('MatrixChatStore.jumpToEvent: clearUnreadFrom failed (non-critical):', err)
          );
        }
        if (superseded()) return;
        if (typeof result === 'object') {
          // A thread reply is not in the main list: show its root there and open the thread
          // on it (as a tap on the root's thread indicator does), with the reply highlighted.
          const rootResult = await load(result.rootId);
          if (superseded()) return;
          patchState(store, {
            jumpPending: false, hasMoreHistory: true,
            jumpTarget: rootResult === 'ok' ? result.rootId : undefined,
            selectedThreadId: result.rootId,
            threadJumpTarget: eventId,
          });
          return;
        }
        patchState(store, { jumpPending: false, hasMoreHistory: true, jumpTarget: result === 'ok' ? eventId : undefined });
        if (result === 'gone') await store.alertService.showToast(store.i18n.message_gone());
        else if (result === 'error') await store.alertService.showToast(store.i18n.bookmark_error());
      },

      /** «Zum neusten»: leave the jumped timeline and show the live end of the room. */
      returnToLive(): void {
        const roomId = store.currentRoomId();
        if (roomId) leaveJump(roomId);
      },

      /** Scrolling down in a jumped timeline: load newer messages, back to live at the end. */
      async loadNewerMessages(): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId || !store.matrixService.isJumped(roomId)) return;
        await store.matrixService.paginateForwards(roomId);
      },

      /**
       * Load older messages for the current room (C-5 scroll-up pagination).
       * Updates hasMoreHistory so the UI can stop asking once the room start is reached.
       */
      async loadOlderMessages(): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) return;
        const hasMore = await store.matrixService.paginateRoomBackwards(roomId);
        patchState(store, { hasMoreHistory: hasMore });
      },

      /** Retry a failed attachment of the current room now (tap on its tile). */
      retryMedia(eventId: string): void {
        const roomId = store.currentRoomId();
        if (roomId) store.matrixService.retryMedia(roomId, eventId);
      },

      /** The original of an attachment — the list only shows a scaled preview of large photos. */
      resolveOriginalMediaUrl(message: MatrixMessage): Promise<string> {
        return store.matrixService.resolveOriginalMediaUrl(message);
      },

      markCurrentRoomAsRead(): void {
        const roomId = store.currentRoomId();
        if (!roomId) return;
        store.matrixService.markRoomAsRead(roomId).catch(err =>
          console.warn('MatrixChatStore.markCurrentRoomAsRead: failed (non-critical):', err)
        );
      },

      setSelectedThread(threadId: string | undefined): void {
        if (threadId !== store.selectedThreadId()) patchState(store, { threadJumpTarget: undefined });
        patchState(store, { selectedThreadId: threadId });
      },

      setReplyToMessage(message: MatrixMessage | undefined): void {
        patchState(store, { replyToMessage: message });
      },

      /**
       * Ensure the Matrix client is initialized for the current user.
       * ARCH-1: delegates to the single promise-cached MatrixChatService.ensureInitialized(),
       * which fetches credentials (cached or via the getMatrixCredentials CF) and starts the
       * client exactly once — replacing the former getMatrixToken + initializeMatrix pair that
       * duplicated the early-init service and could mint a second server-side token.
       */
      async ensureInitialized(): Promise<void> {
        await store.matrixService.ensureInitialized();
      },

      clearCredentials(): void {
        store.matrixService.clearStoredCredentials();
      },

      /**
       * Request access to the Matrix room for a group via Cloud Function.
       * The CF will find-or-create the room and force-join the current user via
       * the Synapse admin API (which bypasses the normal Matrix join flow).
       * We follow up with a client-side joinRoom() call so the local SDK state
       * updates immediately without waiting for the next sync cycle.
       */
      async requestGroupRoomAccess(groupId: string): Promise<{ roomId: string; joined: boolean }> {
        // The callable itself lives in MatrixChatService, so the emergency button and this
        // store cannot drift apart on how a group room is resolved. What stays here is the
        // room-list bookkeeping, which only the chat UI cares about.
        const { roomId, joined } = await store.matrixService.requestGroupRoomAccess(groupId);
        // The CF uses the Synapse admin API (private rooms → client join returns 403).
        // Register as pending so updateRoomsList() injects a stub immediately and the
        //   PFX renders the room without waiting for the next sync cycle.
        store.matrixService.registerPendingRoom(roomId, groupId);
        const payload = 'rid:' + roomId + ', gid:' + groupId;
        void store.activityService.log('chat', 'join', store.currentUser(), payload);
        return { roomId, joined };
      },


      /**
       * Einen Raum anlegen — der Modal «Raum hinzufuegen» (＋ in der Raumliste). Der Typ ist
       * eine ausdrueckliche Wahl im Modal (`roomType`), nicht mehr aus der Anzahl der Personen
       * abgeleitet (planning/specs/2026-09-01-adhoc-chats-spec.md, Pinnwand: 1.95):
       *
       * - **direct** → eine Direktnachricht mit genau einer Person. `createDirectRoom` ist
       *   find-or-create, es entsteht also kein zweiter Raum, wenn es den DM schon gibt.
       * - **adhoc** → ein Ad-hoc-Chat mit Pflichtnamen und zwei bis 19 weiteren Personen. Der
       *   Client schreibt nichts nach `groups`; die Cloud Function legt Dokument, Raum und
       *   Mitgliedschaften an und tritt alle bei. Das dauert ein paar Sekunden, deshalb der
       *   Hinweis vor dem Aufruf.
       * - **pinboard** → eine Pinnwand (nur `privileged`; der Modal bietet den Typ sonst nicht
       *   an, und die Cloud Function prueft die Rolle ein zweites Mal). Die Mitglieder ergeben
       *   sich aus den Quellgruppen.
       *
       * Ein bestehender Ad-hoc-Chat bleibt ein Ad-hoc-Chat, auch wenn er auf zwei Mitglieder
       * schrumpft — er hat ein Gruppendokument, eine Historie und einen Alias, und daraus
       * nachtraeglich einen DM zu machen hiesse, beides zu verlieren.
       */
      async createAdhocChat(): Promise<void> {
        const tenantId = store.appStore.tenantId();
        if (!tenantId) return;
        const { AdhocChatNewModal } = await import('./adhoc-chat-new.modal');
        const modal = await store.modalController.create({ component: AdhocChatNewModal });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<AdhocChatFormModel>();
        if (role !== 'confirm' || !data) return;

        switch (data.roomType) {
          case 'direct': {
            if (data.members.length !== 1) return;
            try {
              await this.createDirectRoom(data.members[0].key);
              await store.alertService.showToast(store.i18n.room_create_conf());
            } catch (error) {
              console.error('MatrixChatStore.createAdhocChat: direct room failed:', error);
              await store.alertService.showToast(store.i18n.room_create_error());
            }
            return;
          }
          case 'pinboard': {
            await store.alertService.showToast(store.i18n.pinboard_creating());
            try {
              const result = await store.matrixService.createPinboard({
                tenantId,
                name: data.name.trim(),
                description: data.description.trim(),
                sourceGroupKeys: data.sourceGroups.map((g: AvatarInfo) => g.key),
                joinMode: data.joinMode,
                allowReplyAll: data.allowReplyAll,
              });
              patchState(store, { currentRoomId: result.roomId });
              await store.alertService.showToast(store.i18n.pinboard_create_conf());
            } catch (error) {
              console.error('MatrixChatStore.createAdhocChat: pinboard failed:', error);
              await store.alertService.showToast(store.i18n.pinboard_create_error());
            }
            return;
          }
          default: {
            // 'adhoc'
            if (data.members.length < 2) return;
            await store.alertService.showToast(store.i18n.adhoc_creating());
            try {
              const result = await store.matrixService.createAdhocChat(
                tenantId,
                data.members.map((m: AvatarInfo) => m.key),
                data.name?.trim() || undefined,
              );
              patchState(store, { currentRoomId: result.roomId });
              await store.alertService.showToast(store.i18n.adhoc_create_conf());
            } catch (error) {
              console.error('MatrixChatStore.createAdhocChat: failed:', error);
              await store.alertService.showToast(store.i18n.adhoc_create_error());
            }
          }
        }
      },

      /** Forward a plain message to one or more chats (spec 1.109 §5): picker, send, toasts. */
      async forward(message: MatrixMessage): Promise<void> {
        if (!isForwardable(message.type, message.content ?? {}, !!readBookmark(message.content))) return;
        const candidates = store.rooms().filter((r: MatrixRoom) =>
          store.matrixService.canPostInRoom(r.roomId) && !store.roomPrefs.isHidden(r.roomId));
        const { ForwardMessageModal } = await import('./forward-message.modal');
        const modal = await store.modalController.create({
          component: ForwardMessageModal,
          componentProps: { rooms: candidates, i18n: store.i18n },
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<string[]>();
        if (role !== 'confirm' || !data?.length) return;
        const content = buildForwardContent(message.content ?? {}, {
          sender: message.sender,
          senderName: message.senderName,
          roomId: message.roomId,
          eventId: message.eventId,
        });
        const { ok, failed } = await store.matrixService.forwardMessage(data, content);
        if (ok.length > 0) await store.alertService.showToast(fill(store.i18n.forward_done(), { n: ok.length }));
        for (const roomId of failed) {
          const room = candidates.find((r: MatrixRoom) => r.roomId === roomId);
          await store.alertService.showToast(fill(store.i18n.forward_failed(), { room: room?.name ?? roomId }));
        }
      },

      async editPinboard(pinboard: GroupModel): Promise<void> {
        const groups = store.appStore.allGroups();
        const initial: AdhocChatFormModel = {
          ...newAdhocChatForm('pinboard'),
          name: pinboard.name, description: pinboard.notes ?? '',
          sourceGroups: (pinboard.sourceGroupKeys ?? [])
            .map((k: string) => groups.find((g: GroupModel) => g.okey === k))
            .filter((g): g is GroupModel => !!g)
            .map((g: GroupModel) => getAvatarInfo(g, 'group'))
            .filter((a): a is AvatarInfo => !!a),
          joinMode: pinboard.joinMode ?? 'optOut', allowReplyAll: pinboard.allowReplyAll ?? false,
        };
        const { AdhocChatNewModal } = await import('./adhoc-chat-new.modal');
        const modal = await store.modalController.create({ component: AdhocChatNewModal, componentProps: { mode: 'editPinboard', initial } });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<AdhocChatFormModel>();
        if (role !== 'confirm' || !data) return;
        try {
          await store.matrixService.updatePinboard(pinboard.okey, {
            name: data.name.trim(), description: data.description.trim(),
            sourceGroupKeys: data.sourceGroups.map((g: AvatarInfo) => g.key),
            joinMode: data.joinMode, allowReplyAll: data.allowReplyAll,
          });
          await store.alertService.showToast(store.i18n.pinboard_update_conf());
        } catch (error) {
          console.error('MatrixChatStore.editPinboard: failed:', error);
          await store.alertService.showToast(store.i18n.pinboard_update_error());
        }
      },

      async archivePinboard(pinboard: GroupModel): Promise<boolean> {
        if (!await store.alertService.confirm(store.i18n.pinboard_archive_confirm(), true)) return false;
        try {
          await store.matrixService.archivePinboard(pinboard.okey);
          // Back to the room list in the same patch: the auto-select effect must not re-open this room.
          patchState(store, { currentRoomId: undefined, roomListRequested: true });
          await store.alertService.showToast(store.i18n.pinboard_archive_conf());
          return true;
        } catch (error) {
          console.error('MatrixChatStore.archivePinboard: failed:', error);
          await store.alertService.showToast(store.i18n.pinboard_archive_error());
          return false;
        }
      },

      reloadAvailablePinboards(): void {
        store.availablePinboardsResource.reload();
      },

      async joinPinboard(groupKey: string): Promise<void> {
        try {
          const roomId = await store.matrixService.joinPinboard(groupKey);
          patchState(store, { currentRoomId: roomId || undefined });
          this.reloadAvailablePinboards();
          // Ohne Raum-id holt onMembershipDocWritten den Beitritt nach — der Raum taucht kurz danach auf.
          if (!roomId) await store.alertService.showToast(store.i18n.pinboard_join_pending());
        } catch (error) {
          console.error('MatrixChatStore.joinPinboard: failed:', error);
          await store.alertService.showToast(store.i18n.pinboard_join_error());
        }
      },

      async leavePinboard(pinboard: GroupModel): Promise<boolean> {
        if (!await store.alertService.confirm(store.i18n.pinboard_leave_confirm(), true)) return false;
        try {
          await store.matrixService.leavePinboard(pinboard.okey);
          // Back to the room list in the same patch: the auto-select effect must not re-open this room.
          patchState(store, { currentRoomId: undefined, roomListRequested: true });
          this.reloadAvailablePinboards();
          await store.alertService.showToast(store.i18n.pinboard_leave_conf());
          return true;
        } catch (error) {
          console.error('MatrixChatStore.leavePinboard: failed:', error);
          await store.alertService.showToast(store.i18n.pinboard_leave_error());
          return false;
        }
      },

      /**
       * Einen Ad-hoc-Chat verlassen. Die Cloud Function beendet die Mitgliedschaft;
       * der Rauswurf aus dem Matrix-Raum folgt ueber `onMembershipDocWritten`, also mit
       * ein paar Sekunden Verzoegerung. Der Raum wird sofort abgewaehlt, damit die
       * Ansicht nicht auf einem Chat stehen bleibt, den man gerade verlassen hat.
       */
      async leaveAdhocChat(chat: GroupModel): Promise<boolean> {
        const confirmed = await store.alertService.confirm(store.i18n.details_leave_confirm(), true);
        if (!confirmed) return false;
        try {
          await store.matrixService.leaveAdhocChat(chat.okey);
          // Back to the room list in the same patch: the auto-select effect must not re-open this room.
          patchState(store, { currentRoomId: undefined, roomListRequested: true });
          await store.alertService.showToast(store.i18n.adhoc_leave_conf());
          return true;
        } catch (error) {
          console.error('MatrixChatStore.leaveAdhocChat: failed:', error);
          await store.alertService.showToast(store.i18n.adhoc_leave_error());
          return false;
        }
      },

      /**
       * Edit an existing room (name, topic, avatar).
       * Opens the RoomEditModal pre-filled with the current room data.
       */
      async editRoom(room: MatrixRoom): Promise<void> {
        const modal = await store.modalController.create({
          component: RoomEditModal,
          componentProps: { 
            room, 
            currentUser: store.currentUser(),
            header: store.i18n.room_update_header()
          }
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss();
        if (role !== 'confirm' || !data) return;
        const updated = data as MatrixRoom;
        try {
          await store.matrixService.updateRoom(room.roomId, updated.name, updated.topic);
          if (updated.avatar?.startsWith('http') && updated.avatar !== room.avatar) {
            await store.matrixService.setRoomAvatarFromUrl(room.roomId, updated.avatar);
          }
          await store.alertService.showToast(store.i18n.room_update_conf());
        } catch (error) {
          console.error('MatrixChatStore.editRoom: Failed to update room:', error);
          await store.alertService.showToast(store.i18n.room_update_error());
        }
      },

      /**
       * «Chat-Einstellungen» der versteckten Gruppe des offenen Raums (Vereinschat, Support): wer schreiben
       * darf und wer benachrichtigt wird. Der Chat-Modus bleibt fest (Support immer `ask`).
       * Schreibt nur diese zwei Felder; der Server-Handler uebertraegt `postPolicy` nach Synapse.
       */
      async editHiddenGroupChat(): Promise<void> {
        if (!hasRole('admin', store.appStore.currentUser())) return;
        const group = store.currentHiddenGroup();
        if (!group) return;
        const seeded: ChatSettingsFormModel = {
          postPolicy: group.postPolicy ?? 'all',
          notifyType: group.notifyType ?? 'memberOnly',
        };
        const modal = await store.modalController.create({
          component: ChatSettingsModal,
          componentProps: { i18n: store.i18n, settings: seeded },
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<ChatSettingsFormModel>();
        if (role !== 'confirm' || !data) return;
        const patch = chatSettingsPatch(seeded, data);
        if (Object.keys(patch).length === 0) return;
        try {
          const key = await store.groupService.updateChatSettings(group.okey, patch, store.appStore.currentUser());
          // A failed write already showed GroupService's `update_error` toast and returned undefined.
          if (key) await store.alertService.showToast(store.i18n.settings_conf());
        } catch (error) {
          console.error('MatrixChatStore.editHiddenGroupChat: Failed to update group:', error);
        }
      },

      /**
       * Pin the open room to the top of the room list, or release it again — the `m.favourite`
       * room tag. Personal to the signed-in user and shared across their devices, so no role is
       * needed beyond being in the room.
       */
      async toggleCurrentRoomFavourite(): Promise<void> {
        const room = store.currentRoom();
        if (!room) return;
        const pinned = !!room.isFavourite;
        try {
          await store.matrixService.setRoomFavourite(room.roomId, !pinned);
          await store.alertService.showToast(pinned ? store.i18n.room_unpin_conf() : store.i18n.room_pin_conf());
        } catch (error) {
          console.error('MatrixChatStore.toggleCurrentRoomFavourite: Failed to change the room tag:', error);
          await store.alertService.showToast(store.i18n.room_pin_error());
        }
      },

      /**
       * Create a direct message room with another user.
       * Provisioning of users without Matrix accounts is handled transparently by the service.
       */
      async createDirectRoom(userId: string): Promise<string> {
        if (!store.isMatrixInitialized()) {
          throw new Error('Matrix not initialized');
        }
        const room = await store.matrixService.createDirectRoom(userId);
        patchState(store, { currentRoomId: room.roomId });
        return room.roomId;
      },

      /**
       * Create a group room
       */
      async createGroupRoom(name: string, userIds: string[], topic?: string, visibility = Visibility.Private): Promise<string> {
        if (!store.isMatrixInitialized()) {
          throw new Error('Matrix not initialized');
        }

        const room = await store.matrixService.createGroupRoom(name, userIds, topic, visibility);
        patchState(store, { currentRoomId: room.roomId });
        return room.roomId;
      },

      /**
       * Send a text message
       */
      async sendMessage(text: string, threadId?: string, mentions?: MentionRef[], mentionRoom?: boolean): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) {
          console.warn('MatrixChatStore.sendMessage: No room selected');
          return;
        }
        leaveJump(roomId);

        try {
          await store.matrixService.sendMessage(roomId, text, threadId, mentions, mentionRoom);
          debugMessage(`MatrixChatStore.sendMessage: Sent message to room ${roomId}`, store.currentUser());
        } catch (error) {
          console.error('MatrixChatStore.sendMessage: Failed to send message:', error);
          throw error;
        }
      },

      /**
       * Send a file
       */
      async sendFile(file: File, threadId?: string): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) {
          console.warn('MatrixChatStore.sendFile: No room selected');
          return;
        }
        leaveJump(roomId);

        // Videos the room album accepts go there (spec 1.82 §8). Every send path — single,
        // batch, drop, thread — funnels through here, so they all take the same branch.
        if (isAlbumVideoFile(file) && await sendVideoToAlbum(roomId, file, threadId)) return;

        try {
          await store.matrixService.sendFile(roomId, file, threadId);
          debugMessage(`MatrixChatStore.sendFile: Sent file ${file.name} to room ${roomId}`, store.currentUser());
        } catch (error) {
          console.error('MatrixChatStore.sendFile: Failed to send file:', error);
          throw error;
        }
      },

      /******************************* quick file transfer (spec 1.115 §4.5) *************************** */

      /** «Als Transfer senden» from the composer: the form for this room, no files preset. */
      async sendAsTransfer(): Promise<void> {
        if (!store.canSendTransfer()) return;
        await openFileTransfer();
      },

      /**
       * Videos over the chat cap from one pick (or drop): one offer for all readable ones, the
       * «zu gross» toast for the rest. See offerVideosAsTransfer.
       */
      async offerVideosAsTransfer(readable: File[], unreadable: File[] = []): Promise<void> {
        await offerVideosAsTransfer(readable, unreadable);
      },

      /**
       * The store outlives a logout: drops the cached cards when the logged-in person changes
       * (driven by the effect in withHooks), so one person's cards never show to the next one.
       */
      resetFileTransferCardsFor(personKey: string): void {
        resetFileTransferCardsFor(personKey);
      },

      /**
       * Loads the cards of the transfers in view — each key once per session (`getFileTransfer`
       * checks that the viewer may see it). Expired reads «abgelaufen», not-found «Nicht für dich
       * freigegeben» (fileTransferCardStatusOf); any other failure leaves the plain message in place
       * until the visible cards change again.
       */
      ensureFileTransferCards(keys: string[]): void {
        const owner = store.appStore.currentUser()?.personKey ?? '';
        resetFileTransferCardsFor(owner);
        if (!owner) return;
        const known = store.fileTransferCards();
        // a failed load is not known: the next change of the visible cards retries it
        const todo = keys.filter(k => !known[k] || known[k].status === 'failed');
        if (todo.length === 0) return;
        const setCard = (key: string, card: ChatFileTransferCard): void => {
          if (fileTransferCardsOwner !== owner) return;   // answered after a logout
          patchState(store, { fileTransferCards: { ...store.fileTransferCards(), [key]: card } });
        };
        for (const key of todo) {
          setCard(key, { status: 'loading' });
          store.fileTransferService.get(key).then(
            view => setCard(key, { status: 'ready', view }),
            error => setCard(key, { status: fileTransferCardStatusOf(fileTransferFailureOf(error)) }),
          );
        }
      },

      /**
       * A file button on a transfer card. MUST run synchronously inside the tap: an inline file
       * opens in a tab that is opened before the first await (Safari blocks it afterwards).
       */
      openTransferFile(transferKey: string, event: FileTransferOpenEvent): void {
        const view = store.fileTransferCards()[transferKey]?.view;
        if (!view) return;
        openFileTransferFile(view, event,
          (index, disposition) => store.fileTransferService.openFile(transferKey, index, disposition),
          { videoInTab: true },
        ).catch(async (error: unknown) => {
          const status = fileTransferCardStatusOf(fileTransferFailureOf(error));
          if (status === 'failed') {
            await store.alertService.showToast(store.i18n.fileTransfer_openFailed());
            return;
          }
          patchState(store, { fileTransferCards: { ...store.fileTransferCards(), [transferKey]: { status, view } } });
          await store.alertService.showToast(status === 'notShared' ? store.i18n.fileTransfer_notShared() : store.i18n.fileTransfer_expired());
        });
      },

      /**
       * Send location
       */
      async sendLocation(text: string, latitude: number, longitude: number, threadId?: string): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) {
          console.warn('MatrixChatStore.sendLocation: No room selected');
          return;
        }
        leaveJump(roomId);

        try {
          await store.matrixService.sendLocation(roomId, text, latitude, longitude, threadId);
          debugMessage(`MatrixChatStore.sendLocation: Sent location to room ${roomId}`, store.currentUser());
        } catch (error) {
          console.error('MatrixChatStore.sendLocation: Failed to send location:', error);
          throw error;
        }
      },

      /**
       * Send a poll (MSC3381)
       */
      async sendPoll(data: MatrixPollData): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) {
          console.warn('MatrixChatStore.sendPoll: No room selected');
          return;
        }
        leaveJump(roomId);
        try {
          await store.matrixService.sendPoll(roomId, data);
          debugMessage(`MatrixChatStore.sendPoll: Sent poll "${data.question}" to room ${roomId}`, store.currentUser());
        } catch (error) {
          console.error('MatrixChatStore.sendPoll: Failed to send poll:', error);
          throw error;
        }
      },

      /**
       * Vote on a poll (MSC3381)
       */
      async sendPollResponse(pollEventId: string, answerIds: string[]): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) {
          console.warn('MatrixChatStore.sendPollResponse: No room selected');
          return;
        }
        try {
          await store.matrixService.sendPollResponse(roomId, pollEventId, answerIds);
        } catch (error) {
          console.error('MatrixChatStore.sendPollResponse: Failed to send poll response:', error);
          throw error;
        }
      },

      /**
       * End a poll (MSC3381) — only the creator should call this
       */
      async endPoll(pollEventId: string): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) {
          console.warn('MatrixChatStore.endPoll: No room selected');
          return;
        }
        try {
          await store.matrixService.sendPollEnd(roomId, pollEventId);
        } catch (error) {
          console.error('MatrixChatStore.endPoll: Failed to end poll:', error);
          throw error;
        }
      },

      /**
       * Edit a running poll — only its own sender can (other clients ignore anybody else's
       * replacement). The caller has already resolved the answer ids via buildEditedPollAnswers.
       */
      async editPoll(pollEventId: string, poll: PollDef): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) {
          console.warn('MatrixChatStore.editPoll: No room selected');
          return;
        }
        try {
          await store.matrixService.editPoll(roomId, pollEventId, poll.question, poll.answers, poll.maxSelections);
        } catch (error) {
          console.error('MatrixChatStore.editPoll: Failed to edit poll:', error);
          throw error;
        }
      },

      /**
       * Send a reaction emoji to a message (called from the reaction chip in the message list).
       */
      async sendReaction(eventId: string, emoji: string): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) return;
        try {
          await store.matrixService.reactToMessage(roomId, eventId, emoji);
        } catch (error) {
          console.error('MatrixChatStore.sendReaction: Failed to react:', error);
        }
      },

      /**
       * «+ Reaktion»: the full emoji list (same picker as the chat input), then react with the pick.
       */
      async reactToMessage(message: MatrixMessage): Promise<void> {
        const roomId = message.roomId || store.currentRoomId();
        if (!roomId) return;
        const modal = await store.modalController.create({
          component: EmojiPickerModal,
          componentProps: { title: store.i18n.msg_react_header() },
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<string>();
        if (role !== 'confirm' || !data) return;
        try {
          await store.matrixService.reactToMessage(roomId, message.eventId, data);
        } catch (error) {
          console.error('MatrixChatStore.reactToMessage: Failed to react:', error);
        }
      },

      /**
       * Answer an SOS alarm so every responder in the room sees who is on it: «📞 X ruft an»
       * when the number was tapped, «✋ X übernimmt» for the takeover button. Posted as a reply
       * to the alarm (the room is the caller's ask room with the whole Notfall group). Once per
       * alarm and kind per session. Reports a failure, never throws: on a tapped number the
       * dialer is already open and must not be disturbed.
       */
      async answerEmergency(message: MatrixMessage, kind: 'call' | 'takeOver'): Promise<void> {
        const user = store.appStore.currentUser();
        const roomId = message.roomId || store.currentRoomId();
        const id = `${message.eventId}:${kind}`;
        if (!user || !roomId || answeredAlarms.has(id)) return;
        answeredAlarms.add(id);
        const name = `${user.firstName} ${user.lastName}`.trim();
        const text = fill(kind === 'call' ? store.i18n.emergency_calling() : store.i18n.emergency_takenOver(), { name });
        try {
          await store.matrixService.sendReply(roomId, text, message.eventId, message.body, message.sender, message.senderName);
        } catch (error) {
          answeredAlarms.delete(id);
          console.error(`MatrixChatStore.answerEmergency(${kind}): Failed:`, error);
          await store.alertService.showToast(store.i18n.emergency_answerFailed());
        }
      },

      /**
       * Send a reply to a message (called from the chat input when replyToMessage is set).
       */
      async sendReply(text: string, mentions?: MentionRef[], mentionRoom?: boolean): Promise<void> {
        const roomId = store.currentRoomId();
        const replyTo = store.replyToMessage();
        if (!roomId) return;
        leaveJump(roomId);
        try {
          if (replyTo) {
            await store.matrixService.sendReply(roomId, text, replyTo.eventId, replyTo.body, replyTo.sender, replyTo.senderName, undefined, mentions, mentionRoom);
            patchState(store, { replyToMessage: undefined });
          } else {
            await store.matrixService.sendMessage(roomId, text, undefined, mentions, mentionRoom);
          }
        } catch (error) {
          console.error('MatrixChatStore.sendReply: Failed:', error);
          throw error;
        }
      },

      /** Vor jedem Aushang: «{count} Mitglieder werden … benachrichtigt» (bei 1 die Einzahl). true = senden. */
      async confirmPinboardBroadcast(): Promise<boolean> {
        const roomId = store.currentRoomId();
        if (!roomId || !store.currentPinboard()) return true;
        const count = pinboardBroadcastCount(
          store.matrixService.getRoomMemberPersonKeys(roomId), store.appStore.currentUser()?.personKey ?? '', knownPersonKeys());
        const message = count === 1
          ? store.i18n.pinboard_broadcast_confirm_one()
          : fill(store.i18n.pinboard_broadcast_confirm(), { count });
        return store.alertService.confirm(message, true);
      },

      /**
       * «Privat antworten»: DM mit der Person öffnen, die den Aushang geschrieben hat, und den
       * Entwurf vorbelegen. Der Entwurf steht in localStorage['chat-draft:<roomId>'] BEVOR der
       * Raum gewechselt wird — die Eingabe stellt ihn beim Raumwechsel wieder her.
       */
      async replyPrivately(message: MatrixMessage): Promise<void> {
        try {
          const room = await store.matrixService.createDirectRoom(message.sender);
          const draft = pinboardReplyDraft(message.body ?? '', store.i18n.pinboard_reply_draft());
          try { localStorage.setItem(`chat-draft:${room.roomId}`, draft); } catch { /* private mode — open the DM without a draft */ }
          patchState(store, { currentRoomId: room.roomId, replyToMessage: undefined });
        } catch (error) {
          console.error('MatrixChatStore.replyPrivately: failed:', error);
          await store.alertService.showToast(store.i18n.room_create_error());
        }
      },

      /**
       * Open a thread under the given message and prompt for a reply.
       */
      async replyInThread(message: MatrixMessage): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) return;
        const text = await store.alertService.okrPrompt(store.i18n.thread_reply_header(), store.i18n.thread_reply_placeholder());
        if (!text?.trim()) return;
        try {
          await store.matrixService.sendMessage(roomId, text.trim(), message.eventId);
          patchState(store, { selectedThreadId: message.eventId });
        } catch (error) {
          console.error('MatrixChatStore.replyInThread: Failed:', error);
          await store.alertService.showToast(store.i18n.thread_reply_error());
        }
      },

      /**
       * The tenant's support room, joining it when needed. Always resolved by the server from the
       * group key: a room found by its name could be anybody's, and reports are confidential.
       * A support group in `chatMode: 'ask'` gives the user their own room.
       * Undefined for a tenant without a support group.
       */
      async findOrJoinSupportRoom(): Promise<string | undefined> {
        const groupId = `${store.appStore.tenantId()}_support`;
        try {
          const { roomId } = await store.matrixService.requestGroupRoomAccess(groupId);
          if (!store.rooms().some(r => r.roomId === roomId)) store.matrixService.registerPendingRoom(roomId, groupId);
          return roomId;
        } catch (error) {
          console.warn('MatrixChatStore.findOrJoinSupportRoom: no support room:', error);
          return undefined;
        }
      },

      /**
       * Block the sender of a message (App Store 1.2): their messages disappear at once, and the
       * support channel is told. The notice is best effort — blocking never depends on it — and is
       * only sent where the blocked person cannot read it, now or later: a `shared` support room is
       * open to every user of the tenant, so no notice goes there.
       */
      async blockSender(message: MatrixMessage): Promise<void> {
        const name = message.senderName || store.matrixService.getUserName(message.sender);
        const question = fill(store.i18n.msg_block_confirm(), { name });
        if (!await store.alertService.confirm(question, true)) return;
        try {
          await store.matrixService.setUserBlocked(message.sender, true);
        } catch (error) {
          console.error('MatrixChatStore.blockSender: Failed:', error);
          await store.alertService.showToast(store.i18n.msg_block_error());
          return;
        }
        await store.alertService.showToast(store.i18n.msg_block_conf());
        const user = store.currentUser();
        const notice = fill(store.i18n.msg_block_notice(), { blocker: user ? `${user.firstName} ${user.lastName}` : '', name });
        try {
          const roomId = await this.findOrJoinSupportRoom();
          const support = store.appStore.allGroupsAndChats().find(g => g.okey === `${store.appStore.tenantId()}_support`);
          if (roomId && support && support.chatMode !== 'shared' && !await store.matrixService.isJoinedMember(roomId, message.sender)) await store.matrixService.sendMessage(roomId, `🚫 ${notice}\nhttps://matrix.to/#/${message.roomId}/${message.eventId}`);
        } catch (error) {
          console.warn('MatrixChatStore.blockSender: support notice not sent:', error);
        }
      },

      async unblockUser(userId: string): Promise<void> {
        try {
          await store.matrixService.setUserBlocked(userId, false);
        } catch (error) {
          console.error('MatrixChatStore.unblockUser: Failed:', error);
          await store.alertService.showToast(store.i18n.msg_block_error());
        }
      },

      /**
       * Ask for a comment and send a report to the support channel.
       */
      async reportMessage(message: MatrixMessage): Promise<void> {
        const comment = await store.alertService.okrPrompt(store.i18n.msg_report_header(), store.i18n.msg_report_placeholder());
        if (!comment?.trim()) return;
        const roomId = await this.findOrJoinSupportRoom();
        if (!roomId) {
          await store.alertService.showToast(store.i18n.msg_report_noChannel());
          return;
        }
        const user = store.currentUser();
        const senderLabel = user ? `${user.firstName} ${user.lastName}` : message.sender;
        const matrixLink = `https://matrix.to/#/${message.roomId}/${message.eventId}`;
        const from = store.i18n.msg_report_messageFrom();
        const msg = store.i18n.msg_report_message();
        const cmt = store.i18n.msg_report_comment();
        const showMessage = store.i18n.msg_report_showMessage();
        const reportText =
          `🚨 ${from} ${senderLabel}\n` +
          `${msg}: "${message.body}"\n` +
          `${cmt}: ${comment.trim()}\n` +
          `RoomId: ${message.roomId}\n` +
          `MsgId: ${message.eventId}`;
        const reportHtml =
          `🚨 <b>${from} ${escapeHtml(senderLabel)}</b><br>` +
          `${msg}: „${escapeHtml(message.body)}"<br>` +
          `${cmt}: ${escapeHtml(comment.trim())}<br>` +
          `<a href="${matrixLink}">${showMessage}</a>`;
        try {
          await store.matrixService.sendHtmlMessage(roomId, reportText, reportHtml);
          await store.alertService.showToast(store.i18n.msg_report_conf());
        } catch (error) {
          console.error('MatrixChatStore.reportMessage: Failed:', error);
          await store.alertService.showToast(store.i18n.msg_report_error());
        }
      },

      /**
       * Copy message body to clipboard.
       */
      async copy(message: MatrixMessage): Promise<void> {
        await copyToClipboardWithConfirmation(store.toastController, message.body);
      },

      /**
       * Open the message info modal (spec 1.109 §7). Resolves with the emoji of a tapped reaction
       * chip — the caller then opens the reaction details — or undefined when just closed.
       */
      async showMessageInfo(message: MatrixMessage): Promise<string | undefined> {
        const currentUserId = store.matrixService.getCurrentUserId();
        const sdkRoom = store.matrixService.getRoom(message.roomId);
        const eligibleReaderCount = (sdkRoom?.getJoinedMembers() ?? [])
          .filter((m: { userId: string }) => m.userId !== currentUserId && !isServiceAccount(m.userId)).length;
        const props = buildMessageInfoProps({
          message,
          roomName: store.rooms().find((r) => r.roomId === message.roomId)?.name ?? sdkRoom?.name ?? '',
          timeline: [...store.messages(), ...store.threadMessages()],
          receiptsByEventId: store.receiptsByEventId(),
          eligibleReaderCount,
          currentUserId,
          senderOf: (roomId, eventId) => store.matrixService.getEventSender(roomId, eventId),
          isAdmin: hasRole('admin', store.appStore.currentUser()),
          appOrigin: store.appStore.appOrigin(),
          i18n: store.i18n,
        });
        const modal = await store.modalController.create({ component: MessageInfoModal, componentProps: props });
        await modal.present();
        const { role, data } = await modal.onDidDismiss();
        return role === 'reaction' && typeof data === 'string' ? data : undefined;
      },

      /**
       * «Mitteilung ändern»: edit modal (text + emoji picker), then send the edit.
       */
      async editMessage(message: MatrixMessage): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) return;
        const modal = await store.modalController.create({
          component: MessageEditModal,
          componentProps: { i18n: store.i18n, body: message.body },
        });
        await modal.present();
        const { data: newText, role } = await modal.onDidDismiss<string>();
        if (role !== 'confirm' || !newText?.trim() || newText.trim() === message.body) return;
        if (containsBlockedWord(newText)) {
          await store.alertService.showToast(store.i18n.msg_filter_blocked());
          return;
        }
        try {
          await store.matrixService.editMessage(roomId, message.eventId, newText.trim());
          await store.alertService.showToast(store.i18n.msg_update_conf());
        } catch (error) {
          console.error('MatrixChatStore.editMessage: Failed:', error);
          await store.alertService.showToast(store.i18n.msg_update_error());
        }
      },

      /**
       * Confirm and delete (redact) a message.
       */
      async deleteMessage(message: MatrixMessage): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) return;
        const ok = await store.alertService.confirm(store.i18n.msg_delete_confirm(), true);
        if (!ok) return;
        // A bookmark card with a pending reminder: cancel the reminder BEFORE redacting the entry
        // (spec 1.104 §5.2), else the sweep would reply to a deleted entry. A failed cancel keeps the card.
        const pending = store.isCurrentRoomNotes() ? store.remindersByEntry().get(message.eventId) : undefined;
        if (pending && !(await store.reminderService.cancel(pending, store.i18n.reminder_error()))) return;
        try {
          await store.matrixService.deleteMessage(roomId, message.eventId);
          await store.alertService.showToast(store.i18n.msg_delete_conf());
        } catch (error) {
          console.error('MatrixChatStore.deleteMessage: Failed:', error);
          await store.alertService.showToast(store.i18n.msg_delete_error());
        }
      },

      /**
       * «Ab hier ungelesen» (spec 1.104 §6): flag the room unread from this message, then leave
       * it back to the room list. Leaving is what keeps the auto-receipt effect from undoing the
       * flag. Returns false (with a toast) when the flag could not be written; the room stays open.
       */
      async markUnreadFromHere(message: MatrixMessage): Promise<boolean> {
        const roomId = message.roomId || store.currentRoomId();
        if (!roomId || isKioskOnly(store.appStore.currentUser())) return false;
        try {
          await store.matrixService.markUnreadFrom(roomId, message.eventId);
        } catch (error) {
          console.error('MatrixChatStore.markUnreadFromHere: Failed:', error);
          await store.alertService.showToast(store.i18n.unread_from_error());
          return false;
        }
        patchState(store, { roomListRequested: true });
        if (store.currentRoomId() === roomId) this.setCurrentRoom(undefined);
        return true;
      },

      /** The chat page has shown the room list that «Ab hier ungelesen» asked for. */
      consumeRoomListRequest(): void {
        patchState(store, { roomListRequested: false });
      },

      /** A room was left, archived or hidden from the Chat-Details page: back to the room list. */
      exitRoomToList(roomId: string): void {
        // roomListRequested first: the auto-select effect must not re-open the room just left.
        patchState(store, { roomListRequested: true });
        if (store.currentRoomId() === roomId) this.setCurrentRoom(undefined);
      },

      /**
       * «Merken»: post a bookmark entry for the message into the user's notes room.
       * Returns the entry's event id; the toast offers to open the notes room.
       */
      async bookmarkMessage(message: MatrixMessage): Promise<string> {
        try {
          const notesRoomId = await this.ensureNotesRoomId();
          const roomId = message.roomId || store.currentRoomId() || '';
          const roomName = (store.rooms().find(r => r.roomId === roomId))?.name ?? '';
          const content = buildBookmarkContent(message, roomName, { saved: store.i18n.bookmark_saved_prefix() });
          const entryId = await store.matrixService.sendCustomMessage(notesRoomId, content);
          const toast = await store.toastController.create({
            message: store.i18n.bookmark_saved(),
            duration: 4000,
            position: 'bottom',
            buttons: [{ text: store.i18n.bookmark_open(), role: 'open', handler: () => { void this.openNotesRoom(); } }],
          });
          await toast.present();
          return entryId;
        } catch (error) {
          console.error('MatrixChatStore.bookmarkMessage: Failed:', error);
          await store.alertService.showToast(store.i18n.bookmark_error());
          return '';
        }
      },

      /**
       * «Merken mit Erinnerung»: post the bookmark entry first, then create the reminder that
       * points at it (spec 1.104 §5.2). If the reminder cannot be saved the bookmark stays —
       * the user keeps the note and is told the reminder failed.
       */
      async bookmarkWithReminder(message: MatrixMessage, dueAt: number): Promise<void> {
        const entryId = await this.bookmarkMessage(message);
        if (!entryId) return;
        try {
          const tenantId = store.appStore.tenantId();
          const personKey = store.appStore.currentUser()?.personKey;
          if (!tenantId || !personKey) throw new Error('MatrixChatStore.bookmarkWithReminder: no tenant or user');
          const roomId = message.roomId || store.currentRoomId() || '';
          const roomName = (store.rooms().find(r => r.roomId === roomId))?.name ?? '';
          const reminder = new ChatReminderModel(tenantId);
          reminder.personKey = personKey;
          reminder.dueAt = dueAt;
          reminder.notesRoomId = await this.ensureNotesRoomId();
          reminder.bookmarkEventId = entryId;
          reminder.roomId = roomId;
          reminder.eventId = message.eventId;
          reminder.title = reminderTitle(message.senderName, roomName);
          await store.reminderService.create(reminder, store.i18n.reminder_error());
        } catch (error) {
          console.error('MatrixChatStore.bookmarkWithReminder: Failed:', error);
          await store.alertService.showToast(store.i18n.reminder_error());
        }
      },

      /**
       * Change (`dueAt` set) or remove (`undefined`) the reminder of a bookmark card. A card
       * without a reminder gets a new one, built from the entry's own bookmark data.
       */
      async setReminder(entry: MatrixMessage, dueAt: number | undefined): Promise<void> {
        const existing = store.remindersByEntry().get(entry.eventId);
        const errorMessage = store.i18n.reminder_error();
        if (existing) {
          if (dueAt === undefined) await store.reminderService.cancel(existing, errorMessage);
          else await store.reminderService.reschedule(existing, dueAt, errorMessage);
          return;
        }
        if (dueAt === undefined) return;
        const bookmark = readBookmark(entry.content);
        const tenantId = store.appStore.tenantId();
        const personKey = store.appStore.currentUser()?.personKey;
        if (!bookmark || !tenantId || !personKey) return;
        const reminder = new ChatReminderModel(tenantId);
        reminder.personKey = personKey;
        reminder.dueAt = dueAt;
        reminder.notesRoomId = entry.roomId || store.currentRoomId() || '';
        reminder.bookmarkEventId = entry.eventId;
        reminder.roomId = bookmark.roomId;
        reminder.eventId = bookmark.eventId;
        reminder.title = reminderTitle(bookmark.senderName, bookmark.roomName);
        await store.reminderService.create(reminder, errorMessage);
      },

      /**
       * Send typing notification
       */
      async sendTyping(isTyping: boolean): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) return;

        try {
          await store.matrixService.sendTyping(roomId, isTyping);
        } catch (error) {
          console.error('MatrixChatStore.sendTyping: Failed to send typing:', error);
        }
      },

      /**
       * Send read receipt
       */
      async sendReadReceipt(eventId: string): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) return;

        try {
          await store.matrixService.sendReadReceipt(roomId, eventId);
        } catch (error) {
          console.error('MatrixChatStore.sendReadReceipt: Failed to send read receipt:', error);
        }
      },

      /**
       * Search for users
       */
      async searchUsers(searchTerm: string): Promise<any[]> {
        try {
          return await store.matrixService.searchUsers(searchTerm);
        } catch (error) {
          console.error('MatrixChatStore.searchUsers: Search failed:', error);
          return [];
        }
      },

      /**
       * Set user avatar from existing URL
       */
      async setUserAvatarFromUrl(avatarUrl: string): Promise<string> {
        try {
          const currentMxc = store.matrixService.getCurrentUser()?.avatarUrl;  // Check current Matrix avatar MXC
          if (currentMxc) {
            console.log('MatrixChatStore: Avatar already set, skipping sync');
            return currentMxc;
          }
          const matrixAvatarUrl = await store.matrixService.setUserAvatarFromUrl(avatarUrl);
          console.log('MatrixChatStore: User avatar updated successfully');
          return matrixAvatarUrl;
        } catch (error) {
          console.error('MatrixChatStore.setUserAvatarFromUrl: Failed to set avatar:', error);
          throw error;
        }
      },

      /**
       * Get current user's avatar URL
       */
      getUserAvatarUrl(width = 96, height = 96): string | undefined {
        return store.matrixService.getUserAvatarUrl(width, height);
      },


      /**
       * Leave current room
       */
      async leaveRoom(): Promise<boolean> {
        const roomId = store.currentRoomId();
        if (!roomId) return false;

        try {
          await store.matrixService.leaveRoom(roomId);
          void store.activityService.log('chat', 'leave', store.currentUser(), 'SUCCESS rid:' + roomId);
          // A jumped window of the left room must not survive it (no reload against a left room).
          store.jumpSeq.value++;
          if (store.matrixService.isJumped(roomId)) store.matrixService.returnToLive(roomId, false);
          patchState(store, { currentRoomId: undefined, roomListRequested: true, jumpTarget: undefined, jumpPending: false, threadJumpTarget: undefined });
          return true;
        } catch (error) {
          void store.activityService.log('chat', 'leave', store.currentUser(), 'ERROR rid:' + roomId);
          console.error('MatrixChatStore.leaveRoom: Failed to leave:', error);
          return false;
        }
      },

      // ─── Video calls ────────────────────────────────────────────────────────

      /**
       * The Matrix call of a kiosk call room (spec 1.187 §8) — the admin rings the kiosk, which auto-answers. Refused
       * in any other room: chat calls there run on Jitsi (`startJitsiCall`).
       */
      async startKioskCall(): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId || !store.matrixService.isKioskCallRoom(roomId)) return;
        await store.matrixService.startVideoCall(roomId, store.currentUser());
      },

      /**
       * The chat's Jitsi call (spec 1.187 §8): `startVideoCall` with `origin: 'chat'` — the server reads the room's
       * members and rings up to `VIDEO_CHAT_RING_LIMIT` of them — then the shared call view. A bigger room rings nobody
       * and gets the notice «Video-Anruf läuft — beitreten» with the call's link; when nobody answered, the room gets
       * «Verpasster Video-Anruf von <Name>» once the call view closes. Both are posted from the caller's device only.
       * The launcher shows «Verbinde…» and every refusal or error as a toast; this method never throws.
       */
      async startJitsiCall(): Promise<void> {
        const roomId = store.currentRoomId();
        if (!roomId) return;
        const started = await store.injector.get(VideoCallLauncherService).start({ origin: 'chat', matrixRoomId: roomId });
        if (!started) return;
        void store.activityService.log('chat', 'startvideo', store.currentUser(), `${roomId}: JITSI ${started.callId}`);
        if (started.ringLimitExceeded) {
          const url = `${store.appStore.appOrigin()}/call/${encodeURIComponent(started.callId)}`;
          store.matrixService.sendCallNotice(roomId, fill(store.i18n.call_room_notice(), { url }));
          return;
        }
        if (started.viewClosed) void this.noticeMissedCall(roomId, started.callId, started.viewClosed);
      },

      /**
       * After the caller's call view closed: wait (at most `MISSED_NOTICE_WAIT_MS`) for the call document's final
       * states and post «Verpasster Video-Anruf von <Name>» when nobody answered (`missedCallOutcome`). Still ringing
       * after the wait — the call went on in another tab — posts nothing. Never throws.
       */
      async noticeMissedCall(roomId: string, callId: string, viewClosed: Promise<unknown>): Promise<void> {
        try {
          await viewClosed;
          const myKey = store.currentUser()?.personKey ?? '';
          const final = await firstValueFrom(store.injector.get(VideoCallService).watchCall(callId).pipe(
            filter((call) => !!call && missedCallOutcome(call, myKey) !== 'open'),
            take(1),
            timeout({ first: MISSED_NOTICE_WAIT_MS }),
          ));
          if (!final || missedCallOutcome(final, myKey) !== 'missed') return;
          const name = final.callerName || `${store.currentUser()?.firstName ?? ''} ${store.currentUser()?.lastName ?? ''}`.trim();
          store.matrixService.sendCallNotice(roomId, fill(store.i18n.call_missed_notice(), { name }));
        } catch (err) {
          debugMessage(`MatrixChatStore.noticeMissedCall(${callId}): no notice (${err})`);
        }
      },

      /**
       * The Matrix call overlay's controls: the admin side of a kiosk call, including answering the kiosk's «Support
       * anrufen» — permanent. Until the 1.187 minVersion they also answer an old client's non-kiosk Matrix call; after
       * it that case is moot and nothing is removed (see `MatrixCallService.handleIncomingCall`).
       */
      hangupCall(): void {
        store.matrixService.hangupCall();
      },

      async answerCall(): Promise<void> {
        await store.matrixService.answerCall();
      },

      /**
       * Cleanup on destroy
       */
      async cleanup(): Promise<void> {
        // disconnect() flips MatrixChatService.initialized → false, which the
        // isMatrixInitialized computed reflects automatically (C-9); only the
        // local selection state needs resetting here.
        await store.matrixService.disconnect();
        patchState(store, { currentRoomId: undefined, selectedThreadId: undefined, hasMoreHistory: true });
      },
    };
  }),
  // Pin / unpin / banner menu / pin list (spec 1.109 §6) — see pins.feature.ts.
  // Chat-Details: mute tile, hide / archive / leave, remove members (spec 1.109 §8) — see room-details.feature.ts.
  // «Alle stummschalten» bell and «Wieder einblenden» (spec 1.109 §9, §10.1) — see room-mute.feature.ts.
  withMethods((store) => ({ ...pinMethods(store), ...roomDetailsMethods(store), ...roomMuteMethods(store), ...bridgedRoomsMethods(store) })),
  // Quick file-transfer cards are cached per person: a new login empties the cache (15th feature —
  // signalStore takes at most 15; merge before adding another).
  withHooks((store) => ({
    onInit(): void {
      effect(() => {
        const personKey = store.appStore.currentUser()?.personKey ?? '';
        untracked(() => store.resetFileTransferCardsFor(personKey));
      });
    },
  })),
);


@Injectable({
  providedIn: 'root'
})
export class MatrixChatStore extends _MatrixChatStore {
  constructor() {
    super();
  }
}