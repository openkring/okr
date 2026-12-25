import { computed, effect, inject, Injectable } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { captureMessage } from '@sentry/angular';
import { createClient, IndexedDBStore, MemoryStore, MatrixClient, MatrixEvent, Room, RoomMember, EventType, EventTimeline, MsgType, RelationType, IContent, ISendEventResponse, MatrixError, RoomStateEvent, RoomEvent, ClientEvent, ICreateRoomOpts, Visibility, Preset, User, ReceiptType, type MatrixCall, type Store, type IRoomTimelineData } from 'matrix-js-sdk';
import { BehaviorSubject, combineLatest, Observable, Subject, timer } from 'rxjs';
import { distinctUntilChanged, map } from 'rxjs/operators';

import { getFunctions, httpsCallable } from 'firebase/functions';

import { MatrixConfig, MatrixMessage, MatrixReadReceipt, MatrixRoom, TypingNotification, UserModel } from '@okr/shared-models';
import { APP_STORE_MIN, ChatStatusService } from '@okr/shared-data-access';
import { checkVideoLimits, debugData, debugMessage, MAX_CHAT_VIDEO_BYTES } from '@okr/shared-util-core';
import { OKR_VIDEO_FIELD, videoLink } from '@okr/content-document-util';
import { convertHeicToJpeg, isHeicFile, materializeFile, resolveFileMimeType, extractVideoPoster, UploadTooLargeError, initMatrixLogLevel, ensurePromiseWithResolvers, buildMentionContent, buildEmergencyContent, EmergencyAlarmParts, escapeHtml, MentionRef, OKR_TENANT_EVENT, resolveMatrixDisplayName, canPostWithPower, VideoLimitError, VideoUploadError, buildPollContent, PollAnswerDef, POLL_START_EVENT, PinboardInput, AvailablePinboard, UNREAD_FROM_EVENT, MARKED_UNREAD_EVENT, flaggedUnreadFrom, countUnmutedUnread, filterRoomsOfTenant, shouldClaimDirectRoom, serverNameOf, indexBookmarkEntries, bookmarkedMessageIds, PinPreview, pinPreviewOf, storedCredentialsAction, syncStoreDecision, isKioskCallRoom, guardSyncStore } from '@okr/chat-util';

import { mediaMimeHint, mxcAvatarHttpUrl } from './matrix-helpers';
import { MatrixMediaService } from './matrix-media.service';
import { MatrixCallService } from './matrix-call.service';
import { MatrixDirectRoomService } from './matrix-direct-room.service';
import { MatrixRoomListService } from './matrix-room-list.service';
import { MatrixRoomPrefsService } from './matrix-room-prefs.service';
import { MatrixPinsService } from './matrix-pins.service';
import { MatrixJumpResult, MatrixJumpState, MatrixMessageService } from './matrix-message.service';
import { activeFirebaseApp } from '@okr/shared-config';

/** IndexedDB of matrix-js-sdk's sync store (one per origin). */
const MATRIX_STORE_DB_NAME = 'okr-matrix';
/** The Matrix user whose sync the store holds; changes only together with a reset of the store. */
const MATRIX_STORE_OWNER_KEY = 'okr-matrix.owner';

/**
 * SCS-92: refresh a Matrix access token this long before it lapses, so a session that
 * starts just under the wire doesn't die mid-use. The token lives 7 days (see the
 * `getMatrixCredentials` Cloud Function), so one day of slack is cheap.
 */
const TOKEN_REFRESH_MARGIN_MS = 24 * 60 * 60 * 1000;

/** How often the menu badge re-checks mute expiry (spec 1.109 §9). */
const MUTE_CLOCK_MS = 60_000;

/** Minimum gap between two media-401-driven re-authentications (SCS-92). */
const MEDIA_AUTH_RECOVERY_COOLDOWN_MS = 5 * 60 * 1000;

type PrepareChatVideoUploadReq = { roomId: string; roomName: string; fileName: string; size: number; mimeType: string };
type PrepareChatVideoUploadRes = { docKey: string; uploadUrl: string; contentType: string; maxBytes: number };
type ConvertChatHeicReq = { fileName: string; data: string };
type ConvertChatHeicRes = { fileName: string; data: string };

/** Mirrors `MAX_CHAT_HEIC_BYTES` in the `convertChatHeic` function (callable 10 MB cap, base64). */
const MAX_CHAT_HEIC_BYTES = 7 * 1024 * 1024;

export interface MatrixPollData {
  question: string;
  answers: string[];   // min 2, max 20
  maxSelections?: number; // 1 = single choice (default), >1 = multiple choice
}

/** One `matrixUser` router op (3.41): the old callable name travels as `op`, payload and result stay as they were. */
function matrixUserOp(op: string) {
  const fn = httpsCallable<object, unknown>(getFunctions(activeFirebaseApp(), 'europe-west6'), 'matrixUser');
  return (data: object) => fn({ ...data, op });
}

/**
 * The `msgtype` an attachment must be sent as. Three-way, and the video branch is the
 * reason this is a named function: everything that is not an image used to be `m.file`,
 * which uploaded videos correctly but told every client — ours and Element alike — to
 * draw a document card instead of a player.
 */
function msgTypeForMimeType(mimetype: string): MsgType {
  if (mimetype.startsWith('image/')) return MsgType.Image;
  if (mimetype.startsWith('video/')) return MsgType.Video;
  return MsgType.File;
}

@Injectable({
  providedIn: 'root'
})
export class MatrixChatService {
  private appStore = inject(APP_STORE_MIN);
  private readonly chatStatus = inject(ChatStatusService);

  private client: MatrixClient | null = null;
  // ARCH-1: promise-cached so concurrent callers (early-init service + chat component)
  // share one in-flight initialization instead of each minting a Matrix token.
  private initPromise: Promise<void> | null = null;
  // C-9: single source of truth for "is the Matrix client up". The store derives its
  // isMatrixInitialized signal from this instead of maintaining its own copy.
  private readonly isInitialized$ = new BehaviorSubject<boolean>(false);
  private syncState$ = new BehaviorSubject<string>('STOPPED');
  private errors$ = new Subject<MatrixError>();
  private readonly tokenExpired$ = new Subject<void>();
  private readonly roomListToggle$ = new Subject<void>();
  /** Matrix user ids on the own `m.ignored_user_list` (the people this user blocked). */
  private readonly blocked$ = new BehaviorSubject<ReadonlySet<string>>(new Set());
  // Bumped on every RoomStateEvent.Events (membership, power levels). The `rooms`
  // observable's distinctUntilChanged deliberately ignores membership (members is
  // hard-coded []), so consumers that need to react to room-state changes (e.g.
  // mention-candidate lists) must depend on this counter instead of `rooms`.
  private readonly roomStateVersion$ = new BehaviorSubject<number>(0);
  // Bound once so add/removeEventListener see the same reference (see setupEventHandlers).
  private readonly kickSync = (): void => {
    if (document.visibilityState !== 'visible') return;
    this.client?.retryImmediately();
  };

  // ARCH-2 delegates (design review #4): this class is the facade. It owns the client,
  // its credentials, the SDK event wiring and everything that SENDS; each delegate owns
  // one slice of read state and is handed the live client on initialize/disconnect.
  private readonly media = inject(MatrixMediaService);
  /** Epoch ms of the last media-401-driven re-auth — see the constructor's cooldown. */
  private lastMediaAuthRecovery = 0;
  /** Cached homeserver `m.upload.size`; 0 = asked and got no usable answer. */
  private maxUploadSize: number | undefined = undefined;
  private readonly calls = inject(MatrixCallService);
  private readonly dm = inject(MatrixDirectRoomService);
  /** DMs already claimed (or attempted) this session — see `claimDirectRoomForApp`. */
  private readonly claimedDirectRooms = new Set<string>();
  private readonly roomList = inject(MatrixRoomListService);
  private readonly messages = inject(MatrixMessageService);
  private readonly prefs = inject(MatrixRoomPrefsService);
  private readonly pins = inject(MatrixPinsService);

  /**
   * What decides which joined rooms belong to the current tenant app — the same inputs
   * MatrixChatStore.rooms hands to filterRoomsOfTenant. An observable so the badge count
   * re-evaluates once groups/persons finish loading (unmarked group rooms resolve via them).
   */
  private readonly tenantRoomScope$ = toObservable(computed(() => ({
    groups: this.appStore.allGroupsAndChats(),
    personKeys: new Set(this.appStore.allPersons().map(p => p.okey.toLowerCase())),
    serverName: serverNameOf(this.appStore.env.services.matrixHomeserver),
  })));
  private readonly hiddenVersion$ = toObservable(this.prefs.hiddenVersion);

  constructor() {
    // Disconnect and clear rooms when the user logs out (fbUser becomes null).
    effect(() => {
      const fbUser = this.appStore.fbUser();
      if (!fbUser && this.client) {
        this.disconnect(true); // logout: wipe the cache so accounts can't mix
      }
    });

    // SCS-92: an authenticated media download that comes back 401 means the access token
    // is dead. Media is fetched outside the SDK, so this fires while the cached timeline
    // renders — before the sync loop reaches ERROR/STOPPED with M_UNKNOWN_TOKEN. Route it
    // into the same recovery: drop the credentials and let the chat component re-auth.
    this.media.authFailed.subscribe(() => {
      if (!this.client) return;
      // Cooldown: if the freshly minted token is rejected too (homeserver trouble rather
      // than expiry), don't spin re-auth → 401 → re-auth against the CF's rate limit.
      const now = Date.now();
      if (now - this.lastMediaAuthRecovery < MEDIA_AUTH_RECOVERY_COOLDOWN_MS) return;
      this.lastMediaAuthRecovery = now;
      console.warn('MatrixChatService: media download rejected (401) — clearing credentials');
      this.clearStoredCredentials();
      this.tokenExpired$.next();
    });
  }

  get isInitialized(): boolean {
    return this.client !== null;
  }

  /**
   * Reactive mirror of {@link isInitialized}: emits true once the client is up,
   * false after disconnect. C-9 — the store's `isMatrixInitialized` signal is derived
   * from this single source instead of being written from two code paths.
   */
  get initialized(): Observable<boolean> {
    return this.isInitialized$.asObservable().pipe(distinctUntilChanged());
  }

  get syncState(): Observable<string> {
    return this.syncState$.asObservable().pipe(distinctUntilChanged());
  }

  /** Emits true once the room list reflects the initial sync; false again after disconnect. */
  get roomsLoaded(): Observable<boolean> {
    return this.roomList.roomsLoaded;
  }

  get rooms(): Observable<MatrixRoom[]> {
    return this.roomList.rooms;
  }

  /**
   * Chat unread total for the main-menu badge — the same number as MatrixChatStore.badgeUnreadCount
   * (the app-icon badge) and the rooms the dashboard's chat card lists: only this tenant's rooms
   * (`this.rooms` spans every tenant of the person's one Matrix account), without hidden rooms,
   * and muted rooms (own mute or «Alle stummschalten» of `tenantId`) do not count (spec 1.109 §9).
   * Re-evaluated every minute so a mute that runs out counts again without a reload.
   * With `isChatOn` false (the member switched chat off) only support and Notfall rooms count.
   */
  unmutedUnreadCount$(tenantId: string, isChatOn = true): Observable<number> {
    return combineLatest([this.rooms, this.tenantRoomScope$, this.prefs.muteContent$, this.hiddenVersion$, timer(0, MUTE_CLOCK_MS)]).pipe(
      map(([rooms, scope, mute]) => {
        const ownRooms = filterRoomsOfTenant(rooms, scope.groups, scope.personKeys, tenantId, scope.serverName)
          .filter(r => !this.prefs.isHidden(r.roomId));
        return countUnmutedUnread(ownRooms, mute, tenantId, Date.now(), isChatOn);
      }),
      distinctUntilChanged(),
    );
  }

