import { PLATFORM_ID, computed, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Subscription, filter, take } from 'rxjs';

import { ActivityService } from '@okr/activity-data-access';
import { SchieberTableService } from '@okr/games-schieber-data-access';
import { JassPlayer, JassStorageFlag, jassUserKey, prependToJassArchive, readStored, writeStored } from '@okr/games-jasstafel-util';
import {
  COMPUTER_DELAY_MS,
  Card,
  GUEST_SEAT,
  HEARTBEAT_MS,
  Presence,
  CardDeck,
  DEFAULT_CARD_DECK,
  SCHIEBER_GAME_KEY,
  SCHIEBER_I18N_KEYS,
  SCHIEBER_LIVE_KEY,
  SchieberAction,
  SchieberI18n,
  SchieberPublicState,
  SchieberRuleError,
  SchieberState,
  Seat,
  StoredLive,
  TrumpMode,
  apply,
  cardId,
  cardsLeft,
  computerCard,
  computerTrump,
  createSchieber,
  currentHandResult,
  schieberHandScores,
  guestAction,
  guestState,
  handTtlDue,
  isFreshInvite,
  isSchieberPublicState,
  isSchieberState,
  isStoredLive,
  legalCards,
  readCardDeck,
  readSchieberRules,
  rulesOf,
  sameRules,
  SchieberRules,
  DEFAULT_SCHIEBER_RULES,
  writeSchieberRules,
  writeCardDeck,
  presenceOf,
  rotateState,
  sortHand,
  schieberTotals,
  toJassGame,
  isClockGap,
  tableGoneTooLong,
  toPublicState,
  trumpChooser,
  viewFor,
} from '@okr/games-schieber-util';
import { AvatarInfo, SchieberHandDoc, SchieberTableModel, SchieberTableStatus } from '@okr/shared-models';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';
import { DEFAULT_TAGS } from '@okr/shared-constants';
import { DateFormat, fill, getAvatarInfoForCurrentUser, getTodayStr, newAvatarInfo } from '@okr/shared-util-core';

/** The person always sits at seat 0 of `game`; a guest's game is rotated so that this holds for the guest too. */
const ME: Seat = 0;

/** A game with a live partner (spec 1.215 «Mode 2»). */
export type SchieberLive = {
  tableId: string;
  role: 'host' | 'guest';
  /** the other person's name */
  partnerName: string;
  status: SchieberTableStatus;
  partner: Presence;
  /** the table's flag: the guest's seat was played by the computer at some point, so the guest does not save */
  guestReplaced: boolean;
  /** host: the computer plays seat 2 now */
  seat2Computer: boolean;
};

/** A note about the partner, shown above the board. */
export type SchieberLiveNote =
  | 'partner_declined' | 'partner_replaced' | 'partner_left' | 'invite_failed' | 'no_account' | 'no_answer' | 'you_replaced';

export type SchieberStoreState = {
  game: SchieberState | null;
  /** when the finished game went into the Jasstafel history; null while it is not saved yet */
  savedAt: string | null;
  /** false once the browser refused to store: the game goes on, a note says it is not kept */
  storageOk: boolean;
  live: SchieberLive | null;
  liveNote: { key: SchieberLiveNote; name: string } | null;
  /** guest: a move was sent and the host has not answered yet */
  sent: boolean;
  /** the card faces shown on this device (German default, French on request) */
  deck: CardDeck;
  /** the rules the next Partie starts with; kept on this device */
  rules: SchieberRules;
};

const randomSeed = () => Math.floor(Math.random() * 2 ** 31);