  /**
   * Whether the user hid this room (spec 1.109 §10.1). Reads the prefs' hidden version, so a
   * caller inside a `computed` re-evaluates when a room is hidden or shown again.
   */
  public isRoomHidden(roomId: string): boolean {
    return this.prefs.isHidden(roomId);
  }

  /** Synchronous snapshot of the current rooms list (BehaviorSubject value). */
  get roomsCurrentValue(): MatrixRoom[] {
    return this.roomList.roomsCurrentValue;
  }

  /**
   * Increments on every room-state event (membership, power levels). Exists so
   * consumers can recompute room-state-derived values (e.g. mention candidates,
   * @room notification permission) that the `rooms` observable deliberately
   * filters out via its distinctUntilChanged comparator (members is hard-coded
   * `[]` there, so joins/leaves in a named room never change a compared field).
   */
  get roomStateVersion(): Observable<number> {
    return this.roomStateVersion$.asObservable();
  }

  // ---- Credential storage helpers ----

  getStoredCredentials(): MatrixConfig | null {
    const accessToken = localStorage.getItem('matrix_access_token');
    const userId = localStorage.getItem('matrix_user_id');
    if (!accessToken || !userId) return null;
    let homeserverUrl = localStorage.getItem('matrix_homeserver') || '';
    if (homeserverUrl && !homeserverUrl.startsWith('https://')) homeserverUrl = 'https://' + homeserverUrl;
    const expiresAt = Number(localStorage.getItem('matrix_token_expires_at'));
    return {
      accessToken,
      userId,
      deviceId: localStorage.getItem('matrix_device_id') || '',
      homeserverUrl,
      ...(Number.isFinite(expiresAt) && expiresAt > 0 ? { expiresAt } : {}),
    };
  }

  storeCredentials(credentials: MatrixConfig): void {
    if (credentials.accessToken) localStorage.setItem('matrix_access_token', credentials.accessToken);
    if (credentials.userId) localStorage.setItem('matrix_user_id', credentials.userId);
    if (credentials.deviceId) localStorage.setItem('matrix_device_id', credentials.deviceId);
    if (credentials.homeserverUrl) localStorage.setItem('matrix_homeserver', credentials.homeserverUrl);
    if (credentials.expiresAt) localStorage.setItem('matrix_token_expires_at', String(credentials.expiresAt));
    else localStorage.removeItem('matrix_token_expires_at');
  }

  /**
   * SCS-92: a stored token is only reusable while it is comfortably inside its lifetime.
   * The Cloud Function mints tokens with a hard `valid_until_ms`; once that passes,
   * Synapse answers 401 on every request and the app has no way to notice until
   * something fails. Credentials without an `expiresAt` predate that field and are
   * treated as expired, so the fleet heals on the next chat open.
   */
  private isTokenUsable(credentials: MatrixConfig): boolean {
    return !!credentials.expiresAt && credentials.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now();
  }

  clearStoredCredentials(): void {
    // Keep in sync with the matrix key list cleared on logout in AuthService (M-2).
    // matrix_login_token is obsolete (OIDC bridge removed, C-3) but cleared
    // defensively to purge stale values from older browser sessions.
    [
      'matrix_access_token', 'matrix_user_id', 'matrix_device_id', 'matrix_homeserver',
      'matrix_token_expires_at', 'matrix_avatar_firebase_url', 'matrix_avatar_mxc_url',
      'matrix_login_token',
    ].forEach(key => localStorage.removeItem(key));
  }