/** Everything a live game runs on that is not state: subscriptions, timers, what was last seen. */
type LiveRuntime = {
  subs: Subscription[];
  beat: ReturnType<typeof setInterval> | undefined;
  clock: ReturnType<typeof setInterval> | undefined;
  /** host: the live game was created (the table went `playing`) */
  started: boolean;
  /** local time the partner's heartbeat was last seen to change, and its value then */
  lastSeenMs: number;
  lastBeat: number | undefined;
  /** host: hand number last written to the guest's hand doc (-1: write on the next publish) */
  lastHandNo: number;
  lastPendingId: string;
  /** host: the next publish clears `pendingAction` (set again when that publish failed) */
  clearPending: boolean;
  /** host: writes go out one after another, in order; `inflight` counts those not done yet */
  queue: Promise<unknown>;
  inflight: number;
  /** local time of the last presence tick: a long gap means the device slept */
  lastTickMs: number;
  /** local time the table first read as missing (null: it is there) */
  goneSinceMs: number | null;
  /** host: local time the guest's hand TTL was last pushed on */
  handTtlMs: number;
  /** host: when the open invitation was created ('' until the table was read) */
  invitedAt: string;
  /** guest: the last table state and dealt hand */
  pub: SchieberPublicState | null;
  hand: SchieberHandDoc | null;
};

const newRuntime = (): LiveRuntime => ({
  subs: [], beat: undefined, clock: undefined, started: false, lastSeenMs: 0, lastBeat: undefined,
  lastHandNo: -1, lastPendingId: '', clearPending: false, queue: Promise.resolve(), inflight: 0, lastTickMs: 0, goneSinceMs: null, handTtlMs: 0, invitedAt: '',
  pub: null, hand: null,
});

/**
 * One game of Schieber: the person (seat 0) with a partner (seat 2) against two computers. The partner is a
 * computer, or — live mode — another member on another device.
 *
 * Solo: the game is kept per user in localStorage (`schieber.game.<uid>`) after every action, so a reload
 * continues where it stopped. Computer seats act one at a time after `COMPUTER_DELAY_MS`; each scheduled action
 * carries the `generation` it was started for and is dropped once a new game has moved the generation on. A
 * finished game goes once into the Jasstafel history.
 *
 * Live: the host's device runs the game (seats 1 and 3, and seat 2 while the guest is replaced) and mirrors its
 * public view into `schieber-tables/{id}`; the guest's cards go into the guest's hand doc. The guest sends its
 * moves as `pendingAction` and sees the game rotated, so that it sits at seat 0 too. A live game is kept under
 * `schieber.live.<uid>`, apart from the solo game, which is back when the live game ends.
 *
 * Provide it on the page; it is deliberately not rooted.
 */
export const SchieberStore = signalStore(
  withState<SchieberStoreState>({ game: null, savedAt: null, storageOk: true, live: null, liveNote: null, sent: false, deck: DEFAULT_CARD_DECK, rules: DEFAULT_SCHIEBER_RULES }),

  withProps(() => ({
    _browser: isPlatformBrowser(inject(PLATFORM_ID)),
    appStore: inject(AppStore),
    _activityService: inject(ActivityService),
    _alertService: inject(AlertService),
    _modelSelectService: inject(ModelSelectService),
    _tableService: inject(SchieberTableService),
    i18n: inject(I18nService).translateAll(SCHIEBER_I18N_KEYS) as SchieberI18n,
    _uid: { value: '' },
    _timer: { handle: undefined as ReturnType<typeof setTimeout> | undefined, generation: 0 },
    _rt: { value: newRuntime() },
  })),

  withComputed(store => {
    const isGuest = computed(() => store.live()?.role === 'guest');
    const myTurn = computed(() => {
      const g = store.game();
      return !!g && g.phase === 'play' && g.turn === ME && !store.sent() && (!isGuest() || store.live()?.status === 'playing');
    });
    return {
      myTurn,
      /** ids of the cards the person may play now */
      legal: computed(() => {
        const g = store.game();
        return g && myTurn() ? legalCards(g.hands[ME], g.trick, g.trump as TrumpMode).map(cardId) : [];
      }),
      /** the person chooses trump (or pushes) */
      myChoice: computed(() => {
        const g = store.game();
        return !!g && g.phase === 'trump' && trumpChooser(g) === ME && !store.sent();
      }),
      canPush: computed(() => {
        const g = store.game();
        return !!g && g.phase === 'trump' && !g.pushed && g.announcer === ME && !store.sent();
      }),
      /** only the host starts the next hand, and only while the guest is there (or replaced) */
      canNextHand: computed(() => {
        const l = store.live();
        return !l || (l.role === 'host' && (l.seat2Computer || l.partner === 'here'));
      }),
      /** host: waiting for the invited partner to answer */
      waiting: computed(() => store.live()?.role === 'host' && store.live()?.status === 'invited'),
      /** guest: the host is gone, or ended the game */
      aborted: computed(() => isGuest() && store.live()?.status === 'aborted'),
      totals: computed(() => { const g = store.game(); return g ? schieberTotals(g) : { a: 0, b: 0 }; }),
      running: computed(() => { const g = store.game(); return g ? currentHandResult(g) : null; }),
      /** the completed hands of the running Partie, each with its trump, trump side and (multiplied) points */
      handScores: computed(() => { const g = store.game(); return g ? schieberHandScores(g) : []; }),
    };
  }),
  withComputed(store => {
    return {
      /** points (multiplied) of the last completed hand, per side */
      lastHand: computed(() => {
        const h = store.handScores().at(-1);
        return h ? { ...h.points, match: h.matchSide } : null;
      }),
    };
  }),

  withMethods(store => {
    const rt = () => store._rt.value;
    const liveKey = () => jassUserKey(SCHIEBER_LIVE_KEY, store._uid.value);

    function patchLive(p: Partial<SchieberLive>): void {
      const l = store.live();
      if (l) patchState(store, { live: { ...l, ...p } });
    }

    function persist(): void {
      const uid = store._uid.value;
      if (!uid || !store._browser) return;
      const flag: JassStorageFlag = { ok: true };
      const l = store.live();
      const g = store.game();
      if (!l) {
        writeStored(jassUserKey(SCHIEBER_GAME_KEY, uid), { game: g, savedAt: store.savedAt() }, flag);
      } else if (l.role === 'guest') {
        const rec: StoredLive = { tableId: l.tableId, role: 'guest', savedAt: store.savedAt() };
        writeStored(liveKey(), rec, flag);
      } else if (rt().started && g) {
        const rec: StoredLive = { tableId: l.tableId, role: 'host', game: g, savedAt: store.savedAt(), seat2Computer: l.seat2Computer };
        writeStored(liveKey(), rec, flag);
      }
      if (!flag.ok) patchState(store, { storageOk: false });
    }

    function logGame(action: 'start' | 'finish'): void {
      store._activityService.logGame('schieber', action, store.appStore.currentUser);
    }

    function myAvatar(): AvatarInfo {
      const user = store.appStore.currentUser();
      return (user && getAvatarInfoForCurrentUser(user)) || newAvatarInfo('', store.i18n.you(), '', 'person', '', '', '');
    }

    function myName(): string {
      const a = myAvatar();
      return [a.name1, a.name2].filter(Boolean).join(' ') || store.i18n.you();
    }

    function computerName(n: number): string {
      return fill(store.i18n.computer(), { n });
    }

    const nameAvatar = (name: string): AvatarInfo => newAvatarInfo('', name, '', 'person', '', '', '');

    /** Puts the finished game into the Jasstafel history, once. A guest saves only a game it played to the end. */
    function saveFinished(): void {
      const g = store.game();
      const uid = store._uid.value;
      const l = store.live();
      if (!g || g.phase !== 'gameDone' || store.savedAt() || !uid) return;
      if (l?.role === 'guest' && (l.status !== 'finished' || l.guestReplaced)) return;
      // players and results in real seat order: the host at 0, the guest at 2
      const partner = nameAvatar(l?.partnerName ?? '');
      const players: JassPlayer[] = !l
        ? [{ avatar: myAvatar() }, ...[1, 2, 3].map(n => ({ avatar: nameAvatar(computerName(n)) }))]
        : l.role === 'host'
          ? [{ avatar: myAvatar() }, { avatar: nameAvatar(computerName(1)) }, { avatar: partner }, { avatar: nameAvatar(computerName(3)) }]
          : [{ avatar: partner }, { avatar: nameAvatar(computerName(1)) }, { avatar: myAvatar() }, { avatar: nameAvatar(computerName(3)) }];
      const real = l?.role === 'guest' ? rotateState(g, 2) : g;
      const now = getTodayStr(DateFormat.StoreDateTime);
      const ok = prependToJassArchive(uid, toJassGame(real.id, players, real.results, real.startedAt, now, rulesOf(real).target));
      patchState(store, { savedAt: now, storageOk: store.storageOk() && ok });
      logGame('finish');
    }

    function cancelComputer(): void {
      clearTimeout(store._timer.handle);
      store._timer.handle = undefined;
      store._timer.generation++;
    }

    /** Applies `action` to the game on this device (solo or host); false when the rules refuse it. */
    function act(action: SchieberAction): boolean {
      const g = store.game();
      if (!g) return false;
      try {
        patchState(store, { game: apply(g, action) });
      } catch (e) {
        if (e instanceof SchieberRuleError) return false; // a stale tap: the state did not change
        throw e;
      }
      saveFinished();
      persist();
      publishLive();
      maybeComputer();
      return true;
    }

    /** Schedules the next computer action, if a computer seat is to act on this device. */
    function maybeComputer(): void {
      const g = store.game();
      const l = store.live();
      if (!g || !store._browser) return;
      if (l && (l.role === 'guest' || !rt().started)) return;
      let seat: Seat | null = null;
      if (g.phase === 'trump' && trumpChooser(g) !== ME) seat = trumpChooser(g);
      if (g.phase === 'play' && g.turn !== ME) seat = g.turn;
      if (seat === null || (seat === GUEST_SEAT && l && !l.seat2Computer)) return;
      clearTimeout(store._timer.handle);
      const generation = ++store._timer.generation;
      const s = seat;
      store._timer.handle = setTimeout(() => {
        if (generation !== store._timer.generation) return;
        const now = store.game();
        if (!now) return;
        const view = viewFor(now, s);
        act(now.phase === 'trump' ? computerTrump(view) : { type: 'playCard', seat: s, card: computerCard(view) });
      }, COMPUTER_DELAY_MS);
    }

    function newGame(): void {
      cancelComputer();
      patchState(store, {
        game: createSchieber(randomSeed(), { now: getTodayStr(DateFormat.StoreDateTime), rules: store.rules() }),
        savedAt: null,
      });
      persist();
      logGame('start');
      maybeComputer();
    }

    function loadSolo(): void {
      const flag: JassStorageFlag = { ok: true };
      const raw = readStored<{ game?: unknown; savedAt?: unknown }>(jassUserKey(SCHIEBER_GAME_KEY, store._uid.value), flag);
      if (!flag.ok) patchState(store, { storageOk: false });
      if (raw && isSchieberState(raw.game)) {
        patchState(store, { game: raw.game, savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : null });
        saveFinished();
        maybeComputer();
      } else {
        newGame();
      }
    }

    // ---- live: both roles ---------------------------------------------------------------------------------------

    /** Stops the live game's subscriptions and timers on this device; the stored record stays. */
    function stopLive(): void {
      const r = rt();
      r.subs.forEach(s => s.unsubscribe());
      clearInterval(r.beat);
      clearInterval(r.clock);
      store._rt.value = newRuntime();
      hostGuestKey.value = '';
    }

    /** Leaves live mode on this device and goes back to the solo game. */
    function endLive(note: SchieberLiveNote | null = null): void {
      const name = store.live()?.partnerName ?? '';
      stopLive();
      cancelComputer();
      const flag: JassStorageFlag = { ok: true };
      writeStored(liveKey(), null, flag);
      patchState(store, { live: null, sent: false, liveNote: note ? { key: note, name } : null });
      loadSolo();
    }

    /** Starts the heartbeat, the presence clock and the table subscription for `tableId`. */
    function runLive(tableId: string, role: 'host' | 'guest'): void {
      const r = rt();
      r.lastSeenMs = Date.now();
      r.lastTickMs = r.lastSeenMs;
      r.subs.push(store._tableService.watch(tableId).subscribe(t => onTable(t)));
      // the counter is this device's clock: any change counts, and a reload never repeats a value
      const beat = () => void store._tableService.beat(tableId, role, Date.now());
      beat();
      r.beat = setInterval(beat, HEARTBEAT_MS);
      r.clock = setInterval(onClock, 1000);
    }

    function onTable(t: SchieberTableModel | undefined): void {
      const l = store.live();
      if (!l) return;
      const r = rt();
      if (!t) {
        // deleted, expired, or (for a moment, e.g. App Check on resume) not readable: the listener re-attaches
        if (l.role === 'host' && l.status === 'invited') endLive('partner_declined');
        else if (l.role === 'guest' && l.status === 'finished') stopLive(); // the host closed the finished table
        else if (r.goneSinceMs === null) r.goneSinceMs = Date.now(); // onClock ends the game after the grace period
        return;
      }
      r.goneSinceMs = null;
      const beat = l.role === 'host' ? t.heartbeat?.guest : t.heartbeat?.host;
      if (beat !== r.lastBeat) { r.lastBeat = beat; r.lastSeenMs = Date.now(); }
      if (l.role === 'host') onHostTable(t, l);
      else onGuestTable(t, l);
    }

    /** Every second: how present the partner is, and what follows from it. */
    function onClock(): void {
      const l = store.live();
      if (!l) return;
      const r = rt();
      const now = Date.now();
      if (isClockGap(r.lastTickMs, now)) {
        // the device slept: the partner's heartbeat is still on its way, so presence starts afresh
        r.lastTickMs = r.lastSeenMs = now;
        if (r.goneSinceMs !== null) r.goneSinceMs = now;
        return;
      }
      r.lastTickMs = now;
      if (l.role === 'host' && l.status === 'invited' && r.invitedAt && !isFreshInvite(r.invitedAt, now)) {
        // nobody answered: the invitation is withdrawn (TTL deletes it only within a day)
        void store._tableService.remove(l.tableId, hostGuestKey.value);
        endLive('no_answer');
        return;
      }
      if (tableGoneTooLong(r.goneSinceMs, now)) {
        if (l.role === 'host') endLive();
        else { stopLive(); patchLive({ status: 'aborted' }); }
        return;
      }
      if (l.status !== 'playing') return;
      const partner = presenceOf(r.lastSeenMs, now);
      if (partner !== l.partner) patchLive({ partner });
      if (partner !== 'lost') return;
      if (l.role === 'host' && !l.seat2Computer) replaceGuest('partner_replaced');
      if (l.role === 'guest') {
        void store._tableService.setStatus(l.tableId, 'aborted');
        stopLive();
        patchLive({ status: 'aborted' });
      }
    }

    // ---- live: host -----------------------------------------------------------------------------------------------

    /** Mirrors the game into the table (and the guest's hand when a new one was dealt); writes go out in order. */
    function publishLive(extra: Record<string, unknown> = {}): void {
      const l = store.live();
      const g = store.game();
      const r = rt();
      if (!l || l.role !== 'host' || !r.started || !g) return;
      const fields: Record<string, unknown> = { ...extra };
      const clears = r.clearPending;
      if (clears) { fields['pendingAction'] = null; r.clearPending = false; }
      if (g.phase === 'gameDone' && l.status !== 'finished' && l.status !== 'aborted') {
        fields['status'] = 'finished';
        patchLive({ status: 'finished' });
      }
      // the hand goes out once per deal, and only once the guest's key is known from the table
      const guestKey = hostGuestKey.value;
      const writeHand = !!guestKey && g.handNo !== r.lastHandNo;
      if (writeHand) r.lastHandNo = g.handNo;
      // a hand played slowly: its TTL is pushed on halfway, as the table's is with every publish
      const now = Date.now();
      const touchHand = !writeHand && !!guestKey && r.lastHandNo === g.handNo && handTtlDue(r.handTtlMs, now);
      if (writeHand || touchHand) r.handTtlMs = now;
      const pub = toPublicState(g);
      const hand = g.hands[GUEST_SEAT];
      const handNo = g.handNo;
      r.inflight++;
      r.queue = r.queue.then(async () => {
        if (writeHand && !(await store._tableService.writeHand(l.tableId, guestKey, hand, handNo))) {
          if (r.lastHandNo === handNo) r.lastHandNo = -1; // retried with the next publish
        }
        if (touchHand && !(await store._tableService.touchHand(l.tableId, guestKey))) r.handTtlMs = 0;
        // a failed publish leaves the guest's move on the table: clear it with the next one
        if (!(await store._tableService.publish(l.tableId, pub, fields)) && clears) r.clearPending = true;
      }).catch(e => console.error('SchieberStore.publishLive', e)).finally(() => r.inflight--);
    }

    /** host: the guest's personKey, known from the table */
    const hostGuestKey = { value: '' };

    function replaceGuest(note: SchieberLiveNote): void {
      patchLive({ seat2Computer: true, guestReplaced: true });
      patchState(store, { liveNote: { key: note, name: store.live()?.partnerName ?? '' } });
      persist(); // a reload keeps the computer on the seat
      publishLive({ guestReplaced: true });
      maybeComputer();
    }

    function startHostGame(): void {
      const r = rt();
      r.started = true;
      r.lastHandNo = -1;
      cancelComputer();
      patchState(store, { game: createSchieber(randomSeed(), { now: getTodayStr(DateFormat.StoreDateTime), rules: store.rules() }), savedAt: null });
      patchLive({ status: 'playing' });
      persist();
      publishLive();
      logGame('start');
      maybeComputer();
    }

    function onHostTable(t: SchieberTableModel, l: SchieberLive): void {
      const r = rt();
      const keyArrived = !hostGuestKey.value && !!t.guestPersonKey;
      hostGuestKey.value = t.guestPersonKey;
      // after a reload the hand could not go out before the guest's key was known
      if (keyArrived && r.started && t.status === 'playing') publishLive();
      if (t.status === 'invited') r.invitedAt = t.createdAt;
      if (l.partnerName !== t.guestName) patchLive({ partnerName: t.guestName });
      // after a reload: the table remembers that the guest was replaced
      if (t.guestReplaced && !l.guestReplaced) patchLive({ guestReplaced: true });
      if (t.status === 'declined') {
        void store._tableService.remove(t.okey, t.guestPersonKey);
        endLive('partner_declined');
        return;
      }
      if (t.status === 'playing' && !rt().started) { startHostGame(); return; }
      if (t.status === 'aborted' && l.status === 'playing') {
        patchLive({ status: 'aborted' });
        if (!l.seat2Computer) replaceGuest('partner_left');
        return;
      }
      const p = t.pendingAction;
      // the publish that should have cleared this move failed: retry once nothing is on its way
      if (p && p.id === r.lastPendingId && r.clearPending && r.inflight === 0) { publishLive(); return; }
      if (p && p.id !== rt().lastPendingId) {
        rt().lastPendingId = p.id;
        rt().clearPending = true;
        // checked and rebuilt: the guest's device wrote it, and only the guest's own moves count
        const a = guestAction(p.action);
        const fromGuest = !!a && !store.live()?.seat2Computer && store.live()?.status === 'playing';
        if (!a || !fromGuest || !act(a)) publishLive();
      }
    }

    // ---- live: guest ----------------------------------------------------------------------------------------------

    /** The guest's game: the table's public state with the guest's own cards, rotated so the guest is seat 0. */
    function rebuildGuest(): void {
      const { pub, hand } = rt();
      if (!pub || !hand || hand.handNo !== pub.handNo) return;
      const mine = sortHand(cardsLeft(hand.cards as Card[], pub.played, GUEST_SEAT), pub.trump);
      patchState(store, { game: rotateState(guestState(pub, mine, GUEST_SEAT), 2) });
    }

    function onGuestTable(t: SchieberTableModel, l: SchieberLive): void {
      // the host's computer took the guest's seat while it was away: this game is not saved here
      if (t.guestReplaced && !l.guestReplaced) patchState(store, { liveNote: { key: 'you_replaced', name: t.hostName } });
      if (l.partnerName !== t.hostName || l.status !== t.status || l.guestReplaced !== t.guestReplaced) {
        patchLive({ partnerName: t.hostName, status: t.status, guestReplaced: !!t.guestReplaced });
      }
      if (isSchieberPublicState(t.state)) rt().pub = t.state;
      if (!t.pendingAction) patchState(store, { sent: false });
      rebuildGuest();
      if (t.status === 'finished') { saveFinished(); persist(); }
    }

    function joinTable(tableId: string, savedAt: string | null = null): void {
      if (!tableId || store.live()?.tableId === tableId) return;
      if (store.live()) stopLive();
      cancelComputer();
      const personKey = store.appStore.currentUser()?.personKey ?? '';
      patchState(store, {
        live: { tableId, role: 'guest', partnerName: '', status: 'invited', partner: 'here', guestReplaced: false, seat2Computer: false },
        game: null, savedAt, sent: false, liveNote: null,
      });
      persist();
      const r = rt();
      r.subs.push(store._tableService.watchHand(tableId, personKey).subscribe(h => { r.hand = h ?? null; rebuildGuest(); }));
      // accepting: the invitation turns into a game; the host's device deals once it sees `playing`
      r.subs.push(store._tableService.watch(tableId).pipe(filter(t => !!t), take(1)).subscribe(t => {
        if (t?.status === 'invited') void store._tableService.setStatus(tableId, 'playing');
      }));
      runLive(tableId, 'guest');
    }

    /** Guest: sends a move (in real seats) to the host. */
    function submit(action: SchieberAction): void {
      const l = store.live();
      if (!l || l.status !== 'playing') return;
      patchState(store, { sent: true });
      void store._tableService.submit(l.tableId, action).then(ok => { if (!ok) patchState(store, { sent: false }); });
    }

    /** Ends the live game on this device: the host deletes the table, the guest leaves it. Back to the solo game. */
    async function cancelLive(): Promise<void> {
      const l = store.live();
      if (!l) return;
      if (l.role === 'host') {
        const queue = rt().queue;
        const guestKey = hostGuestKey.value;
        stopLive();
        await queue;
        await store._tableService.remove(l.tableId, guestKey);
      } else if (l.status === 'playing') {
        await store._tableService.setStatus(l.tableId, 'aborted');
      }
      endLive();
    }

    return {
      /**
       * Loads the game of `uid` (the signed-in user): a live game it is part of, else the solo game. With `tableId`
       * (an accepted invitation) it takes the guest's seat at that table instead.
       */
      load(uid: string, tableId?: string | null): void {
        if (!uid) return;
        if (store._browser) patchState(store, { deck: readCardDeck(), rules: readSchieberRules() });
        if (uid === store._uid.value) {
          if (tableId) joinTable(tableId); // an invitation accepted while the page is open
          return;
        }
        cancelComputer();
        // another user signed in: the previous user's live game stops on this device (its record stays theirs)
        if (store.live()) {
          stopLive();
          patchState(store, { live: null, game: null, savedAt: null, sent: false, liveNote: null });
        }
        store._uid.value = uid;
        // an accepted invitation: straight to the guest's seat, without loading (or starting) a solo game first
        if (tableId) {
          joinTable(tableId);
          return;
        }
        const flag: JassStorageFlag = { ok: true };
        const rec = readStored<unknown>(liveKey(), flag);
        if (isStoredLive(rec)) {
          if (rec.role === 'guest') {
            joinTable(rec.tableId, rec.savedAt);
            return;
          }
          patchState(store, {
            game: rec.game, savedAt: rec.savedAt,
            live: {
              tableId: rec.tableId, role: 'host', partnerName: '', status: 'playing', partner: 'here', guestReplaced: false,
              seat2Computer: rec.seat2Computer ?? false,
            },
          });
          rt().started = true;
          runLive(rec.tableId, 'host');
          publishLive();
          maybeComputer();
          return;
        }
        loadSolo();
      },
      newGame,
      /** «Neue Partie» while a game runs: it is not saved, so the person confirms first. */
      async restart(): Promise<void> {
        if (store.game()?.phase !== 'gameDone' && !(await store._alertService.confirm(store.i18n.new_game_confirm(), true))) return;
        newGame();
      },
      play(card: Card): void {
        if (!store.myTurn()) return;
        if (store.live()?.role === 'guest') submit({ type: 'playCard', seat: GUEST_SEAT, card });
        else act({ type: 'playCard', seat: ME, card });
      },
      chooseTrump(trump: TrumpMode): void {
        if (!store.myChoice()) return;
        if (store.live()?.role === 'guest') submit({ type: 'chooseTrump', seat: GUEST_SEAT, trump });
        else act({ type: 'chooseTrump', seat: ME, trump });
      },
      push(): void {
        if (!store.canPush()) return;
        if (store.live()?.role === 'guest') submit({ type: 'push', seat: GUEST_SEAT });
        else act({ type: 'push', seat: ME });
      },
      nextHand(): void {
        if (!store.canNextHand()) return;
        const l = store.live();
        // the guest is back: it gets its seat again with the new hand (the table flag stays, so it does not save)
        if (l?.seat2Computer && l.status === 'playing' && l.partner === 'here') patchLive({ seat2Computer: false });
        act({ type: 'nextHand' });
      },

      /** Host: picks a member and invites them; while they answer, the page waits. */
      async invite(): Promise<void> {
        const tenantId = store.appStore.tenantId();
        const me = store.appStore.currentUser();
        if (!me?.personKey || store.live()) return;
        const person = await store._modelSelectService.selectPerson(DEFAULT_TAGS, { accountsFirst: tenantId, excludeKeys: [me.personKey] });
        if (!person?.okey) return;
        const name = `${person.firstName} ${person.lastName}`.trim();
        if (!(person.accountTenants ?? []).includes(tenantId)) {
          patchState(store, { liveNote: { key: 'no_account', name } });
          return;
        }
        const tableId = await store._tableService.invite(tenantId, { personKey: me.personKey, name: myName() }, { personKey: person.okey, name });
        if (!tableId) {
          patchState(store, { liveNote: { key: 'invite_failed', name } });
          return;
        }
        cancelComputer();
        patchState(store, {
          live: { tableId, role: 'host', partnerName: name, status: 'invited', partner: 'here', guestReplaced: false, seat2Computer: false },
          liveNote: null,
        });
        runLive(tableId, 'host');
      },

      /** Guest: takes the seat at `tableId` (the invitation was accepted). */
      joinTable: (tableId: string) => joinTable(tableId),

      cancelLive,

      /** «Spiel verlassen»: a game not finished is not saved, so the person confirms first. */
      async leave(): Promise<void> {
        const l = store.live();
        if (!l) return;
        const done = store.game()?.phase === 'gameDone' || l.status !== 'playing';
        if (!done && !(await store._alertService.confirm(store.i18n.leave_confirm(), true))) return;
        await cancelLive();
      },

      /** Switches the card faces; the choice is kept on this device. */
      setDeck(deck: CardDeck): void {
        patchState(store, { deck });
        if (store._browser) writeCardDeck(deck);
      },

      /**
       * New rules for the next Partie, kept on this device. A solo game nobody has played in yet
       * (no trump chosen, no hand done) starts over with them right away.
       */
      setRules(rules: SchieberRules): void {
        if (sameRules(rules, store.rules())) return;
        patchState(store, { rules });
        if (store._browser) writeSchieberRules(rules);
        const g = store.game();
        if (!store.live() && g && g.phase === 'trump' && !g.pushed && g.results.length === 0) newGame();
      },

      dismissNote(): void {
        patchState(store, { liveNote: null });
      },

      /** Stops pending computer moves and the live game's timers (page destroyed). */
      stop(): void {
        cancelComputer();
        stopLive();
      },

      /** The display names in seat order, as this device sees the table. */
      names(): string[] {
        const l = store.live();
        const me = myAvatar().name1 || store.i18n.you();
        if (!l) return [me, computerName(1), computerName(2), computerName(3)];
        if (l.role === 'host') return [me, computerName(1), l.partnerName, computerName(3)];
        return [me, computerName(3), l.partnerName, computerName(1)];
      },
    };
  }),
);