  /**
   * Resolve Matrix credentials for the current user: reuse a valid cached token, else
   * fetch a fresh one from the `getMatrixCredentials` Cloud Function. Cached credentials
   * are discarded when they reference a different Matrix user id (e.g. stale UID-based
   * ids from before the personKey scheme).
   *
   * ARCH-1 / SEC-4: this is the SINGLE credential-fetch path. It replaces the former
   * near-duplicate implementations in `MatrixInitializationService.getMatrixCredentials`
   * and `MatrixChatStore.getMatrixToken` — having two meant two CF calls could race and
   * each minted a server-side token that then accumulated.
   */
  private async fetchCredentials(): Promise<MatrixConfig | null> {
    const user = this.appStore.currentUser();
    if (!user) {
      console.warn('MatrixChatService.fetchCredentials: no user logged in');
      return null;
    }
    // server_name used in user IDs (e.g. @user:bkchat.etke.host); the homeserver URL
    // often carries a 'matrix.' subdomain that is NOT part of the server_name.
    const serverName = this.appStore.env.services.matrixHomeserver
      .replace(/^https?:\/\//, '')
      .replace(/^matrix\./, '');
    try {
      const stored = this.getStoredCredentials();
      if (stored) {
        const expectedUserId = `@${user.personKey.toLowerCase()}:${serverName}`;
        const action = storedCredentialsAction(stored.userId, expectedUserId, this.isTokenUsable(stored));
        if (action === 'reuse') {
          return {
            ...stored,
            homeserverUrl: stored.homeserverUrl || 'https://' + serverName,
            deviceId: stored.deviceId || `device_${user.personKey.toLowerCase()}`,
          };
        }
        // Stale (old UID-based id) or expiring (SCS-92) — discard and mint a fresh token.
        this.clearStoredCredentials();
        // A different person's credentials: drop their cached sync too. Second check next to
        // claimSyncStore(), which adopts a store without owner (installs from before the marker).
        if (action === 'reset') {
          await this.deleteSyncStore();
          try { window.localStorage.removeItem(MATRIX_STORE_OWNER_KEY); } catch { /* best effort */ }
        }
      }

      const fn = httpsCallable(getFunctions(activeFirebaseApp(), 'europe-west6'), 'getMatrixCredentials');
      const result = await fn();
      const credentials = result.data as MatrixConfig;
      if (!credentials?.accessToken) throw new Error('Cloud Function returned invalid credentials');
      this.storeCredentials(credentials);
      return credentials;
    } catch (error) {
      console.error('MatrixChatService.fetchCredentials: failed', error);
      this.clearStoredCredentials();
      throw error;
    }
  }

  /**
   * Idempotent, promise-cached initialization. Fetches credentials (cached or via CF)
   * and starts the Matrix client exactly once per session — concurrent callers share the
   * same in-flight promise, so the early-init service and the chat component can both call
   * it without racing to mint two tokens (ARCH-1). Resolves immediately if already
   * initialized; a failed attempt clears the cache so a later call can retry.
   */
  async ensureInitialized(): Promise<void> {
    // 1.107: an admin can block chat app-wide. Waits (bounded, fail-open) for the status and
    // throws ChatBlockedError before anything reaches fetchCredentials.
    await this.chatStatus.assertNotBlocked(this.appStore.currentUser()?.personKey);
    if (this.client) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      const credentials = await this.fetchCredentials();
      if (!credentials) throw new Error('No Matrix credentials available');
      await this.initialize(credentials);
    })();
    try {
      await this.initPromise;
    } catch (error) {
      this.initPromise = null; // allow a later retry
      throw error;
    }
  }

  get typing(): Observable<TypingNotification> {
    return this.roomList.typing;
  }

  get errors(): Observable<MatrixError> {
    return this.errors$.asObservable();
  }

  get tokenExpired(): Observable<void> {
    return this.tokenExpired$.asObservable();
  }

  /** Emits the id of a room that was evicted because the server no longer knows it. */
  get roomGone(): Observable<string> {
    return this.messages.roomGone;
  }

  get roomListToggle(): Observable<void> {
    return this.roomListToggle$.asObservable();
  }

  toggleRoomList(): void {
    this.roomListToggle$.next();
  }

  // Call state lives in MatrixCallService (ARCH-2 delegate); forwarded for API stability.
  get activeCall(): Observable<MatrixCall | null> {
    return this.calls.activeCall;
  }

  get callState(): Observable<string | null> {
    return this.calls.callState;
  }

  get callFeeds(): Observable<{ stream: MediaStream; isLocal: boolean }[]> {
    return this.calls.callFeeds;
  }

  /** True while a call is ringing, connecting or connected. */
  public hasActiveCall(): boolean {
    return this.calls.hasActiveCall();
  }

  /**
   * Initialize the Matrix client with the given configuration
   */
  async initialize(config: MatrixConfig): Promise<void> {
    if (this.client) {
      console.warn('MatrixChatService: Client already initialized');
      return;
    }

    // Apply the configured matrix-js-sdk log level (default: WARN) before the client starts logging,
    // so the console isn't flooded with the SDK's per-request debug lines. Admins can change the
    // level at runtime via the AOC chat console; the choice is persisted in localStorage.
    initMatrixLogLevel();

    // Safari < 17.4 has no Promise.withResolvers, which matrix-js-sdk uses internally
    // (send scheduler, http-api, sync). Install it before the client exists.
    ensurePromiseWithResolvers();

    try {
      const url = config.homeserverUrl.startsWith('https://') ? config.homeserverUrl : 'https://' + config.homeserverUrl;
      debugData('MatrixChatService: Initializing client with config:', {
        homeserverUrl: url,
        userId: config.userId,
        deviceId: config.deviceId,
        hasAccessToken: !!config.accessToken
      }, this.appStore.currentUser());

      // Persist rooms, members and the sync `since` token in IndexedDB so an iOS
      // reload-on-resume paints the chat list near-instantly and `/sync` resumes
      // incrementally instead of running a full initial sync. matrix-js-sdk handles
      // a missing/unavailable store gracefully — we fall back to the default
      // in-memory store. See docs/16_spec-pwa-caching.md §8.2.
      const clientOptions = {
        baseUrl: url,
        accessToken: config.accessToken,
        userId: config.userId,
        deviceId: config.deviceId,
        timelineSupport: true,
        useAuthorizationHeader: true,
      };

      // The cached sync belongs to one Matrix user; another user's cache is dropped before it is opened.
      if (config.userId) await this.claimSyncStore(config.userId);
      else await this.deleteSyncStore(); // no known owner: never reuse a cache
      const store = this.createPersistentStore();
      this.client = createClient({ ...clientOptions, ...(store ? { store } : {}) });

      this.setupEventHandlers();

      debugMessage('MatrixChatService: Starting client sync with initialSyncLimit=10', this.appStore.currentUser());

      // Start the client — sync happens in background via syncState$ events.
      // We don't wait for PREPARED here; doing so blocks the UI for up to 30 s on
      // slow networks (notably iOS). The store sets isMatrixInitialized=true right
      // after this returns, the spinner disappears, and rooms/messages update
      // reactively once PREPARED is reached.
      //
      // matrix-js-sdk does NOT call store.startup() from startClient() — the caller
      // must run it after createClient() (so the store's createUser hook is wired) and
      // before startClient(). store.startup() opens IndexedDB via the backend and loads
      // the cached rooms/sync token; without it the backend stays unconnected (its
      // internal `db` is undefined), the first /sync read throws "reading 'transaction'",
      // and the SDK silently degrades to an in-memory store — defeating the cache.
      // startup() itself can reject (private mode, eviction); the catch below then
      // recreates the client with the default in-memory store and pays a full sync.
      try {
        if (store) await store.startup();
        await this.client.startClient({ initialSyncLimit: 10 });
      } catch (startError) {
        if (!store) throw startError;
        console.warn('MatrixChatService: IndexedDB store startup failed, falling back to in-memory store:', startError);
        this.client.stopClient();
        this.client = createClient(clientOptions);
        this.setupEventHandlers();
        await this.client.startClient({ initialSyncLimit: 10 });
      }
      debugMessage('MatrixChatService: Client started, sync in progress', this.appStore.currentUser());

      // Incoming calls are emitted directly on the MatrixClient (not on callEventHandler).
      // See: matrixClient.on("Call.incoming", function(call){ call.answer(); });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (this.client as any).on('Call.incoming', (call: MatrixCall) => {
        this.calls.handleIncomingCall(call);
      });

      // Wire the ARCH-2 delegates to the live client
      this.media.setClient(this.client);
      this.calls.setClient(this.client);

      this.isInitialized$.next(true); // C-9: single source the store observes
    } catch (error) {
      console.error('MatrixChatService: Failed to initialize client', error);
      this.client = null; // reset so a retry attempt can create a fresh client
      this.isInitialized$.next(false);
      throw error;
    }
  }

  /**
   * Create an IndexedDB-backed Matrix store so rooms, members and the sync `since`
   * token survive page reloads (notably iOS reload-on-resume). Returns undefined if
   * IndexedDB is unavailable (SSR). The store is NOT started here — `startup()` must
   * be called after the store is assigned to a client (it needs the client's createUser
   * hook). initialize() calls `store.startup()` itself right before `startClient()`;
   * matrix-js-sdk does NOT do this for us.
   */
  /**
   * Makes `userId` the owner of the cached sync: keeps its own cache, drops another user's (the portal
   * serves every tenant from one origin, spec 1.179). Never throws; without storage the store opens as before.
   */
  private async claimSyncStore(userId: string): Promise<void> {
    let owner: string | null = null;
    try {
      owner = window.localStorage.getItem(MATRIX_STORE_OWNER_KEY);
    } catch {
      return; // no localStorage: matrix-js-sdk falls back to a memory store anyway
    }
    const decision = syncStoreDecision(owner, userId);
    if (decision === 'reset') await this.deleteSyncStore();
    if (decision !== 'keep') {
      try { window.localStorage.setItem(MATRIX_STORE_OWNER_KEY, userId); } catch { /* best effort */ }
    }
  }

  /** Deletes the cached sync (IndexedDB `okr-matrix`). Never throws. */
  private async deleteSyncStore(): Promise<void> {
    if (typeof window === 'undefined' || !window.indexedDB) return;
    await new Promise<void>((resolve) => {
      try {
        const req = window.indexedDB.deleteDatabase(MATRIX_STORE_DB_NAME);
        req.onsuccess = req.onerror = req.onblocked = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  /** True only while disconnect(true) wipes the cache on logout. */
  private wipingSyncStore = false;

  private createPersistentStore(): Store | undefined {
    if (typeof window === 'undefined' || !window.indexedDB) return undefined;
    try {
      const store = new IndexedDBStore({
        indexedDB: window.indexedDB,
        localStorage: window.localStorage,
        dbName: MATRIX_STORE_DB_NAME,
      });
      // A lost cache handle must not make this tab delete `okr-matrix` under the other tabs, nor
      // fail every 5 minutes: run on memory until the next reload (see guardSyncStore).
      guardSyncStore(store, MemoryStore.prototype, () => this.wipingSyncStore, (cause, error) =>
        console.warn(`MatrixChatService: chat cache lost (${cause}), continuing without it until the next reload`, error));
      return store;
    } catch (e) {
      console.warn('MatrixChatService: IndexedDB store creation failed, using in-memory store:', e);
      return undefined;
    }
  }

  /**
   * The room that connects the current user with a group, created on first use.
   *
   * The Cloud Function decides WHICH room that is: the shared group room for a member, an
   * own room with the whole group for a non-member of a `chatMode: 'ask'` group (Notfall,
   * Support). It also force-joins the caller through the Synapse admin API, because a
   * client-side join on a private room is refused with 403 — so resolving a room any other
   * way (by name, or from a group's persisted `matrixRoomId`) yields a room the caller
   * cannot post into.
   */
  public async requestGroupRoomAccess(groupId: string): Promise<{ roomId: string; joined: boolean }> {
    const fn = matrixUserOp('requestGroupRoomAccess');
    const result = await fn({ groupId });
    return result.data as { roomId: string; joined: boolean };
  }

  /**
   * Find-or-create the caller's personal notes room for a tenant (callable `resolveNotesRoom`).
   * The function joins the user through the Synapse admin API, so the room is registered as a
   * pending stub until the next sync delivers it. Returns the room id.
   *
   * @param roomName localized name for the stub shown until the real room arrives via sync
   */
  public async resolveNotesRoom(tenantId: string, roomName = ''): Promise<string> {
    const fn = matrixUserOp('resolveNotesRoom');
    const result = await fn({ tenantId });
    const { roomId } = result.data as { roomId: string };
    if (!roomId) throw new Error('resolveNotesRoom: no roomId returned');
    this.registerPendingRoom(roomId, roomName);
    return roomId;
  }

  /**
   * Disconnect and cleanup the Matrix client.
   *
   * @param clearCache - only true on logout. clearStores() runs indexedDB.deleteDatabase('okr-matrix'),
   *   which fires `onversionchange` in every OTHER tab holding that DB: their backend closes and nulls
   *   its `db`, so the next `/sync` write throws "Cannot read properties of undefined (reading 'transaction')"
   *   and matrix-js-sdk degrades that tab to a MemoryStore. On a same-user reconnect (token refresh) the
   *   cache is still valid, so keep it.
   */
  async disconnect(clearCache = false): Promise<void> {
    this.roomList.stopUpdateTrigger();
    document.removeEventListener('visibilitychange', this.kickSync);
    window.removeEventListener('online', this.kickSync);
    this.media.setClient(null);  // revokes + clears the blob-URL cache
    // End a running call first (1.107 block, logout): stopClient() only stops the sync and
    // leaves the WebRTC peer connection, camera and microphone live. hangup() stops the local
    // media and tells the other side; setClient(null) then resets the call state.
    try {
      this.calls.hangupCall();
    } catch (err) {
      console.warn('MatrixChatService.disconnect: hangup of the active call failed:', err);
    }
    this.calls.setClient(null);  // resets call state
    this.roomList.clearTyping();
    this.blocked$.next(new Set()); // the next account must not inherit this one's block list
    this.messages.clearTransient();
    if (this.client) {
      this.client.stopClient();
      if (clearCache) {
        this.wipingSyncStore = true; // the guard lets only this deliberate wipe delete the database
        try { await this.client.clearStores(); } finally { this.wipingSyncStore = false; }
      }
      this.client = null;
      this.initPromise = null; // ARCH-1: allow a fresh ensureInitialized() after reconnect
      this.isInitialized$.next(false);
      this.dm.setClient(null);
      this.messages.setClient(null);
      this.prefs.setClient(null);
      this.pins.setClient(null);
      this.roomList.reset();       // detaches the client and emits an empty list
      this.syncState$.next('STOPPED');
      debugMessage('MatrixChatService: Client disconnected', this.appStore.currentUser());
    }
  }

  /**
   * Set up event handlers for the Matrix client
   */
  private setupEventHandlers(): void {
    if (!this.client) return;

    // Hand the live client to the read-side delegates before any event can fire.
    // Re-runs on the in-memory-store fallback path in initialize(), which is why this is
    // idempotent rather than a one-off in the constructor.
    this.dm.setClient(this.client);
    this.roomList.setClient(this.client);
    this.messages.setClient(this.client);
    this.prefs.setClient(this.client);
    this.pins.setClient(this.client);

    // Nudge the sync loop when the tab becomes visible again or the network returns.
    // A desktop tab that survived sleep/hibernate or a network drop keeps a dead long-poll
    // `/sync` socket: background tabs have their timers frozen, so the SDK's own retry may
    // never fire and the state stays 'SYNCING' — silently stale, no error, no overlay
    // (matrix-chat.ts only shows one for non-PREPARED/SYNCING states). The phone doesn't
    // hit this because iOS kills and reloads the PWA, which re-initializes from scratch.
    // retryImmediately() is a no-op when the loop is healthy.
    // Re-registered on the fallback path in initialize(), hence the remove-first.
    document.removeEventListener('visibilitychange', this.kickSync);
    window.removeEventListener('online', this.kickSync);
    document.addEventListener('visibilitychange', this.kickSync);
    window.addEventListener('online', this.kickSync);

    // Debounce room list rebuilds so rapid-fire Timeline/RoomState events collapse into one update
    this.roomList.startUpdateTrigger();

    // Sync state changes
    this.client.on(ClientEvent.Sync, (state, _prevState, data) => {
/*       debugData('MatrixChatService: Sync state changed:', {
        state,
        prevState,
        syncedRooms: this.client?.getRooms()?.length || 0,
        data
      }, this.appStore.currentUser()); */
      
      this.syncState$.next(state);
      
      if (state === 'PREPARED') {
        this.publishBlocked();
        debugMessage('MatrixChatService: Initial sync complete, updating rooms list', this.appStore.currentUser());
        // Drop purged rooms the sync accumulator just replayed, before anything reads the
        // room list (SCS-AS).
        this.messages.evictPersistedGoneRooms();
        this.dm.repairDmRoomsAccountData().then(async () => {
          await this.roomList.updateRoomsList();
          this.roomList.markRoomsLoaded();
          this.messages.refreshAllReceipts();
        });
      } else if (state === 'ERROR') {
        const matrixError = data?.error as MatrixError | undefined;
        if (matrixError?.errcode === 'M_UNKNOWN_TOKEN') {
          console.warn('MatrixChatService: Access token expired (ERROR state) — clearing credentials');
          this.clearStoredCredentials();
          this.tokenExpired$.next();
        } else {
          // The SDK reaches ERROR after three failed /sync requests in a row or a failed
          // keep-alive (/versions). Log the parts that tell those cases apart — errcode,
          // HTTP status, message — so a "Verbindungsfehler" report can be attributed.
          const err = data?.error as (MatrixError & { httpStatus?: number; name?: string }) | undefined;
          console.error('MatrixChatService: Sync error', {
            errcode: err?.errcode, httpStatus: err?.httpStatus, name: err?.name, message: err?.message,
            online: typeof navigator !== 'undefined' ? navigator.onLine : undefined,
            hidden: typeof document !== 'undefined' ? document.hidden : undefined,
          });
          if (matrixError) this.errors$.next(matrixError);
        }
      } else if (state === 'STOPPED') {
        const errcode = (data?.error as MatrixError | undefined)?.errcode;
        if (errcode === 'M_UNKNOWN_TOKEN') {
          console.warn('MatrixChatService: Access token expired — clearing credentials and requesting re-auth');
          this.clearStoredCredentials();
          this.tokenExpired$.next();
        }
      }
    });

    // A room the client did not know yet (joined by a Cloud Function, e.g. the notes room)
    // arrives via sync, or we just joined it: load a message list that was requested too early.
    this.client.on(ClientEvent.Room, (room: Room) => {
      this.messages.handleRoomArrived(room);
      if (this.bookmarkIndex?.roomId === room.roomId && !this.bookmarkIndex.scanned) void this.scanNotesRoom(room.roomId);
    });
    this.client.on(RoomEvent.MyMembership, (room: Room, membership: string) => {
      if (membership === 'join') this.messages.handleRoomArrived(room);
    });

    this.client.on(ClientEvent.AccountData, (event: MatrixEvent) => {
      if (event.getType() === EventType.IgnoredUserList) this.publishBlocked();
    });

    // Room events — live timeline only (toStartOfTimeline=true means historical/pagination events)
    this.client.on(RoomEvent.Timeline, (event: MatrixEvent, room: Room | undefined, toStartOfTimeline: boolean | undefined, _removed: boolean, data: IRoomTimelineData) => {
      if (toStartOfTimeline) return;
      if (!room) return;
      // Forward pagination of a jumped window (spec 1.104 §4.4) adds OLD events with
      // toStartOfTimeline=false to a non-live timeline of the room's main timeline set — they
      // are history, not new messages. `liveEvent` cannot be used instead: it is false for
      // events replayed from the sync cache too, which must still be handled.
      if (data?.timeline && data.timeline.getTimelineSet() === room.getUnfilteredTimelineSet()
          && data.timeline !== room.getLiveTimeline()) return;
      this.messages.handleTimelineEvent(event, room);
      if (this.bookmarkIndex?.roomId === room.roomId) this.indexNotesEvents([event]);
    });

    // Timeline reset — rebuild the open room's message list from the FRESH live timeline.
    // When an incremental /sync comes back with `timeline.limited: true` (a gap, e.g. after
    // the device dropped connectivity and reconnected — very common on iOS, where the app is
    // backgrounded/killed and resumes with an incremental sync from the persisted `since`
    // token), matrix-js-sdk calls room.resetLiveTimeline() and emits RoomEvent.TimelineReset
    // (sync.js). That discards the room's live timeline. Our message list is built once from
    // the timeline and then only APPENDED to, so without re-reading the new timeline here the
    // events delivered across the gap are never merged in — leaving a permanent hole spanning
    // the offline period (bug: messages visible on desktop but not on the phone).
    this.client.on(RoomEvent.TimelineReset, (room: Room | undefined) => {
      if (!room) return;
      this.messages.handleTimelineReset(room);
    });

    // When a sent message is confirmed by the server, replace the local-echo entry
    // (temp ID like ~!room:id.$local) with the confirmed event (real server ID).
    this.client.on(RoomEvent.LocalEchoUpdated, (event: MatrixEvent, room: Room, oldEventId?: string) => {
      this.messages.handleLocalEcho(event, room, oldEventId);
    });

    // Typing notifications
    this.client.on('RoomMember.typing' as any, (_event: MatrixEvent, member: RoomMember) => {
      const room = this.client?.getRoom(member.roomId);
      if (room) {
        const typingMembers = room.getMembers().filter((m: any) => m.typing);
        this.roomList.noteTyping(room.roomId, typingMembers.map((u: any) => u.userId));
      }
    });

    // Room state updates (name, topic, avatar changes)
    this.client.on(RoomStateEvent.Events, (_event: MatrixEvent) => {
      this.roomList.triggerUpdate();
      this.roomStateVersion$.next(this.roomStateVersion$.value + 1);
    });

    // Room tags — `m.favourite` decides whether a room is pinned to the top of the room list.
    // Tags live in account data, so this also fires when the user pins the room on another device.
    this.client.on(RoomEvent.Tags, () => {
      this.roomList.triggerUpdate();
    });

    // Room account data — «Ab hier ungelesen» (spec 1.104 §6) lives in `org.okr.unread_from`,
    // so the room list rebuilds when the flag is set or cleared, here or on another device.
    this.client.on(RoomEvent.AccountData, () => {
      this.roomList.triggerUpdate();
    });

    // Read receipts — update room list so unread counts reflect the new read position
    this.client.on(RoomEvent.Receipt, (_event: MatrixEvent, room: Room) => {
      this.roomList.triggerUpdate();
      if (room) this.messages.refreshReceipts(room);
    });

    // Redactions — either mark a message as deleted, or refresh reactions if a reaction was removed
    this.client.on(RoomEvent.Redaction, (event: MatrixEvent, room: Room) => {
      this.messages.handleRedaction(event, room);
      const entryId = event.getAssociatedId();
      if (entryId && this.bookmarkIndex?.roomId === room?.roomId && this.bookmarkIndex.index.delete(entryId)) {
        this.bookmarkIndex.subject.next(bookmarkedMessageIds(this.bookmarkIndex.index));
      }
    });
  }

  // ─── Bookmark index (spec 1.104): which messages are already saved in «Notizen an mich» ──

  /** One notes room per tenant app and session; replaced when another notes room is asked for. */
  private bookmarkIndex?: { roomId: string; index: Map<string, string>; subject: BehaviorSubject<Set<string>>; scanned: boolean };
  private static readonly BOOKMARK_SCAN_ROUNDS = 30;

  /**
   * Ids of the messages saved in the notes room `notesRoomId`. The room is read back to its start
   * once (notes rooms are small), then new entries and deletions are followed live — a deletion
   * on another device included. Drives hiding «Merken» on an already saved message.
   */
  public bookmarkedMessageIds(notesRoomId: string): Observable<Set<string>> {
    if (this.bookmarkIndex?.roomId !== notesRoomId) {
      this.bookmarkIndex = { roomId: notesRoomId, index: new Map(), subject: new BehaviorSubject<Set<string>>(new Set()), scanned: false };
      void this.scanNotesRoom(notesRoomId);
    }
    return this.bookmarkIndex.subject.asObservable();
  }

  /** Read the whole notes room once; a room the client does not know yet is scanned on arrival (ClientEvent.Room). */
  private async scanNotesRoom(roomId: string): Promise<void> {
    const room = this.client?.getRoom(roomId);
    if (!this.client || !room || this.bookmarkIndex?.roomId !== roomId || this.bookmarkIndex.scanned) return;
    this.bookmarkIndex.scanned = true;
    const timeline = room.getLiveTimeline();
    try {
      for (let round = 0; round < MatrixChatService.BOOKMARK_SCAN_ROUNDS; round++) {
        if (!timeline.getPaginationToken(EventTimeline.BACKWARDS)) break;
        if (!(await this.client.paginateEventTimeline(timeline, { backwards: true, limit: 100 }))) break;
      }
    } catch (error) {
      // Partial index: entries not reached keep «Merken» visible — the old behaviour, never a lost bookmark.
      console.warn('MatrixChatService.scanNotesRoom: could not read the whole notes room', error);
    }
    this.indexNotesEvents(timeline.getEvents());
  }

  private indexNotesEvents(events: MatrixEvent[]): void {
    const state = this.bookmarkIndex;
    if (!state) return;
    const entries = events
      .filter(e => e.getType() === EventType.RoomMessage && !!e.getId())
      .map(e => ({ eventId: e.getId()!, sender: e.getSender(), content: e.getContent(), redacted: e.isRedacted() }));
    const found = indexBookmarkEntries(entries, this.client?.getUserId() ?? undefined);
    if (found.size === 0) return;
    for (const [entryId, messageId] of found) state.index.set(entryId, messageId);
    state.subject.next(bookmarkedMessageIds(state.index));
  }

  // ─── blocked users (App Store 1.2) ──────────────────────────────────────────

  public get blockedUserIds(): Observable<ReadonlySet<string>> {
    return this.blocked$.asObservable();
  }

  /** Block or unblock a user. The homeserver then withholds their new messages, invites and pushes. */
  public async setUserBlocked(userId: string, blocked: boolean): Promise<void> {
    if (!this.client) throw new Error('Matrix client not initialized');
    const ids = new Set(this.client.getIgnoredUsers());
    if (blocked) ids.add(userId);
    else ids.delete(userId);
    await this.client.setIgnoredUsers([...ids]);
    this.blocked$.next(ids);
  }

  /** Asked from the server, so it also holds for a room that has not arrived via sync yet. */
  public async isJoinedMember(roomId: string, userId: string): Promise<boolean> {
    if (!this.client) throw new Error('Matrix client not initialized');
    return userId in (await this.client.getJoinedRoomMembers(roomId)).joined;
  }

  /** Name of any known user (also one who is no member of the open room). */
  public getUserName(userId: string): string {
    return resolveMatrixDisplayName(this.client?.getUser(userId)?.displayName, userId);
  }

  private publishBlocked(): void {
    this.blocked$.next(new Set(this.client?.getIgnoredUsers() ?? []));
  }

  public getCurrentUserId(): string | undefined {
    if (!this.client) return undefined;
    if (!this.client.getUserId()) return undefined;
    return this.client.getUserId() ?? undefined;
  }

  /**
   * Returns the current Matrix user, or undefined if not available.
   * A Matrix user has displayName: string and avatarUrl: string.
   * @returns the current matrix user
   */
  public getCurrentUser(): User | undefined {
    const uid = this.getCurrentUserId();
    if (!uid || !this.client) return undefined;
    return this.client.getUser(uid) ?? undefined;
  }

  /**
   * Returns the display name of a given matrix user, or the local part of their user ID as fallback.
   * you can use it with getCurrentUser() or a specific user from a message sender.
   * @param user the matrix user to get the display name for (can be obtained from getCurrentUser() or from a message sender)
   * @returns the display name of the user, or a fallback string if not available
   */
  public getCurrentDisplayName(user?: User): string | undefined {
    if (!user || !user.displayName) return undefined;
    return user.displayName || user.userId?.split(':')[0].substring(1) || 'You';
  }

  /**
   * Returns the display name of a room member (the person's full name as provisioned
   * on the Matrix profile), falling back to the localpart of the Matrix user ID.
   */
  public getMemberDisplayName(roomId: string, userId: string): string {
    const member = this.client?.getRoom(roomId)?.getMember(userId);
    return resolveMatrixDisplayName(member?.rawDisplayName, userId);
  }

  /**
   * Sender and snippet of one event (a pinned message, spec 1.109 §6): from the loaded timeline
   * when it is there, otherwise fetched alone. Undefined when it cannot be read (deleted,
   * encrypted without keys, network) — the caller shows a generic text then.
   */
  public async getEventPreview(roomId: string, eventId: string): Promise<PinPreview | undefined> {
    const client = this.client;
    if (!client) return undefined;
    try {
      const local = client.getRoom(roomId)?.findEventById(eventId);
      if (local) {
        if (local.isRedacted() || this.blocked$.value.has(local.getSender() ?? '')) return undefined;
        return pinPreviewOf(local.getType(), local.getContent(), this.getMemberDisplayName(roomId, local.getSender() ?? ''));
      }
      const raw = await client.fetchRoomEvent(roomId, eventId);
      if (raw.unsigned?.redacted_because || this.blocked$.value.has(raw.sender ?? '')) return undefined;
      return pinPreviewOf(raw.type ?? '', raw.content as Record<string, unknown> | undefined, this.getMemberDisplayName(roomId, raw.sender ?? ''));
    } catch (error) {
      console.warn('MatrixChatService.getEventPreview: event not available:', error);
      return undefined;
    }
  }

  /**
   * Returns the avatar url of a given matrix user.
   * you can use it with getCurrentUser() or a specific user from a message sender.
   * @param user the user object to get the avatar for
   * @param size the desired size of the avatar (default: 96) - Matrix can generate different sizes from the original
   * @returns the avatar url of the user, or undefined if not available
   */
  public getAvatarUrl(user?: User, size = 96): string | undefined {
    return mxcAvatarHttpUrl(this.client, user, size);
  }

  /**
   * Tenant marker for a room created from this app: the room belongs to the tenant it was
   * created in. Without it the room would show up in every tenant's chat list, because one
   * Matrix account serves the person everywhere.
   */
  private tenantMarkerState(): ICreateRoomOpts['initial_state'] {
    const tenantId = this.appStore.tenantId();
    if (!tenantId) return undefined;
    return [{ type: OKR_TENANT_EVENT, state_key: '', content: { tenants: [tenantId] } }];
  }

  /**
   * Pin or unpin a room for the current user by setting/removing its `m.favourite` tag. The
   * room list is not patched here: the homeserver echoes the change back as RoomEvent.Tags,
   * which rebuilds the list — the same path a pin made on another device takes.
   */
  public setRoomFavourite(roomId: string, favourite: boolean): Promise<void> {
    return this.roomList.setRoomFavourite(roomId, favourite);
  }

  /**
   * «Ab hier ungelesen» (spec 1.104 §6): flag a room unread from one message. Read receipts
   * only move forward, so this is room account data — the okr flag with the event, and the
   * Matrix spec v1.12 `m.marked_unread` so other clients (Element) show the room as unread too.
   * The room list rebuilds via RoomEvent.AccountData once the homeserver echoes the change.
   * `EventType.MarkedUnread` is the SDK's typed name for MARKED_UNREAD_EVENT (`m.marked_unread`).
   */
  public async markUnreadFrom(roomId: string, eventId: string): Promise<void> {
    if (!this.client) throw new Error('Matrix client not initialized');
    await Promise.all([
      this.setOkrUnreadFrom(roomId, { eventId, ts: Date.now() }),
      this.client.setRoomAccountData(roomId, EventType.MarkedUnread, { unread: true }),
    ]);
  }

  /**
   * The event a room is flagged unread from, read straight from the SDK — current even before
   * the debounced room list caught up with a flag set a moment ago.
   */
  public getUnreadFromEventId(roomId: string): string | undefined {
    const room = this.client?.getRoom(roomId);
    return flaggedUnreadFrom(room?.getAccountData(UNREAD_FROM_EVENT)?.getContent(), room?.getAccountData(MARKED_UNREAD_EVENT)?.getContent());
  }

  /** Clear the «Ab hier ungelesen» flag of a room (both account data entries). */
  public async clearUnreadFrom(roomId: string): Promise<void> {
    if (!this.client) return;
    await Promise.all([
      this.setOkrUnreadFrom(roomId, {}),
      this.client.setRoomAccountData(roomId, EventType.MarkedUnread, { unread: false }),
    ]);
  }

  // `org.okr.unread_from` is our own type, unknown to the SDK's typed RoomAccountDataEvents map.
  private setOkrUnreadFrom(roomId: string, content: { eventId: string; ts: number } | Record<string, never>): Promise<unknown> {
    const setRoomAccountData = this.client!.setRoomAccountData.bind(this.client!) as
      (roomId: string, type: string, content: Record<string, unknown>) => Promise<unknown>;
    return setRoomAccountData(roomId, UNREAD_FROM_EVENT, content);
  }

  // ─── Timeline reads — delegated to MatrixMessageService (ARCH-2, design review #4) ──

  /** Messages of a room; loads (and back-fills) the room's timeline on first subscription. */
  public getMessagesForRoom(roomId: string): Observable<MatrixMessage[] | null> {
    return this.messages.getMessagesForRoom(roomId);
  }

  /** Reactors of one emoji with name/avatar, newest first (reaction details sheet). */
  public getReactionRows(roomId: string, eventId: string, emoji: string) {
    return this.messages.getReactionRows(roomId, eventId, emoji);
  }

  /** Read receipts of a room, keyed by the event they point at. */
  public getReadReceiptsForRoom(roomId: string): Observable<Map<string, MatrixReadReceipt[]>> {
    return this.messages.getReadReceiptsForRoom(roomId);
  }

  /** The room that shows a jumped timeline (spec 1.104 §4.4), undefined while every room is live. */
  public get jumpState(): Observable<MatrixJumpState | undefined> {
    return this.messages.jumpState;
  }

  /**
   * Show a room at one message, however old (spec 1.104 §4.4). Waits for the first sync so a
   * cold deep link finds its room. 'gone' when the message was deleted or cannot be read; a
   * thread result for a thread reply (see MatrixJumpResult).
   */
  public async loadEventContext(roomId: string, eventId: string): Promise<MatrixJumpResult> {
    await this.waitForSync();
    return this.messages.loadEventContext(roomId, eventId);
  }

  /** Load newer messages into a jumped window; false once the room is live again. */
  public paginateForwards(roomId: string): Promise<boolean> {
    return this.messages.paginateForwards(roomId);
  }

  /** Leave a jumped window and show the live timeline again. */
  public returnToLive(roomId: string, reload = true): void {
    this.messages.returnToLive(roomId, reload);
  }

  /** Whether the room shows a jumped window instead of its live timeline. */
  public isJumped(roomId: string): boolean {
    return this.messages.isJumped(roomId);
  }

  /**
   * Load older messages by paginating the live timeline backwards (C-5, scroll-up history).
   * @returns true if more history may be available, false at the start of the room.
   */
  public paginateRoomBackwards(roomId: string): Promise<boolean> {
    return this.messages.paginateRoomBackwards(roomId);
  }

  /** Event ids of attachments whose download failed (and is being retried). */
  public get failedMediaIds(): Observable<ReadonlySet<string>> {
    return this.messages.failedMediaIds;
  }

  /** Retry one failed attachment now — a tap on its "image unavailable" tile. */
  public retryMedia(roomId: string, eventId: string): void {
    this.messages.retryMedia(roomId, eventId);
  }

  /**
   * The ORIGINAL of an attachment as a blob URL ('' on failure). The message list shows a
   * scaled preview of large photos; opening, zooming or saving one needs the full file.
   */
  public resolveOriginalMediaUrl(message: MatrixMessage): Promise<string> {
    const mxcUrl = message.content?.url ?? message.content?.file?.url;
    return this.media.resolveMediaUrl(mxcUrl, mediaMimeHint(message));
  }

  /**
   * Send a text message to a room, optionally with person/room mentions.
   */
  async sendMessage(
    roomId: string,
    text: string,
    threadId?: string,
    mentions?: MentionRef[],
    mentionRoom?: boolean,
  ): Promise<ISendEventResponse> {
    if (!this.client) throw new Error('Client not initialized');
    this.claimDirectRoomForApp(roomId);

    const content: IContent = {
      msgtype: MsgType.Text,
      body: text,
    };

    if (threadId) {
      content['m.relates_to'] = {
        rel_type: RelationType.Thread,
        event_id: threadId,
      };
    }

    const resolved = (mentions ?? []).map((m) => ({
      display: m.display,
      userId: this.personKeyToMatrixUserId(m.personKey),
    }));
    const mc = buildMentionContent(text, resolved, !!mentionRoom);
    if (mc) {
      content['m.mentions'] = mc.mentions;
      if (mc.formatted_body) {
        content.format = 'org.matrix.custom.html';
        content.formatted_body = mc.formatted_body;
      }
    }

    return this.client.sendEvent(roomId, EventType.RoomMessage, content as any);
  }

  /** Send an `m.room.message` with caller-built content (e.g. a bookmark entry); returns the new event id. */
  async sendCustomMessage(roomId: string, content: Record<string, unknown>): Promise<string> {
    if (!this.client) throw new Error('Client not initialized');
    this.claimDirectRoomForApp(roomId);
    const res = await this.client.sendEvent(roomId, EventType.RoomMessage, content as any);
    return res.event_id;
  }

  async sendHtmlMessage(roomId: string, plainText: string, html: string): Promise<ISendEventResponse> {
    if (!this.client) throw new Error('Client not initialized');
    this.claimDirectRoomForApp(roomId);
    return this.client.sendEvent(roomId, EventType.RoomMessage, {
      msgtype: MsgType.Text,
      body: plainText,
      format: 'org.matrix.custom.html',
      formatted_body: html,
    } as any);
  }

  /**
   * HEIC → JPEG through the `convertChatHeic` callable, for browsers that cannot decode HEIC
   * themselves. Any failure (too large, offline, undecodable) returns the original unchanged —
   * a HEIC that only Safari can show still beats losing the photo — and is reported to Sentry,
   * because that fallback is exactly the blank-image bug this conversion exists to prevent.
   */
  private async convertHeicOnServer(file: File): Promise<File> {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length === 0 || bytes.length > MAX_CHAT_HEIC_BYTES) throw new Error(`size ${bytes.length}`);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const fn = httpsCallable<ConvertChatHeicReq, ConvertChatHeicRes>(getFunctions(activeFirebaseApp(), 'europe-west6'), 'convertChatHeic', { timeout: 70_000 });
      const { data } = await fn({ fileName: file.name, data: btoa(binary) });
      const jpeg = Uint8Array.from(atob(data.data), c => c.charCodeAt(0));
      return new File([jpeg], data.fileName, { type: 'image/jpeg' });
    } catch (error) {
      console.warn('MatrixChatService.convertHeicOnServer: sending the original HEIC:', error);
      captureMessage('MatrixChatService: HEIC conversion failed, original sent', {
        level: 'warning',
        tags: { chatUpload: 'heic-fallback' },
        extra: { size: file.size, reason: error instanceof Error ? error.message : String(error) },
      });
      return file;
    }
  }

  /**
   * Send a file/image to a room
   */
  async sendFile(roomId: string, file: File, threadId?: string): Promise<ISendEventResponse> {
    if (!this.client) throw new Error('Client not initialized');
    this.claimDirectRoomForApp(roomId);

    file = await convertHeicToJpeg(file);
    // Only Safari decodes HEIC; everywhere else it is still HEIC here and would render blank
    // for every recipient not on Safari (Samsung/Android cameras save HEIC too).
    if (isHeicFile(file)) file = await this.convertHeicOnServer(file);

    await this.assertWithinUploadLimit(file);

    // Never branch on `file.type` directly: it is empty for anything picked through the
    // iOS Files app / iCloud Drive, shared into the PWA, or dragged from some Windows
    // sources, which used to ship a perfectly good PNG as `m.file` with `mimetype: ''`
    // and render it as a document card. resolveFileMimeType falls back to the extension.
    const mimetype = resolveFileMimeType(file);

    // Images are read into memory before upload, and the read is verified. A File handle
    // whose backing storage the browser has already released reads as zero bytes WITHOUT
    // throwing, while `file.size` still reports the original length — so `uploadContent`
    // happily PUTs an empty body, Synapse answers 200, and the event that follows points at
    // a 0-byte object that renders as nothing. Uploading the buffer instead of the handle
    // closes that window, and `size` on the buffered File is the real byte count, so an
    // empty read finally fails loudly here (the callers' allSettled toast) instead of
    // landing in the room as a permanently blank image. Non-images stream off disk as
    // before — a video must not be buffered in memory just to be sent.
    if (mimetype.startsWith('image/')) {
      file = await materializeFile(file);
      if (file.size === 0) throw new Error(`sendFile: refusing to upload empty image ${file.name}`);
    }

    // A video's poster frame is extracted BEFORE the upload, while the File handle is
    // certainly still readable, and never blocks the send: extractVideoPoster answers null
    // for anything the browser cannot decode (many iPhone .mov files on Chrome/Firefox).
    const poster = mimetype.startsWith('video/') ? await extractVideoPoster(file) : null;

    // Upload the file
    const upload = await this.client.uploadContent(file);
    const url = upload.content_uri;

    // The sender already holds the bytes: show them straight away instead of downloading
    // the photo back. Must happen before sendEvent — the local echo resolves immediately.
    if (mimetype.startsWith('image/')) this.media.seedMedia(url, file);

    const info: IContent = { size: file.size, mimetype };

    if (poster) {
      info['w'] = poster.videoWidth;
      info['h'] = poster.videoHeight;
      info['duration'] = poster.durationMs; // milliseconds, per the m.video spec
      try {
        const posterFile = new File([poster.blob], `${file.name}.thumb.jpg`, { type: 'image/jpeg' });
        const thumbUpload = await this.client.uploadContent(posterFile);
        info['thumbnail_url'] = thumbUpload.content_uri;
        info['thumbnail_info'] = {
          w: poster.width,
          h: poster.height,
          mimetype: 'image/jpeg',
          size: poster.blob.size,
        };
      } catch (err) {
        // The video itself is already uploaded — losing its thumbnail must not lose the message.
        console.warn('MatrixChatService.sendFile: thumbnail upload failed, sending without it:', err);
      }
    }

    const content: IContent = {
      msgtype: msgTypeForMimeType(mimetype),
      body: file.name,
      url: url,
      info,
    };

    if (threadId) {
      content['m.relates_to'] = {
        rel_type: RelationType.Thread,
        event_id: threadId,
      };
    }

    return this.client.sendEvent(roomId, EventType.RoomMessage, content as any);
  }

  /**
   * Send a video into the room's album instead of Synapse (spec 1.82 §8).
   *
   * The bytes go into the private bucket through a signed PUT that `prepareChatVideoUpload`
   * mints after checking the room membership; the room only gets a text message with the
   * canonical `/video/<docKey>` link plus the `org.okr.video` field. The message is sent
   * ONLY after the PUT succeeded — a link to an object that never arrived would render as a
   * card that stays "not available" forever.
   *
   * Throws VideoLimitError before any network call when the album limits are broken; the
   * callable's FirebaseError (`functions/<code>`) and a failed PUT propagate as they are —
   * the store decides between toast and Synapse fallback. `onUploadStart` fires right before
   * the bytes go out — after the limit check and the callable — so a "uploading" hint never
   * precedes a refusal.
   */
  async sendVideoAsAlbumLink(roomId: string, roomName: string, file: File, threadId?: string, onUploadStart?: () => void): Promise<ISendEventResponse> {
    if (!this.client) throw new Error('Client not initialized');
    this.claimDirectRoomForApp(roomId);

    const check = await checkVideoLimits(file, MAX_CHAT_VIDEO_BYTES);   // the chat cap (100 MB), not the album's
    if (!check.ok) throw new VideoLimitError(check.reason ?? 'size', check.actual ?? 0);

    // The composer materializes album videos while the picker handle is valid (see
    // materializeFile), so `size` is the real byte count. An empty file must never reach the
    // PUT: GCS accepts it (range 0,max), the message goes out and the card stays blank forever.
    if (file.size === 0) throw new VideoUploadError(0, `refusing to upload empty video ${file.name}`);

    const fn = httpsCallable<PrepareChatVideoUploadReq, PrepareChatVideoUploadRes>(getFunctions(activeFirebaseApp(), 'europe-west6'), 'prepareChatVideoUpload');
    const { data } = await fn({ roomId, roomName, fileName: file.name, size: file.size, mimeType: resolveFileMimeType(file) });

    onUploadStart?.();
    await this.putSignedUpload(data.uploadUrl, file, data.contentType, data.maxBytes);

    const content: IContent = {
      msgtype: MsgType.Text,
      body: videoLink(this.appStore.appOrigin(), data.docKey),
      [OKR_VIDEO_FIELD]: { docKey: data.docKey, tenantId: this.appStore.tenantId() },
    };
    if (threadId) {
      content['m.relates_to'] = {
        rel_type: RelationType.Thread,
        event_id: threadId,
      };
    }
    return this.client.sendEvent(roomId, EventType.RoomMessage, content as any);
  }

  /**
   * PUT the file to a V4-signed upload URL. Both headers are part of the signature: any other
   * Content-Type, or a missing content-length-range, and GCS answers 403. The URL is never
   * logged — it is a write credential until it expires.
   */
  private putSignedUpload(uploadUrl: string, file: File, contentType: string, maxBytes: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', uploadUrl);
      xhr.setRequestHeader('Content-Type', contentType);
      xhr.setRequestHeader('x-goog-content-length-range', `0,${maxBytes}`);
      xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new VideoUploadError(xhr.status));
      xhr.onerror = () => reject(new VideoUploadError(0));
      xhr.onabort = () => reject(new VideoUploadError(0));
      xhr.send(file);
    });
  }

  /**
   * Refuse an upload the homeserver would reject anyway, before a single byte goes out.
   *
   * Synapse answers 413 M_TOO_LARGE, but only after the whole body has been sent — on a
   * phone that is minutes of waiting for a failure that was knowable up front. The limit
   * is per-homeserver configuration (`max_upload_size`), so it is read from the server
   * rather than hard-coded, and cached for the session.
   *
   * A homeserver that will not tell us its limit is not a reason to block the upload:
   * we let it through and Synapse decides.
   */
  private async assertWithinUploadLimit(file: File): Promise<void> {
    const limit = await this.getMaxUploadSize();
    if (limit && file.size > limit) {
      throw new UploadTooLargeError(file.name, file.size, limit);
    }
  }

  /** The homeserver's `m.upload.size`, cached per session; undefined if unavailable. */
  private async getMaxUploadSize(): Promise<number | undefined> {
    if (this.maxUploadSize !== undefined) return this.maxUploadSize || undefined;
    if (!this.client) return undefined;
    try {
      const config = await this.client.getMediaConfig();
      // 0 marks "asked, got no usable answer" so we don't re-request on every attachment.
      this.maxUploadSize = Number(config?.['m.upload.size']) || 0;
    } catch (err) {
      console.warn('MatrixChatService: could not read the media config, skipping the size check:', err);
      this.maxUploadSize = 0;
    }
    return this.maxUploadSize || undefined;
  }

  /**
   * Send a location message
   */
  async sendLocation(roomId: string, text: string, latitude: number, longitude: number, threadId?: string): Promise<ISendEventResponse> {
    if (!this.client) throw new Error('Client not initialized');
    this.claimDirectRoomForApp(roomId);

    const mapsLink = `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;
    const content: IContent = {
      msgtype: MsgType.Location,
      body: text,
      geo_uri: `geo:${latitude},${longitude}`,
      info: {
        maps_link: mapsLink,
      },
    };

    if (threadId) {
      content['m.relates_to'] = {
        rel_type: RelationType.Thread,
        event_id: threadId,
      };
    }

    return this.client.sendEvent(roomId, EventType.RoomMessage, content as any);
  }

  /**
   * Send the SOS alarm of the emergency button: an `m.location` event when a position is known,
   * else `m.text`. The caller is the sender, so their own Matrix id becomes the person anchor
   * that renders as a chip (opens the person); the number goes out as a `tel:` link.
   */
  async sendEmergencyAlarm(
    roomId: string,
    parts: Omit<EmergencyAlarmParts, 'userId'>,
    position?: { latitude: number; longitude: number },
  ): Promise<ISendEventResponse> {
    if (!this.client) throw new Error('Client not initialized');
    const userId = this.client.getUserId();
    if (!userId) throw new Error('Client has no user id');
    this.claimDirectRoomForApp(roomId);

    const content: IContent = { msgtype: MsgType.Text, ...buildEmergencyContent({ ...parts, userId }) } as IContent;
    if (position) {
      const { latitude, longitude } = position;
      content.msgtype = MsgType.Location;
      content['geo_uri'] = `geo:${latitude},${longitude}`;
      content['info'] = { maps_link: `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}` };
    }
    return this.client.sendEvent(roomId, EventType.RoomMessage, content as any);
  }

  /**
   * Send a poll (MSC3381) — always disclosed
   */
  async sendPoll(roomId: string, data: MatrixPollData): Promise<void> {
    if (!this.client) throw new Error('Client not initialized');
    this.claimDirectRoomForApp(roomId);
    const answers = data.answers.map((body, i) => ({ id: String(i + 1), body }));
    await this.client.sendEvent(roomId, POLL_START_EVENT as any, buildPollContent(data.question, answers, data.maxSelections ?? 1) as any);
  }

  /**
   * Edit a poll (MSC3381 + m.replace). Only the poll's own sender may do this: other clients
   * ignore a replacement from anybody else. `answers` must keep the ids of answers already
   * voted on — see buildEditedPollAnswers.
   */
  async editPoll(roomId: string, pollEventId: string, question: string, answers: PollAnswerDef[], maxSelections: number): Promise<void> {
    if (!this.client) throw new Error('Client not initialized');
    const newContent = buildPollContent(question, answers, maxSelections);
    await this.client.sendEvent(roomId, POLL_START_EVENT as any, {
      ...newContent,
      body: `* ${newContent['body']}`,
      'm.new_content': newContent,
      'm.relates_to': { rel_type: RelationType.Replace, event_id: pollEventId },
    } as any);
  }

  /**
   * Send a poll vote response (MSC3381). Supports single and multiple selections.
   */
  async sendPollResponse(roomId: string, pollEventId: string, answerIds: string[]): Promise<void> {
    if (!this.client) throw new Error('Client not initialized');
    await this.client.sendEvent(roomId, 'org.matrix.msc3381.poll.response' as any, {
      'org.matrix.msc3381.poll.response': { answers: answerIds },
      'm.relates_to': { rel_type: 'm.reference', event_id: pollEventId }
    } as any);
  }

  /**
   * End a poll (MSC3381) — only the poll creator should call this
   */
  async sendPollEnd(roomId: string, pollEventId: string): Promise<void> {
    if (!this.client) throw new Error('Client not initialized');
    await this.client.sendEvent(roomId, 'org.matrix.msc3381.poll.end' as any, {
      'org.matrix.msc3381.poll.end': {},
      'm.relates_to': { rel_type: 'm.reference', event_id: pollEventId },
      body: 'The poll has ended.'
    } as any);
  }

  /**
   * Edit a message
   */
  async editMessage(roomId: string, eventId: string, newText: string): Promise<ISendEventResponse> {
    if (!this.client) throw new Error('Client not initialized');

    const content: IContent = {
      msgtype: MsgType.Text,
      body: `* ${newText}`,
      'm.new_content': {
        msgtype: MsgType.Text,
        body: newText,
      },
      'm.relates_to': {
        rel_type: RelationType.Replace,
        event_id: eventId,
      },
    };

    return this.client.sendEvent(roomId, EventType.RoomMessage, content as any);
  }

  /**
   * React to a message, or remove an existing identical reaction (toggle).
   * Case 2: not yet reacted → send reaction.
   * Case 3: already reacted with same emoji → redact the existing reaction event.
   * Case 4: counter increment for other senders is handled automatically via RoomEvent.Timeline.
   */
  async reactToMessage(roomId: string, eventId: string, emoji: string): Promise<ISendEventResponse | void> {
    if (!this.client) throw new Error('Client not initialized');

    const currentUserId = this.client.getUserId();
    const room = this.client.getRoom(roomId);

    if (room && currentUserId) {
      const relations = room.relations.getChildEventsForEvent(
        eventId,
        RelationType.Annotation,
        'm.reaction'
      );
      const existing = relations?.getRelations().find(
        e => e.getSender() === currentUserId && e.getContent()?.['m.relates_to']?.key === emoji
      );
      if (existing?.getId()) {
        // Toggle off: redact the existing reaction
        await this.client.redactEvent(roomId, existing.getId()!);
        return;
      }
    }

    return this.client.sendEvent(roomId, EventType.Reaction, {
      'm.relates_to': {
        rel_type: RelationType.Annotation,
        event_id: eventId,
        key: emoji,
      },
    });
  }

  /**
   * Send typing notification
   */
  async sendTyping(roomId: string, isTyping: boolean, timeoutMs = 30000): Promise<void> {
    if (!this.client) return;
    await this.client.sendTyping(roomId, isTyping, timeoutMs);
  }

  /**
   * Send read receipt for a specific event.
   */
  async sendReadReceipt(roomId: string, eventId: string): Promise<void> {
    if (!this.client) return;
    const room = this.client.getRoom(roomId);
    if (!room) return;
    const event = room.findEventById(eventId);
    if (!event) return;
    // Unthreaded receipt (3rd arg): clears BOTH main-timeline and thread notifications.
    // getUnreadNotificationCount('total') sums main + every thread, so a threaded
    // receipt would leave thread notifications — a permanent phantom unread badge.
    await this.client.sendReadReceipt(event, ReceiptType.Read, true);
  }

  /**
   * Mark all messages in a room as read by sending a read receipt for the latest event.
   * This resets the unread count for the room on the server side.
   * The rooms$ observable is updated when the server acknowledges via RoomEvent.Receipt.
   */
  async markRoomAsRead(roomId: string): Promise<void> {
    if (!this.client) return;
    // Never while a jumped (non-live) timeline is on screen (spec 1.104 §4.4): the user has
    // not seen the newer messages. The auto-receipt effect sends it once the room is live again.
    if (this.messages.isJumped(roomId)) return;
    const room = this.client.getRoom(roomId);
    if (!room) return;
    const events = room.getLiveTimeline().getEvents();
    // The receipt goes on the latest event of ANY kind, state included. The server counts
    // notifications AFTER the receipted event, so receipting the last message while a later
    // join/leave/rename sits behind it leaves that event counted — an unread badge that no
    // amount of opening the room clears. Skip only unsent local echoes (no server id yet).
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event.getId() && !event.status) {
        // Unthreaded receipt (3rd arg): clears BOTH main-timeline and thread
        // notifications. getUnreadNotificationCount('total') sums main + every thread,
        // so a threaded receipt leaves thread notifications as a phantom unread badge.
        await this.client.sendReadReceipt(event, ReceiptType.Read, true);
        return;
      }
    }
  }

  /**
   * Register a room that was joined via the CF admin API but hasn't appeared in a
   * sync cycle yet. updateRoomsList() will inject a stub for it on every rebuild
   * until the real room data arrives via sync.
   */
  registerPendingRoom(roomId: string, name: string): void {
    this.roomList.registerPendingRoom(roomId, name);
  }

  /**
   * Resolve once the initial sync has populated rooms and account data (m.direct).
   * Returns immediately if already synced; otherwise waits up to timeoutMs then proceeds.
   * Used before DM find-or-create so a cold cache can't cause a duplicate DM room (S2).
   */
  private async waitForSync(timeoutMs = 8000): Promise<void> {
    const isReady = (s: string) => s === 'PREPARED' || s === 'SYNCING';
    if (isReady(this.syncState$.value)) return;
    await new Promise<void>(resolve => {
      const sub = this.syncState$.subscribe(s => {
        if (isReady(s)) { sub.unsubscribe(); resolve(); }
      });
      setTimeout(() => { sub.unsubscribe(); resolve(); }, timeoutMs);
    });
  }

  /**
   * Find an existing direct message room with the given Matrix user ID.
   * Checks the m.direct account data and returns the first joined/invited room.
   */
  findExistingDirectRoom(matrixUserId: string): string | undefined {
    return this.dm.findExistingDirectRoom(matrixUserId);
  }

  /** Derive a Matrix user id from a Person.okey: '@{okey-lowercased}:{homeserver}'. */
  private personKeyToMatrixUserId(personKey: string): string {
    if (!this.client) throw new Error('Client not initialized');
    const hostname = new URL(this.client.baseUrl).hostname.replace('matrix.', '');
    return `@${personKey.toLowerCase()}:${hostname}`;
  }

  /**
   * The real sender of an event the client already holds (no network fetch), or undefined when
   * the room or event is not available locally. Used to verify a forwarded-from claim.
   */
  public getEventSender(roomId: string, eventId: string): string | undefined {
    return this.client?.getRoom(roomId)?.findEventById(eventId)?.getSender() ?? undefined;
  }

  /**
   * Localparts of all joined members of a room — the inverse of personKeyToMatrixUserId.
   * These are lowercased Person.okey values; the caller resolves them against the person
   * list (compare case-insensitively). Returns [] when the client or room is not ready.
   */
  public getRoomMemberPersonKeys(roomId: string): string[] {
    const room = this.client?.getRoom(roomId);
    if (!room) return [];
    return room
      .getMembers()
      .filter((m) => m.membership === 'join')
      .map((m) => m.userId.slice(1).split(':')[0]);
  }

  /**
   * Darf die angemeldete Person in diesem Raum schreiben? Liest allein das
   * `m.room.power_levels`-Event, das der Client ohnehin synchronisiert — kein zusaetzlicher
   * Aufruf, keine zweite Quelle. `true`, solange Client oder Raum noch nicht bereit sind.
   */
  public canPostInRoom(roomId: string): boolean {
    const room = this.client?.getRoom(roomId);
    const userId = this.client?.getUserId();
    if (!room || !userId) return true;
    const content = room.currentState
      .getStateEvents('m.room.power_levels', '')
      ?.getContent() as { events_default?: number } | undefined;
    return canPostWithPower(room.getMember(userId)?.powerLevel, content?.events_default);
  }

  /**
   * Create a new direct message room, or return an existing one if it already exists.
   * @param userId full Matrix user ID (@localpart:server) or a Person.okey (converted automatically)
   */
  async createDirectRoom(userId: string): Promise<Room> {
    if (!this.client) throw new Error('Client not initialized');

    // Ensure rooms + m.direct are loaded before find-or-create, otherwise a cold cache
    // makes findExistingDirectRoom() return nothing and we create a duplicate DM (S2).
    await this.waitForSync();

    // If userId is a Person.okey (no leading @), convert to @localpart:server
    let matrixUserId = userId;
    if (!userId.startsWith('@')) {
      matrixUserId = this.personKeyToMatrixUserId(userId);
    }

    // Find-or-create: return existing DM room if one already exists. The lookup reads the
    // client's own rooms (m.direct), so a hidden DM is found too — and comes back into the
    // list (spec 1.109 §10.1). A left DM is not found: a new one is created.
    const existingRoomId = this.dm.findExistingDirectRoom(matrixUserId);
    if (existingRoomId) {
      const existing = this.client.getRoom(existingRoomId);
      if (existing) {
        if (this.prefs.isHidden(existingRoomId)) {
          // Fire and forget: the account-data write waits for /sync, the DM must open right away.
          this.prefs.unhideRoom(existingRoomId).catch(err =>
            console.warn('MatrixChatService.createDirectRoom: unhiding the DM failed (non-critical):', err));
        }
        return existing;
      }
    }

    // Verify the target user exists; if not, provision them via the Cloud Function.
    // Note: Synapse's profile endpoint may return 404 briefly after admin-API user creation
    // (the profile row is only populated on first explicit profile set). So we trust the CF
    // result and do NOT re-check getProfileInfo after provisioning.
    try {
      await this.client.getProfileInfo(matrixUserId);
    } catch {
      const localpart = matrixUserId.split(':')[0].substring(1); // strip leading @
      debugMessage(`MatrixChatService.createDirectRoom: user not found, provisioning via CF for personKey=${localpart}`, this.appStore.currentUser());
      try {
        const fn = matrixUserOp('provisionMatrixUser');
        const result = await fn({ personKey: localpart });
        debugData(`MatrixChatService.createDirectRoom: provisionMatrixUser succeeded:`, result.data, this.appStore.currentUser());
        // Trust the CF result — the user now exists on Synapse. Proceed to room creation.
      } catch (provisionError) {
        console.error(`MatrixChatService.createDirectRoom: failed to provision ${matrixUserId}:`, provisionError);
        throw new Error(`Could not provision Matrix account for ${matrixUserId}: ${provisionError}`);
      }
    }

    const opts: ICreateRoomOpts = {
      preset: Preset.TrustedPrivateChat,
      is_direct: true,
      visibility: Visibility.Private,
      invite: [matrixUserId],
      initial_state: this.tenantMarkerState(),
    };

    const result = await this.client.createRoom(opts);

    // Mark as direct room in account data
    await this.dm.markRoomAsDirect(result.room_id, matrixUserId);

    const room = this.client.getRoom(result.room_id);
    if (!room) throw new Error('Failed to get created room');

    return room;
  }

  /**
   * Create a group room
   */
  async createGroupRoom(name: string, userIds: string[], topic?: string, visibility = Visibility.Private): Promise<Room> {
    if (!this.client) throw new Error('Client not initialized');
    const preset = visibility === Visibility.Public ? Preset.PublicChat : Preset.PrivateChat;
    const opts: ICreateRoomOpts = {
      name: name,
      topic: topic,
      preset,
      visibility,
      invite: userIds,
      initial_state: this.tenantMarkerState(),
    };

    const result = await this.client.createRoom(opts);
    const room = this.client.getRoom(result.room_id);
    if (!room) throw new Error('Failed to get created room');
    
    return room;
  }

  /**
   * Join a room by ID or alias
   */
  async joinRoom(roomIdOrAlias: string): Promise<Room> {
    if (!this.client) throw new Error('Client not initialized');

    const result = await this.client.joinRoom(roomIdOrAlias);
    const room = this.client.getRoom(result.roomId);
    if (!room) throw new Error('Failed to get joined room');
    
    return room;
  }

  /**
   * Leave a room
   */
  async leaveRoom(roomId: string): Promise<void> {
    if (!this.client) return;
    await this.client.leave(roomId);
  }

  /** Forget a left room, so it no longer comes back with the sync (DM «Verlassen», spec 1.109 §8.2). */
  async forgetRoom(roomId: string): Promise<void> {
    if (!this.client) return;
    await this.client.forget(roomId);
  }

  /**
   * Raw `tenants` of the room's tenant marker (`org.okr.tenant` state event) as the client sees
   * it; undefined when the room is not loaded or carries no marker. Not validated — see
   * `tenantsAfterArchive` (chat-util).
   */
  getRoomTenantMarker(roomId: string): unknown {
    const state = this.client?.getRoom(roomId)?.getLiveTimeline().getState(EventTimeline.FORWARDS);
    return state?.getStateEvents(OKR_TENANT_EVENT, '')?.getContent()?.['tenants'];
  }

  /**
   * Bind a DM, or a bridged room of the user (`bridgedRoomsToOffer`), to this app. Written with the
   * participant's own power, never through `assignMatrixRoomTenants`: that would join the admin bot
   * into a private conversation. Fails for a participant without the power to send state events.
   */
  async assignDirectRoomToApp(roomId: string): Promise<void> {
    if (!this.client) throw new Error('Client not initialized');
    await this.client.sendStateEvent(roomId, OKR_TENANT_EVENT as never, { tenants: [this.appStore.tenantId()] } as never, '');
  }

  /**
   * Whether this user may set the tenant marker of a room with their own power. A bridged room
   * belongs to the bridge bot, so this depends on the power level the bridge grants the user.
   */
  canSetRoomTenantMarker(roomId: string): boolean {
    const room = this.client?.getRoom(roomId);
    const userId = this.client?.getUserId();
    return !!room && !!userId && room.currentState.maySendStateEvent(OKR_TENANT_EVENT, userId);
  }

  /**
   * «Claim on first write»: a DM without a tenant marker (created before DMs carried one) shows
   * in every tenant whose persons include the counterpart. Writing into it from this app binds it
   * to this app's tenant, with the sender's own power (`shouldClaimDirectRoom`). Fire and forget,
   * tried once per room and session — the message must never wait for or fail with it, and a
   * participant without state power (a non-creator in a v12 DM) simply leaves it unmarked.
   */
  private claimDirectRoomForApp(roomId: string): void {
    if (!this.client || this.claimedDirectRooms.has(roomId)) return;
    const room = this.client.getRoom(roomId);
    const userId = this.client.getUserId();
    if (!room || !userId) return;
    if (!shouldClaimDirectRoom({
      isDirect: this.dm.isDirectRoom(room),
      tenants: this.getRoomTenantMarker(roomId),
      tenantId: this.appStore.tenantId(),
      canSendState: room.currentState.maySendStateEvent(OKR_TENANT_EVENT, userId),
    })) return;
    this.claimedDirectRooms.add(roomId);
    this.assignDirectRoomToApp(roomId).catch(err =>
      console.warn('MatrixChatService.claimDirectRoomForApp: stamping the DM failed (non-critical):', err));
  }

  /**
   * Set the tenant marker of a room (callable `assignMatrixRoomTenants`, admin only). `[]` takes
   * the room out of every app; «Chat archivieren» of an 'other' room removes only the current
   * tenant (spec 1.109 §10.2, ruling R12).
   */
  async assignMatrixRoomTenants(roomId: string, tenants: string[]): Promise<string[]> {
    const fn = httpsCallable<{ roomId: string; tenants: string[] } & { op: string }, { roomId: string; tenants: string[] }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'matrixAdmin');
    return (await fn({ op: 'assignMatrixRoomTenants', roomId, tenants })).data.tenants;
  }


  /**
   * Get a room by ID
   */
  getRoom(roomId: string): Room | null {
    return this.client?.getRoom(roomId) || null;
  }

  /**
   * Get the current user ID
   */
  getUserId(): string | undefined {
    return this.client?.getUserId() || undefined;
  }

  /**
   * Search for users (if supported by homeserver)
   */
  async searchUsers(searchTerm: string, limit = 10): Promise<any[]> {
    if (!this.client) throw new Error('Client not initialized');

    try {
      const result = await this.client.searchUserDirectory({ term: searchTerm, limit });
      return result.results || [];
    } catch (error) {
      console.error('MatrixChatService: User search failed', error);
      return [];
    }
  }

  /**
   * Set user avatar from existing URL
   * Downloads the image from the URL, uploads it to Matrix, and sets it as avatar
   */
  async setUserAvatarFromUrl(avatarUrl: string): Promise<string> {
    if (!this.client) throw new Error('Client not initialized');

    // Check localStorage cache to avoid re-uploading the same image every session
    const cachedFirebaseUrl = localStorage.getItem('matrix_avatar_firebase_url');
    const cachedMxcUrl = localStorage.getItem('matrix_avatar_mxc_url');
    if (cachedFirebaseUrl === avatarUrl && cachedMxcUrl) {
      return cachedMxcUrl;
    }

    try {
      // Fetch the image from the URL
      const response = await fetch(avatarUrl);
      if (!response.ok) {
        throw new Error(`Failed to fetch avatar: ${response.statusText}`);
      }

      // Convert to blob
      const blob = await response.blob();
      const file = new File([blob], 'avatar.jpg', { type: blob.type });

      // Upload the image file to Matrix content repository
      const upload = await this.client.uploadContent(file);
      const matrixAvatarUrl = upload.content_uri;

      // Set the uploaded image as the user's avatar
      await this.client.setAvatarUrl(matrixAvatarUrl);

      // Cache in localStorage to prevent re-uploading in future sessions
      localStorage.setItem('matrix_avatar_firebase_url', avatarUrl);
      localStorage.setItem('matrix_avatar_mxc_url', matrixAvatarUrl);

      return matrixAvatarUrl;
    } catch (error) {
      console.error('MatrixChatService: Failed to set user avatar from URL', error);
      throw error;
    }
  }

  /**
   * Set the avatar for a room by uploading an image from an HTTP URL.
   * Downloads the image, uploads it to the Matrix media repository,
   * then sends an m.room.avatar state event.
   */
  async setRoomAvatarFromUrl(roomId: string, imageUrl: string): Promise<void> {
    if (!this.client) throw new Error('Client not initialized');
    if (!imageUrl || !imageUrl.startsWith('http')) return;

    const response = await fetch(imageUrl);
    if (!response.ok) throw new Error(`Failed to fetch room avatar: ${response.statusText}`);
    const blob = await response.blob();
    const file = new File([blob], 'room-avatar.jpg', { type: blob.type });
    const upload = await this.client.uploadContent(file);
    await this.client.sendStateEvent(roomId, 'm.room.avatar' as any, { url: upload.content_uri }, '');
  }

  /**
   * Update room name and/or topic.
   */
  async updateRoom(roomId: string, name?: string, topic?: string): Promise<void> {
    if (!this.client) throw new Error('Client not initialized');
    if (name) await this.client.setRoomName(roomId, name);
    if (topic !== undefined) await this.client.setRoomTopic(roomId, topic);
  }

  /**
   * Invite a person (by personKey) to the Matrix chat room of a group.
   * Called when a new group membership is created.
   * The Cloud Function provisions the Matrix user if needed and force-joins them.
   */
  public async inviteToGroupRoom(groupId: string, personKey: string): Promise<void> {
    const fn = matrixUserOp('invitePersonToGroupRoom');
    await fn({ groupId, personKey });
  }

  /**
   * Einen Ad-hoc-Chat anlegen: ein Chat mit mehreren Personen ohne eigene Gruppe
   * (planning/specs/2026-09-01-adhoc-chats-spec.md).
   *
   * Die Cloud Function legt Gruppendokument (`kind: 'chat'`), Matrix-Raum und die
   * Mitgliedschaften an und tritt alle Beteiligten bei — der Client schreibt selbst
   * nichts nach `groups`. Der zurueckgegebene `roomId` ist sofort benutzbar, auch wenn
   * der Raum erst mit dem naechsten Sync in der Raumliste erscheint.
   */
  public async createAdhocChat(tenantId: string, personKeys: string[], name?: string): Promise<{ groupKey: string; roomId: string; name: string }> {
    const fn = matrixUserOp('createAdhocChat');
    const result = await fn({ tenantId, personKeys, name });
    return result.data as { groupKey: string; roomId: string; name: string };
  }

  /**
   * Personen zu einem bestehenden Ad-hoc-Chat hinzufuegen. Hinzufuegen darf, wer selbst
   * im Chat ist; eingeladen werden koennen nur Personen desselben Mandanten. Neue
   * Mitglieder lesen ab ihrem Beitritt mit, nicht rueckwaerts.
   * @returns die personKeys, die tatsaechlich dazugekommen sind (schon Anwesende fallen weg)
   */
  public async addAdhocChatMembers(groupKey: string, personKeys: string[]): Promise<string[]> {
    const fn = matrixUserOp('addAdhocChatMembers');
    const result = await fn({ groupKey, personKeys });
    return (result.data as { added: string[] }).added;
  }

  /**
   * Einen Ad-hoc-Chat verlassen: beendet die eigene Mitgliedschaft. Der Rauswurf aus dem
   * Matrix-Raum folgt serverseitig ueber `onMembershipDocWritten`, also mit ein paar
   * Sekunden Verzoegerung.
   */
  /** E-Mail-Zustellung eines Chats schalten (spec 1.139); der Bot schreibt den Zustand. */
  public async setChatEmailDelivery(roomId: string, enabled: boolean): Promise<void> {
    await matrixUserOp('setChatEmailDelivery')({ roomId, enabled });
  }

  public async leaveAdhocChat(groupKey: string): Promise<void> {
    const fn = matrixUserOp('leaveAdhocChat');
    await fn({ groupKey });
  }

  /** Pinnwand anlegen (nur privileged; spec 2026-10-11). Dokument, Raum und Mitglieder legt die Cloud Function an. */
  public async createPinboard(input: PinboardInput & { tenantId: string }): Promise<{ groupKey: string; roomId: string; name: string }> {
    const fn = matrixUserOp('createPinboard');
    return (await fn(input)).data as { groupKey: string; roomId: string; name: string };
  }

  public async updatePinboard(groupKey: string, patch: Partial<PinboardInput>): Promise<void> {
    await matrixUserOp('updatePinboard')({ groupKey, ...patch });
  }

  public async archivePinboard(groupKey: string): Promise<void> {
    await matrixUserOp('archivePinboard')({ groupKey });
  }

  /** Verlassen = Austritt mit Merker: der Abgleich nimmt die Person nicht wieder auf. */
  public async leavePinboard(groupKey: string): Promise<void> {
    await matrixUserOp('leavePinboard')({ groupKey });
  }

  public async joinPinboard(groupKey: string): Promise<string> {
    const result = await matrixUserOp('joinPinboard')({ groupKey });
    return (result.data as { roomId: string }).roomId;
  }

  public async listAvailablePinboards(tenantId: string): Promise<AvailablePinboard[]> {
    const result = await matrixUserOp('listAvailablePinboards')({ tenantId });
    return (result.data as { pinboards: AvailablePinboard[] }).pinboards;
  }

  /**
   * Remove a person (by personKey) from the Matrix chat room of a group.
   * Called when a group membership is ended.
   */
  public async kickFromGroupRoom(groupId: string, personKey: string): Promise<void> {
    const fn = matrixUserOp('kickPersonFromGroupRoom');
    await fn({ groupId, personKey });
  }

  /**
   * Forward already-built message content (see buildForwardContent) to several rooms, one after
   * the other. A failing room is collected in `failed`; it never aborts the remaining ones.
   */
  public async forwardMessage(targetRoomIds: string[], content: Record<string, unknown>): Promise<{ ok: string[]; failed: string[] }> {
    if (!this.client) throw new Error('Client not initialized');
    const ok: string[] = [];
    const failed: string[] = [];
    for (const roomId of targetRoomIds) {
      try {
        this.claimDirectRoomForApp(roomId);
        await this.client.sendEvent(roomId, EventType.RoomMessage, content as any);
        ok.push(roomId);
      } catch (err) {
        console.warn('MatrixChatService.forwardMessage: send failed for', roomId, err);
        failed.push(roomId);
      }
    }
    return { ok, failed };
  }

  /** Remove a person from an ad-hoc chat (callable `removeAdhocChatMember`). */
  public async removeAdhocChatMember(groupKey: string, personKey: string): Promise<void> {
    const fn = matrixUserOp('removeAdhocChatMember');
    await fn({ groupKey, personKey });
  }

  /**
   * Get the current user's avatar URL
   */
  getUserAvatarUrl(width = 96, height = 96): string | undefined {
    if (!this.client) return undefined;

    const userId = this.client.getUserId();
    if (!userId) return undefined;

    const user = this.client.getUser(userId);
    if (!user) return undefined;

    return (user as any).getAvatarUrl?.(this.client.baseUrl, width, height, 'crop');
  }

  // ─── WebRTC calls — delegated to MatrixCallService (ARCH-2, design review #4) ──

  /**
   * A kiosk call room (spec 1.187 §8): its `m.room.power_levels` raise `m.call.invite` to admin level
   * (`scripts/set-kiosk-call-policy.mjs`). Such rooms keep the Matrix call; `false` while the client or room is not ready.
   */
  public isKioskCallRoom(roomId: string): boolean {
    const content = this.client?.getRoom(roomId)?.currentState.getStateEvents('m.room.power_levels', '')?.getContent();
    return isKioskCallRoom(content);
  }

  /** A notice in the room (fire-and-forget) — the Jitsi call notices of the chat (spec 1.187 §8). */
  public sendCallNotice(roomId: string, body: string): void {
    this.claimDirectRoomForApp(roomId);
    this.calls.sendNotice(roomId, body);
  }

  startVideoCall(roomId: string, currentUser: UserModel | undefined): Promise<void> {
    return this.calls.startVideoCall(roomId, currentUser);
  }

  hangupCall(): void {
    this.calls.hangupCall();
  }

  answerCall(): Promise<void> {
    return this.calls.answerCall();
  }

  /**
   * Delete (redact) a message event.
   */
  async deleteMessage(roomId: string, eventId: string, reason?: string): Promise<void> {
    if (!this.client) throw new Error('Client not initialized');
    await this.client.redactEvent(roomId, eventId, undefined, reason ? { reason } : undefined);
  }

  /**
   * Send a reply to a message (Matrix m.in_reply_to format), optionally with mentions.
   */
  async sendReply(
    roomId: string,
    text: string,
    replyToEventId: string,
    replyToBody: string,
    replyToSender: string,
    replyToSenderName: string,
    threadId?: string,
    mentions?: MentionRef[],
    mentionRoom?: boolean,
  ): Promise<ISendEventResponse> {
    if (!this.client) throw new Error('Client not initialized');
    this.claimDirectRoomForApp(roomId);

    const resolved = (mentions ?? []).map((m) => ({
      display: m.display,
      userId: this.personKeyToMatrixUserId(m.personKey),
    }));
    const mc = buildMentionContent(text, resolved, !!mentionRoom);
    const trailing = mc?.formatted_body ?? text;

    // The rich-reply header shows the OKR person's display name (not the raw Matrix id) but keeps the
    // matrix.to/<mxid> href — the message list intercepts that anchor (extractMentionLocalpart →
    // personSelected) and routes the tap to the OKR person page. The plain-text `body` fallback keeps the
    // mxid form (`> <@user:server>`) required by the spec for reply-fallback stripping in other clients.
    const senderLink = `<a href="https://matrix.to/#/${escapeHtml(replyToSender)}">${escapeHtml(replyToSenderName)}</a>`;
    const fallback = `> <${replyToSender}> ${replyToBody}\n\n${text}`;
    const content: IContent = {
      msgtype: MsgType.Text,
      body: fallback,
      format: 'org.matrix.custom.html',
      formatted_body: `<mx-reply><blockquote><a href="https://matrix.to/#/${roomId}/${replyToEventId}">In reply to</a> ${senderLink}<br>${replyToBody}</blockquote></mx-reply>${trailing}`,
      'm.relates_to': {
        'm.in_reply_to': { event_id: replyToEventId },
        ...(threadId ? { rel_type: RelationType.Thread, event_id: threadId } : {}),
      },
    };
    if (mc) content['m.mentions'] = mc.mentions;

    return this.client.sendEvent(roomId, EventType.RoomMessage, content as any);
  }
}
