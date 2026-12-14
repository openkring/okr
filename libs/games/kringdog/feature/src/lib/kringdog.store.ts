import { PLATFORM_ID, computed, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { ActionSheetController, ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Subscription } from 'rxjs';

import { DEFAULT_TAGS } from '@okr/shared-constants';
import { KringDogTableService } from '@okr/games-kringdog-data-access';
import { openKringDogRules } from '@okr/games-kringdog-ui';
import {
  BeatsSeen,
  Card,
  HEARTBEAT_MS,
  KRINGDOG_COMPUTER_DELAY_MS,
  KRINGDOG_I18N_KEYS,
  KRINGDOG_SETTINGS_KEY,
  KringDogAction,
  KringDogI18n,
  KringDogPublicState,
  KringDogState,
  KringDogStoredLive,
  LiveMode,
  LivePerson,
  LiveSeat,
  MarbleRef,
  Move,
  Presence,
  Rank,
  Seat,
  allAccepted,
  apply,
  applyMove,
  beatsSeen,
  buildSeats,
  chooseAction,
  computerSeatToAct,
  computerSeats,
  firstLegalAction,
  guestKeysOf,
  guestSeats,
  guestState,
  handSignature,
  handsTtlDue,
  handsToWrite,
  hostAccepts,
  isClockGap,
  isKringDogPublicState,
  isLegal,
  legalPlays,
  mayDeclareHostLost,
  newGame,
  partnerOf,
  pickMove,
  presenceBySeat,
  readGame,
  readLive,
  readStored,
  reseat,
  sameRef,
  seatsBack,
  seatsLost,
  sentMoveAnswered,
  sevenNextParts,
  tableGoneTooLong,
  toPublicState,
  writeGame,
  writeLive,
  writeStored,
} from '@okr/games-kringdog-util';
import { KringDogHandDoc, KringDogTableModel, KringDogTableStatus } from '@okr/shared-models';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';
import { fill, getAvatarInfoForCurrentUser } from '@okr/shared-util-core';

export type KringDogMode = 'solo' | LiveMode;
const MODES: readonly KringDogMode[] = ['solo', 'with', 'against', 'four'];

export type KringDogSplitPart = Extract<Move, { kind: 'split' }>['parts'][number];

/** One button of the move chooser: the rank a Joker stands for, a whole move, or the next part of a 7. */
export type KringDogOption =
  | { kind: 'rank'; as: Rank }
  | { kind: 'move'; move: Move }
  | { kind: 'part'; part: KringDogSplitPart };

/** A live game this device takes part in (spec 1.227 «Live play»). */
export type KringDogLive = {
  tableId: string;
  role: 'host' | 'guest';
  mode: LiveMode;
  status: KringDogTableStatus;
  /** the four seats, as the host placed them (with the guests' answers while invited) */
  seats: LiveSeat[];
  /** guest seats the computer plays after a dropout */
  replaced: Seat[];
  /** presence per real seat: null for this device's own seat and for the computers */
  presence: (Presence | null)[];
  /** when the invitation was (re)sent: the answers expire after INVITE_TTL_MS */
  invitedAt: string;
};

/** A note above the game, dismissed with a tap. */
export type KringDogLiveNote = 'no_account' | 'invite_failed' | 'live_not_invited' | 'live_gone';

export type KringDogStoreState = {
  game: KringDogState | null;
  mode: KringDogMode;
  /** the person's real seat (0 in solo and for the host) */
  mySeat: Seat;
  /** the signed-in user this store is loaded for ('' until then) */
  userId: string;
  live: KringDogLive | null;
  liveNote: { key: KringDogLiveNote; name: string } | null;
  /** guest: a move was sent and the host has not answered yet */
  sent: boolean;
  /** ticks every second while the invitation is open, for the answers that expire */
  nowMs: number;
  /** the card tapped in the hand, while its move is being chosen */
  selectedCardId: number | null;
  /** Joker: the rank it stands for, once chosen */
  jokerAs: Rank | null;
  /** marbles tapped so far for the selected card (a Jack swap may need two) */
  picked: MarbleRef[];
  /** 7: the parts chosen so far, and the marble whose step count is being asked */
  sevenParts: KringDogSplitPart[];
  sevenMarble: MarbleRef | null;
};

const SEVEN = 7;
const SEATS: Seat[] = [0, 1, 2, 3];
const SOLO_COMPUTERS: Seat[] = [1, 2, 3];
const NO_PRESENCE: (Presence | null)[] = [null, null, null, null];
const randomSeed = () => Math.floor(Math.random() * 2 ** 31);
const sumSteps = (parts: KringDogSplitPart[]) => parts.reduce((s, p) => s + p.steps, 0);
const nowIso = () => new Date().toISOString();

const NO_SELECTION = { selectedCardId: null, jokerAs: null, picked: [], sevenParts: [], sevenMarble: null } satisfies Partial<KringDogStoreState>;

function readMode(): KringDogMode {
  const raw = readStored(KRINGDOG_SETTINGS_KEY);
  const mode = typeof raw === 'object' && raw !== null ? (raw as { mode?: unknown }).mode : undefined;
  return MODES.find(m => m === mode) ?? 'solo';
}

/** Remembers the chosen mode; storage unavailable: the choice is simply not remembered. */
function writeMode(mode: KringDogMode): void {
  writeStored(KRINGDOG_SETTINGS_KEY, { mode });
}

/** Everything a live game runs on that is not state: subscriptions, timers, what was last seen and written. */
type LiveRuntime = {
  subs: Subscription[];
  beat: ReturnType<typeof setInterval> | undefined;
  clock: ReturnType<typeof setInterval> | undefined;
  /** local time this device started watching (a person not seen yet counts from here) */
  sinceMs: number;
  seen: BeatsSeen;
  lastTickMs: number;
  /** local time the table first read as missing (null: it is there) */
  goneSinceMs: number | null;
  /** host: hand signature last written per guest seat */
  written: Map<Seat, string>;
  /** host: local time each written hand's TTL was last pushed on */
  handTtl: Map<Seat, number>;
  /** host: the last publish failed; the heartbeat retries it */
  publishFailed: boolean;
  /** the freshness stream (`serverConfirmed$`); subscribed again from the heartbeat once it ended */
  freshness: Subscription | null;
  /** local time of the last server-confirmed table snapshot (null: none yet) */
  lastServerMs: number | null;
  /** the table was readable at least once (else a missing table means: not invited) */
  tableSeen: boolean;
  /** guest: this device took part in the table before (its stored record): a missing table is gone, not foreign */
  known: boolean;
  /** host: id of the last action taken per guest seat */
  lastIds: Map<Seat, string>;
  /** host: the actions are watched (once the game started) */
  watching: boolean;
  /** host: writes go out one after another, in order */
  queue: Promise<unknown>;
  /** guest: the last public state and dealt hand, what was last shown, and the table's `updatedAt` */
  pub: KringDogPublicState | null;
  hand: KringDogHandDoc | null;
  shown: string;
  updatedAt: string;
  /** guest: the public state when the move was sent, and the move's id (see `sentMoveAnswered`) */
  sentPub: KringDogPublicState | null;
  sentId: string;
  /** guest: the sent move was seen in `actions/{personKey}`; once it is gone, the host answered it */
  sentSeen: boolean;
  answered: boolean;
};

const newRuntime = (): LiveRuntime => ({
  subs: [], beat: undefined, clock: undefined, sinceMs: 0, seen: {}, lastTickMs: 0, goneSinceMs: null,
  written: new Map(), handTtl: new Map(), publishFailed: false, freshness: null, lastServerMs: null, tableSeen: false, known: false, lastIds: new Map(), watching: false, queue: Promise.resolve(),
  pub: null, hand: null, shown: '', updatedAt: '', sentPub: null, sentId: '', sentSeen: false, answered: false,
});

/**
 * One game of KringDog on this device.
 *
 * Solo: the person (seat 0) and a computer partner (seat 2) against two computers. The game is kept per user in
 * localStorage (`kringdog.game.<uid>`) after every change, so a reload continues where it stopped.
 *
 * Live (spec 1.227): the host (seat 0) picks the mode and the members; the table starts once every guest said yes.
 * The host's device runs the game: it keeps the full state (localStorage `kringdog.live.<uid>`, with the table id),
 * plays the computer seats and the replaced guests, takes each guest's move from `actions/{personKey}` (checked by
 * `hostAccepts`), then writes the changed guest hands, publishes the public state and clears the move. A guest
 * shows `guestState` of the table and its own hand with the board turned to its seat (`bottomSeat`), and sends
 * its moves in real seats. Heartbeats as in Schieber: a lost guest is replaced by the computer and gets the seat
 * back at the start of a round; a lost host ends the game for everyone. While a live game runs, the page keeps
 * `?table=<id>` in the URL: a reload resumes it, and the invitation toast stays quiet (it checks that URL).
 *
 * Computer seats act one at a time, `KRINGDOG_COMPUTER_DELAY_MS` after the state they act on; a scheduled action is
 * dropped once the game has moved on, and `stop()` ends all of it for good.
 *
 * Choosing a move: a card tap plays at once when the card allows exactly one move. Otherwise the marbles its moves
 * name light up and each marble tap narrows (`pickMove`); moves the marbles cannot tell apart go to the chooser. A
 * Joker first asks for its rank, a 7 is built part by part (`sevenNextParts`).
 *
 * Provide it on the page; it is deliberately not rooted.
 */
export const KringDogStore = signalStore(
  withState<KringDogStoreState>({
    game: null, mode: 'solo', mySeat: 0, userId: '', live: null, liveNote: null, sent: false, nowMs: 0, ...NO_SELECTION,
  }),

  withProps(() => ({
    _browser: isPlatformBrowser(inject(PLATFORM_ID)),
    appStore: inject(AppStore),
    _alertService: inject(AlertService),
    _modalController: inject(ModalController),
    _actionSheetController: inject(ActionSheetController),
    _modelSelectService: inject(ModelSelectService),
    _tableService: inject(KringDogTableService),
    i18n: inject(I18nService).translateAll(KRINGDOG_I18N_KEYS) as KringDogI18n,
    _uid: { value: '' },
    _timer: { handle: undefined as ReturnType<typeof setTimeout> | undefined, generation: 0, stopped: false },
    _rt: { value: newRuntime() },
    /** a «switch table?» question is open */
    _switching: { value: false },
  })),

  withComputed(store => {
    /** guest: the computer plays this device's seat right now */
    const replacedMe = computed(() => {
      const l = store.live();
      return !!l && l.role === 'guest' && l.replaced.includes(store.mySeat());
    });
    /** the person may act now: always in solo; live only while playing, and a guest not while its move is on the way */
    const canAct = computed(() => {
      const l = store.live();
      if (!l) return true;
      if (l.status !== 'playing') return false;
      return l.role === 'host' || (!store.sent() && !replacedMe());
    });
    const myTurn = computed(() => {
      const g = store.game();
      return !!g && canAct() && g.phase === 'play' && g.turn === store.mySeat();
    });
    const plays = computed(() => {
      const g = store.game();
      return g && myTurn() ? legalPlays(g, store.mySeat()) : [];
    });
    const mustGive = computed(() => {
      const g = store.game();
      return !!g && canAct() && g.phase === 'exchange' && g.given[store.mySeat()] === null;
    });
    const selectedCard = computed(() => store.game()?.hands[store.mySeat()].find(c => c.id === store.selectedCardId()) ?? null);
    /** the plays of the selected card: one, or one per rank for a Joker */
    const cardPlays = computed(() => plays().filter(p => p.cardId === store.selectedCardId()));
    const activeAs = computed((): Rank | null => {
      const cp = cardPlays();
      if (cp.length === 0) return null;
      if (cp.length === 1) return cp[0].as;
      return store.jokerAs();
    });
    const activeMoves = computed(() => cardPlays().find(p => p.as === activeAs())?.moves ?? []);
    const isSeven = computed(() => activeAs() === '7' && activeMoves().length > 1);
    const pick = computed(() => (activeAs() && !isSeven() ? pickMove(activeMoves(), store.picked()) : null));
    const sevenOptions = computed(() => {
      const g = store.game();
      return g && isSeven() ? sevenNextParts(store.mySeat(), g.marbles, store.sevenParts()) : [];
    });

    return {
      replacedMe,
      myTurn,
      plays,
      mustGive,
      selectedCard,
      cardPlays,
      activeAs,
      activeMoves,
      isSeven,
      pick,
      sevenOptions,
      /** host: the invitation is open, the page shows the answers */
      waiting: computed(() => store.live()?.role === 'host' && store.live()?.status === 'invited'),
      /** the live game ended without a winner (host lost, or this device lost by the others) */
      aborted: computed(() => store.live()?.status === 'aborted'),
      /** the person has no legal move: only «Karten abwerfen» is left */
      canDiscard: computed(() => myTurn() && plays().length === 0),
      /** card ids the person may tap now: any card in the exchange, else the cards with a legal move */
      playable: computed(() => {
        const g = store.game();
        if (!g) return [];
        if (mustGive()) return g.hands[store.mySeat()].map(c => c.id);
        return [...new Set(plays().map(p => p.cardId))];
      }),
      /** steps of the 7 still to use */
      sevenLeft: computed(() => SEVEN - sumSteps(store.sevenParts())),
      /** the board as shown: with the parts of a 7 chosen so far already moved */
      shownMarbles: computed(() => {
        const g = store.game();
        if (!g) return [];
        const parts = store.sevenParts();
        return parts.length ? applyMove(g.marbles, { kind: 'split', parts }) : g.marbles;
      }),
      selectable: computed((): MarbleRef[] => {
        if (isSeven()) {
          if (store.sevenMarble()) return [];
          const refs: MarbleRef[] = [];
          for (const o of sevenOptions()) if (!refs.some(r => sameRef(r, o.marble))) refs.push(o.marble);
          return refs;
        }
        return pick()?.selectable ?? [];
      }),
      /** what the chooser offers now (empty: no chooser) */
      options: computed((): KringDogOption[] => {
        if (store.selectedCardId() === null) return [];
        if (cardPlays().length > 1 && !activeAs()) return cardPlays().map(p => ({ kind: 'rank', as: p.as }));
        if (isSeven()) {
          const m = store.sevenMarble();
          return m ? sevenOptions().filter(o => sameRef(o.marble, m)).map(part => ({ kind: 'part', part })) : [];
        }
        return (pick()?.choices ?? []).map(move => ({ kind: 'move', move }));
      }),
      /** «zurück» undoes the last step of choosing (a 7 part, a marble tap, the Joker's rank) */
      canUndo: computed(() =>
        !!store.sevenMarble() || store.sevenParts().length > 0 || store.picked().length > 0 || (cardPlays().length > 1 && !!store.jokerAs())),
      /**
       * Display names in real seat order: the person's first name, the others' names; a computer is «Computer n»
       * with n = seat + 1 (as the board's «Spieler n»), the partner is marked «Partner».
       */
      seatNames: computed(() => {
        const i = store.i18n;
        const user = store.appStore.currentUser();
        const me = (user && getAvatarInfoForCurrentUser(user)?.name1) || i.you();
        const mySeat = store.mySeat();
        const seats = store.live()?.seats;
        return SEATS.map(s => {
          if (s === mySeat) return me;
          const seat = seats?.[s];
          const isPartner = s === partnerOf(mySeat);
          if (!seat || seat.kind === 'computer') return isPartner ? i.partner() : fill(i.computer_n(), { n: s + 1 });
          const name = seat.name || fill(i.seat_n(), { n: s + 1 });
          return isPartner ? fill(i.partner_name(), { name }) : name;
        });
      }),
    };
  }),

  withMethods(store => {
    const rt = () => store._rt.value;
    const myPk = () => store.appStore.currentUser()?.personKey ?? '';

    function patchLive(p: Partial<KringDogLive>): void {
      const l = store.live();
      if (l) patchState(store, { live: { ...l, ...p } });
    }

    function persist(): void {
      const uid = store._uid.value;
      if (!uid || !store._browser) return;
      const l = store.live();
      if (!l) writeGame(uid, store.game());
      else if (l.role === 'guest') writeLive(uid, { tableId: l.tableId, role: 'guest' });
      else writeLive(uid, { tableId: l.tableId, role: 'host', mode: l.mode, seats: l.seats, replaced: l.replaced, game: store.game() });
    }

    function cancelComputer(): void {
      clearTimeout(store._timer.handle);
      store._timer.handle = undefined;
      store._timer.generation++;
    }

    /** The seats this device plays with the computer. */
    function computers(): Seat[] {
      const l = store.live();
      if (!l) return SOLO_COMPUTERS;
      return l.role === 'host' ? computerSeats(l.seats, l.replaced) : [];
    }

    /**
     * Applies `action` (solo, host) or sends it to the host (guest). False (and nothing changes) when the rules
     * refuse it, e.g. a stale tap.
     */
    function act(action: KringDogAction): boolean {
      if (store.live()?.role === 'guest') {
        submit(action);
        return true;
      }
      const g = store.game();
      if (!g || !isLegal(g, action)) return false;
      patchState(store, { game: apply(g, action), ...NO_SELECTION });
      afterHostChange();
      return true;
    }

    /** After the game changed on this device: returned seats, storage, the table, the next computer. */
    function afterHostChange(): void {
      const l = store.live();
      const g = store.game();
      if (l?.role === 'host' && g) {
        const back = seatsBack(l.replaced, l.presence, g);
        if (back.length) patchLive({ replaced: l.replaced.filter(s => !back.includes(s)) });
      }
      persist();
      publishLive();
      maybeComputer();
    }

    /** Schedules the next computer action, one at a time; it is dropped when the game moved on meanwhile. */
    function maybeComputer(): void {
      const g = store.game();
      const l = store.live();
      if (!g || !store._browser || store._timer.stopped) return;
      if (l && (l.role !== 'host' || l.status !== 'playing')) return;
      const seat = computerSeatToAct(g, computers());
      if (seat === null) return;
      clearTimeout(store._timer.handle);
      const generation = ++store._timer.generation;
      store._timer.handle = setTimeout(() => {
        if (generation !== store._timer.generation || store.game() !== g || store._timer.stopped) return;
        if (!computers().includes(seat)) return; // the guest got the seat back meanwhile
        const choice = chooseAction(g, seat);
        if (act(choice)) return;
        // never stall: the rules refused the computer's choice, so it plays the first legal action instead
        const fallback = firstLegalAction(g, seat);
        console.warn('KringDogStore: the computer move was refused', { choice, fallback });
        if (!fallback || !act(fallback)) console.error('KringDogStore: the computer has no legal action', { seat, phase: g.phase });
      }, KRINGDOG_COMPUTER_DELAY_MS);
    }

    function play(move: Move): void {
      const cardId = store.selectedCardId();
      const as = store.activeAs();
      if (cardId === null || !as) return;
      act({ type: 'play', seat: store.mySeat(), cardId, as, move });
    }

    /** Plays at once when the choice made so far leaves exactly one move. */
    function playIfDecided(): void {
      if (store.isSeven()) return;
      const only = store.pick()?.play;
      if (only) play(only);
    }

    function addPart(part: KringDogSplitPart): void {
      const parts = [...store.sevenParts(), part];
      patchState(store, { sevenParts: parts, sevenMarble: null });
      if (sumSteps(parts) === SEVEN) play({ kind: 'split', parts });
    }

    function newSolo(): void {
      if (store.live()) return;
      cancelComputer();
      patchState(store, { game: newGame(randomSeed()), mode: 'solo', mySeat: 0, ...NO_SELECTION });
      if (store._browser) writeMode('solo');
      persist();
      maybeComputer();
    }

    function loadSolo(): void {
      patchState(store, { game: readGame(store._uid.value), mode: readMode(), mySeat: 0, ...NO_SELECTION });
      maybeComputer();
    }

    // ---- live: both roles --------------------------------------------------------------------------------------

    /** Stops the live game's subscriptions and timers on this device; the stored record stays. */
    function stopLive(): void {
      const r = rt();
      r.subs.forEach(s => s.unsubscribe());
      clearInterval(r.beat);
      clearInterval(r.clock);
      store._rt.value = newRuntime();
    }

    /** Leaves live mode on this device: back to the solo game (or the setup). */
    function endLive(): void {
      stopLive();
      cancelComputer();
      if (store._browser && store._uid.value) writeLive(store._uid.value, null);
      patchState(store, { live: null, sent: false, liveNote: null });
      loadSolo();
    }

    /** Starts the heartbeat, the presence clock and the table subscription for `tableId`. */
    function runLive(tableId: string, role: 'host' | 'guest'): void {
      const r = rt();
      r.sinceMs = r.lastTickMs = Date.now();
      r.subs.push(store._tableService.table$(tableId).subscribe(t => onTable(t)));
      watchFreshness(tableId);
      const pk = myPk();
      // the counter is this device's clock: any change counts, and a reload never repeats a value
      const beat = () => {
        void store._tableService.beat(tableId, pk, Date.now(), role);
        if (rt().freshness?.closed) watchFreshness(tableId); // the freshness stream failed: try it again
        if (role !== 'host') return;
        touchHands(tableId);
        // the last publish or a hand write did not land: send the current state again, unless the table is gone
        if ((rt().publishFailed || handsPending()) && rt().goneSinceMs === null) publishLive();
      };
      beat();
      r.beat = setInterval(beat, HEARTBEAT_MS);
      r.clock = setInterval(onClock, 1000);
    }

    /** Keeps `lastServerMs` (server-confirmed snapshots) current; only a freshness signal, never table data. */
    function watchFreshness(tableId: string): void {
      const r = rt();
      r.freshness = store._tableService.serverConfirmed$(tableId).subscribe(ok => {
        if (ok) r.lastServerMs = Date.now();
      });
      r.subs.push(r.freshness);
    }

    function onTable(t: KringDogTableModel | undefined): void {
      const l = store.live();
      if (!l) return;
      const r = rt();
      const now = Date.now();
      if (!t) {
        // deleted, expired, or (for a moment, e.g. App Check on resume) not readable: onClock decides after a grace
        if (r.goneSinceMs === null) r.goneSinceMs = now;
        return;
      }
      r.goneSinceMs = null;
      r.tableSeen = true;
      r.seen = beatsSeen(r.seen, t.heartbeat ?? {}, now);
      if (l.role === 'host') onHostTable(t, l);
      else onGuestTable(t);
    }

    /** Every second: presence, dropouts, expiring answers, a table gone for good. */
    function onClock(): void {
      const l = store.live();
      if (!l) return;
      const r = rt();
      const now = Date.now();
      if (isClockGap(r.lastTickMs, now)) {
        // the device slept: the others' heartbeats are still on their way, so presence starts afresh
        r.lastTickMs = r.sinceMs = now;
        r.seen = Object.fromEntries(Object.entries(r.seen).map(([k, v]) => [k, { ...v, seenMs: now }]));
        if (r.goneSinceMs !== null) r.goneSinceMs = now;
        return;
      }
      r.lastTickMs = now;
      if (tableGoneTooLong(r.goneSinceMs, now)) {
        if (l.role === 'guest' && !r.tableSeen && !r.known) {
          // never readable, and not a table this device took part in: the rules let only the invited members read it
          endLive();
          patchState(store, { liveNote: { key: 'live_not_invited', name: '' } });
          return;
        }
        if (l.status === 'playing') {
          // gone mid-game: the TTL ran out because the host was away, or the host ended it
          stopLive();
          patchLive({ status: 'aborted' });
        } else if (l.status === 'finished') stopLive(); // the result stays on screen
        else tableGone();
        return;
      }
      if (l.status === 'invited') patchState(store, { nowMs: now });
      if (l.status !== 'invited' && l.status !== 'playing') return;
      const presence = presenceBySeat(l.seats, r.seen, now, store.mySeat(), r.sinceMs);
      if (presence.some((p, i) => p !== l.presence[i])) patchLive({ presence });
      if (l.role === 'guest') {
        // the host is gone: nobody else holds the other hands, so the game ends for everyone
        const hostSeat = l.seats.findIndex(s => s.kind === 'host');
        if (hostSeat >= 0 && presence[hostSeat] === 'lost') {
          // only with a fresh server-confirmed view: offline, this device sees everyone as lost, and its write would
          // land on reconnect and end a healthy game, so it keeps waiting instead
          const online = typeof navigator === 'undefined' || navigator.onLine;
          if (!mayDeclareHostLost(r.lastServerMs, now, online)) return;
          if (l.status === 'playing') void store._tableService.setStatus(l.tableId, 'aborted', 'guest');
          stopLive();
          patchLive({ status: 'aborted' });
        }
        return;
      }
      const g = store.game();
      if (l.status !== 'playing' || !g) return;
      const lost = seatsLost(l.seats, presence, l.replaced);
      const back = seatsBack(l.replaced, presence, g);
      if (!lost.length && !back.length) return;
      const replaced = [...l.replaced.filter(s => !back.includes(s)), ...lost].sort();
      patchLive({ replaced });
      persist();
      publishLive();
      maybeComputer();
    }

    // ---- live: host ----------------------------------------------------------------------------------------------

    /** Queues a host write behind the earlier ones. */
    function enqueue(context: string, write: () => Promise<unknown>): void {
      const r = rt();
      r.queue = r.queue.then(write).catch(e => console.error(`KringDogStore.${context}`, e));
    }

    /** Pushes the TTL of the written hands on, from the heartbeat, before it runs out in a slow round. */
    function touchHands(tableId: string): void {
      const r = rt();
      const now = Date.now();
      const due = handsTtlDue(r.handTtl, now).filter(s => r.written.has(s));
      if (!due.length) return;
      for (const s of due) r.handTtl.set(s, now);
      const l = store.live();
      const keys = due.map(s => l?.seats[s]?.personKey ?? '');
      enqueue('touchHands', () => store._tableService.touchHands(tableId, keys));
    }

    /** Host: a guest hand differs from the one last written (its write failed): the heartbeat publishes again. */
    function handsPending(): boolean {
      const l = store.live();
      const g = store.game();
      return !!l && !!g && l.status === 'playing' && handsToWrite(g, guestSeats(l.seats), rt().written).length > 0;
    }

    /** The table is gone while the invitation was open (or ended in a way this device cannot tell): a neutral note. */
    function tableGone(): void {
      endLive();
      patchState(store, { liveNote: { key: 'live_gone', name: '' } });
    }

    /** Writes the guest hands that changed, then the public state (and `extra`); in order, after earlier writes. */
    function publishLive(extra: Record<string, unknown> = {}): void {
      const l = store.live();
      const g = store.game();
      const r = rt();
      if (!l || l.role !== 'host' || !g || l.status === 'invited' || l.status === 'aborted') return;
      // the local status always goes along: a retry after a failed publish still starts (or finishes) the table
      const fields: Record<string, unknown> = { replaced: l.replaced, status: l.status, ...extra };
      if (g.phase === 'over' && l.status === 'playing') {
        fields['status'] = 'finished';
        patchLive({ status: 'finished' });
      }
      const writes = handsToWrite(g, guestSeats(l.seats), r.written).map(seat => ({
        seat, pk: l.seats[seat].personKey ?? '', cards: g.hands[seat], sig: handSignature(g.round, g.hands[seat]),
      }));
      for (const w of writes) r.written.set(w.seat, w.sig);
      for (const w of writes) r.handTtl.set(w.seat, Date.now());
      const pub = toPublicState(g);
      const round = g.round;
      const tableId = l.tableId;
      enqueue('publishLive', async () => {
        // the hands first: a guest never sees a public state ahead of its hand (it waits for both to agree)
        for (const w of writes) {
          if (!(await store._tableService.writeHand(tableId, w.pk, w.cards, round)) && r.written.get(w.seat) === w.sig) {
            r.written.delete(w.seat); // retried with the next publish
          }
        }
        r.publishFailed = !(await store._tableService.publish(tableId, pub, fields));
      });
    }

    /** Watches each guest's pending move (once per game). */
    function watchActions(): void {
      const l = store.live();
      const r = rt();
      if (!l || r.watching) return;
      r.watching = true;
      for (const seat of guestSeats(l.seats)) {
        const pk = l.seats[seat].personKey ?? '';
        r.subs.push(store._tableService.readAction$(l.tableId, pk).subscribe(p => onAction(seat, pk, p)));
      }
    }

    function onAction(seat: Seat, pk: string, p: { id: string; action: unknown } | undefined): void {
      const l = store.live();
      const g = store.game();
      const r = rt();
      if (!p || !l || !g || l.status !== 'playing' || p.id === r.lastIds.get(seat)) return;
      const a = hostAccepts(g, p, seat, r.lastIds.get(seat) ?? null, l.replaced);
      r.lastIds.set(seat, p.id);
      // cleared before the publish that answers it: that publish frees the guest to send its next move, which the
      // clear must not wipe (it also deletes only while the stored move is still this one)
      const tableId = l.tableId;
      const id = p.id;
      enqueue('clearAction', () => store._tableService.clearAction(tableId, pk, id));
      // a refused move still gets a publish: the guest sees the table change and may try again
      if (!a || !act(a)) publishLive();
    }

    function startHostGame(seats: LiveSeat[]): void {
      cancelComputer();
      patchLive({ status: 'playing', seats });
      patchState(store, { game: newGame(randomSeed()), ...NO_SELECTION });
      rt().written = new Map();
      rt().handTtl = new Map();
      watchActions();
      persist();
      publishLive({ status: 'playing' });
      maybeComputer();
    }

    function onHostTable(t: KringDogTableModel, l: KringDogLive): void {
      if (t.status === 'invited' && l.status === 'invited') {
        patchLive({ seats: t.seats, invitedAt: t.createdAt });
        if (allAccepted(t.seats)) startHostGame(t.seats);
        return;
      }
      // only `aborted` (or a status the host never writes) ends the table from outside; a finished game stays
      if (t.status === 'invited' || t.status === 'playing' || t.status === 'finished' || l.status === 'aborted') return;
      if (l.status === 'invited') {
        // the invitation cannot go on: delete it, back to the setup with the neutral note
        void store._tableService.remove(l.tableId, guestKeysOf(l.seats));
        tableGone();
        return;
      }
      if (l.status !== 'playing') return;
      // the guests lost this device for too long and ended the game
      stopLive();
      cancelComputer();
      patchLive({ status: 'aborted' });
    }

    /** Resumes the host's live game after a reload. */
    function resumeHost(rec: Extract<KringDogStoredLive, { role: 'host' }>): void {
      const status: KringDogTableStatus = !rec.game ? 'invited' : rec.game.phase === 'over' ? 'finished' : 'playing';
      patchState(store, {
        game: rec.game, mode: rec.mode, mySeat: 0, sent: false, liveNote: null, ...NO_SELECTION,
        live: { tableId: rec.tableId, role: 'host', mode: rec.mode, status, seats: rec.seats, replaced: rec.replaced, presence: NO_PRESENCE, invitedAt: '' },
      });
      runLive(rec.tableId, 'host');
      if (!rec.game) return;
      watchActions();
      publishLive(); // every hand again: the guests may have missed one while this device was away
      maybeComputer();
    }

    /** A member of this tenant with an account, picked with the person select; undefined when cancelled or refused. */
    async function pickPerson(excludeKeys: string[]): Promise<LivePerson | undefined> {
      const tenantId = store.appStore.tenantId();
      const person = await store._modelSelectService.selectPerson(DEFAULT_TAGS, { accountsFirst: tenantId, excludeKeys });
      if (!person?.okey) return undefined;
      const name = `${person.firstName} ${person.lastName}`.trim();
      if (!(person.accountTenants ?? []).includes(tenantId)) {
        patchState(store, { liveNote: { key: 'no_account', name } });
        return undefined;
      }
      return { personKey: person.okey, name };
    }

    /** Mode `four`: «Wer ist dein Partner?» among the three picked. */
    async function choosePartner(picked: LivePerson[]): Promise<string | undefined> {
      const sheet = await store._actionSheetController.create({
        header: store.i18n.pick_partner(),
        buttons: [
          ...picked.map(p => ({ text: p.name, data: p.personKey })),
          { text: store.i18n.cancel(), role: 'cancel' },
        ],
      });
      await sheet.present();
      const { data, role } = await sheet.onDidDismiss<string>();
      return role === 'cancel' || typeof data !== 'string' ? undefined : data;
    }

    function myName(): string {
      const user = store.appStore.currentUser();
      const a = user && getAvatarInfoForCurrentUser(user);
      return [a?.name1, a?.name2].filter(Boolean).join(' ') || store.i18n.you();
    }

    // ---- live: guest ---------------------------------------------------------------------------------------------

    /** The guest's game: the table's public state with its own cards, once both belong to the same moment. */
    function rebuildGuest(): void {
      const r = rt();
      const { pub, hand } = r;
      const seat = store.mySeat();
      if (!pub || !hand || hand.round !== pub.round || hand.cards.length !== pub.handCounts[seat]) return;
      const cards = hand.cards as Card[];
      const key = `${r.updatedAt}|${handSignature(hand.round, cards)}`;
      if (key === r.shown) return; // a heartbeat or a TTL push: nothing to show anew, keep the choice being made
      r.shown = key;
      patchState(store, { game: guestState(pub, cards, seat), ...NO_SELECTION });
    }

    function onGuestTable(t: KringDogTableModel): void {
      const r = rt();
      const pk = myPk();
      const seat = t.seats.findIndex(s => s.kind === 'guest' && s.personKey === pk);
      if (seat < 0) {
        // the host gave this seat to someone else, or the link was not for this member
        endLive();
        patchState(store, { liveNote: { key: 'live_not_invited', name: '' } });
        return;
      }
      if (t.status === 'invited' && t.seats[seat].accepted !== true && !r.answered) {
        r.answered = true;
        void store._tableService.answer(t.okey, pk, true);
      }
      if (store.mySeat() !== seat) patchState(store, { mySeat: seat as Seat });
      // the host cancelled the open invitation (or the table holds a status nobody writes): a neutral note
      if (t.status !== 'invited' && t.status !== 'playing' && t.status !== 'finished' && store.live()?.status === 'invited') {
        tableGone();
        return;
      }
      patchLive({ status: t.status, seats: t.seats, replaced: (t.replaced ?? []) as Seat[], mode: t.mode, invitedAt: t.createdAt });
      r.updatedAt = t.updatedAt;
      if (isKringDogPublicState(t.state)) r.pub = t.state;
      checkSent(false);
      rebuildGuest();
      // the game is over (or the host ended it): nothing more to send or watch
      if (t.status === 'finished' || t.status === 'aborted') stopLive();
    }

    /** Guest: frees the sent move once the host answered it (`sentMoveAnswered`). */
    function checkSent(actionGone: boolean): void {
      if (!store.sent()) return;
      const r = rt();
      if (sentMoveAnswered(r.sentPub, r.pub, store.mySeat(), actionGone)) patchState(store, { sent: false });
    }

    /** Guest: the own pending move as stored; gone after it was seen means the host answered it. */
    function onOwnAction(p: { id: string } | undefined): void {
      const r = rt();
      if (!store.sent() || !r.sentId) return;
      if (p?.id === r.sentId) r.sentSeen = true;
      else if (r.sentSeen) checkSent(true);
    }

    /** `known`: resumed from this device's record, so a table that cannot be read any more is gone, not foreign. */
    function joinTable(tableId: string, known = false): void {
      if (store.live()) stopLive();
      cancelComputer();
      patchState(store, {
        live: { tableId, role: 'guest', mode: 'with', status: 'invited', seats: [], replaced: [], presence: NO_PRESENCE, invitedAt: '' },
        game: null, mySeat: 0, sent: false, liveNote: null, ...NO_SELECTION,
      });
      persist();
      const r = rt();
      r.known = known;
      r.subs.push(store._tableService.hand$(tableId, myPk()).subscribe(h => { r.hand = h ?? null; rebuildGuest(); }));
      r.subs.push(store._tableService.readAction$(tableId, myPk()).subscribe(p => onOwnAction(p)));
      runLive(tableId, 'guest');
    }

    /** Guest: sends a move (in real seats) to the host; the next table write answers it. */
    function submit(action: KringDogAction): void {
      const l = store.live();
      if (!l || l.status !== 'playing') return;
      const r = rt();
      const id = globalThis.crypto.randomUUID();
      r.sentPub = r.pub;
      r.sentId = id;
      r.sentSeen = false;
      patchState(store, { sent: true, ...NO_SELECTION });
      void store._tableService.submit(l.tableId, myPk(), { id, action })
        .then(ok => { if (!ok && rt().sentId === id) patchState(store, { sent: false }); });
    }

    /**
     * Opens `tableId`: the host's own table from its record, else the guest's seat. Joining while this person hosts
     * a running table ends that table for everyone, so it asks first; «no» stays at (or goes back to) the own table.
     */
    async function openTable(tableId: string): Promise<void> {
      const rec = readLive(store._uid.value);
      if (rec?.role === 'host' && rec.tableId === tableId) {
        resumeHost(rec);
        return;
      }
      if (rec?.role === 'host' && rec.game?.phase !== 'over') {
        if (store._switching.value) return;
        store._switching.value = true;
        const ok = await store._alertService.confirm(store.i18n.live_switch_confirm(), true);
        store._switching.value = false;
        if (store._timer.stopped || readLive(store._uid.value)?.tableId !== rec.tableId) return;
        if (!ok) {
          if (store.live()?.tableId !== rec.tableId) resumeHost(rec);
          else patchLive({}); // a new live object: the page puts the own table back into the URL
          return;
        }
        if (store.live()?.tableId === rec.tableId) await closeHostTable();
        else await closeTable(rec.tableId, rec.game ? 'playing' : 'invited', rec.seats);
      }
      joinTable(tableId, rec?.role === 'guest' && rec.tableId === tableId);
    }

    /** Host: sets an open or running table to `aborted` and deletes it with its guests' hands and moves. */
    async function closeTable(tableId: string, status: KringDogTableStatus, seats: LiveSeat[]): Promise<void> {
      if (status === 'invited' || status === 'playing') await store._tableService.setStatus(tableId, 'aborted', 'host');
      await store._tableService.remove(tableId, guestKeysOf(seats));
    }

    /** Host: ends the table for everyone (status `aborted` while it runs), deletes it, back to the setup. */
    async function closeHostTable(): Promise<void> {
      const l = store.live();
      if (!l) return;
      const queue = rt().queue;
      stopLive();
      cancelComputer();
      await queue;
      await closeTable(l.tableId, l.status, l.seats);
      endLive();
    }

    return {
      /**
       * Loads the game of `uid` (the signed-in user): with `tableId` that live table (the host's own from its record,
       * else the guest's seat), else a live game it takes part in, else the solo game. A switch of user drops the
       * previous user's game here (its records stay theirs).
       */
      load(uid: string, tableId?: string | null): void {
        if (!uid) return;
        if (uid === store._uid.value) {
          if (tableId && tableId !== store.live()?.tableId && store._browser) void openTable(tableId);
          return;
        }
        cancelComputer();
        if (store.live()) stopLive();
        store._uid.value = uid;
        patchState(store, { userId: uid, live: null, sent: false, liveNote: null });
        if (!store._browser) return;
        const rec = readLive(uid);
        if (tableId) void openTable(tableId);
        else if (rec?.role === 'host') resumeHost(rec);
        else if (rec) joinTable(rec.tableId, true);
        else loadSolo();
      },

      newSolo,

      /** «Neues Spiel» in a solo game: the running game is lost, so the person confirms first; then the setup. */
      async restart(): Promise<void> {
        if (store.live()) return;
        if (store.game()?.phase !== 'over' && !(await store._alertService.confirm(store.i18n.new_game_confirm(), true))) return;
        if (store._timer.stopped) return;
        cancelComputer();
        patchState(store, { game: null, ...NO_SELECTION });
        persist();
      },

      /** Host: picks the member(s) for `mode`, in `four` also the partner, and sends the invitation. */
      async invite(mode: LiveMode): Promise<void> {
        const tenantId = store.appStore.tenantId();
        const me = myPk();
        if (!me || store.live()) return;
        const picked: LivePerson[] = [];
        while (picked.length < (mode === 'four' ? 3 : 1)) {
          const p = await pickPerson([me, ...picked.map(x => x.personKey)]);
          if (!p) return;
          picked.push(p);
        }
        const partnerKey = mode === 'four' ? await choosePartner(picked) : undefined;
        if (mode === 'four' && !partnerKey) return;
        const host = { personKey: me, name: myName() };
        const seats = buildSeats(mode, host, picked, partnerKey);
        const tableId = await store._tableService.invite(tenantId, host, mode, picked, seats);
        if (!tableId) {
          patchState(store, { liveNote: { key: 'invite_failed', name: '' } });
          return;
        }
        if (store._timer.stopped || store.live()) return; // the page closed meanwhile; the invitation expires
        cancelComputer();
        writeMode(mode);
        patchState(store, {
          mode, mySeat: 0, game: null, liveNote: null, sent: false, nowMs: Date.now(), ...NO_SELECTION,
          live: { tableId, role: 'host', mode, status: 'invited', seats, replaced: [], presence: NO_PRESENCE, invitedAt: nowIso() },
        });
        persist();
        runLive(tableId, 'host');
      },

      /** Host, while invited: another person for guest seat `seat` (after a «no» or no answer). */
      async reinvite(seat: number): Promise<void> {
        const l = store.live();
        if (!l || l.role !== 'host' || l.status !== 'invited') return;
        const person = await pickPerson([myPk(), ...guestKeysOf(l.seats)]);
        if (store._timer.stopped) return;
        const now = store.live();
        if (!person || now?.tableId !== l.tableId || now.status !== 'invited') return;
        const seats = reseat(now.seats, seat, person);
        if (seats === now.seats) return;
        if (!(await store._tableService.reinvite(l.tableId, seats))) {
          patchState(store, { liveNote: { key: 'invite_failed', name: '' } });
          return;
        }
        patchLive({ seats, invitedAt: nowIso() });
        persist();
      },

      /** Host, while invited: «Abbrechen» ends the invitation for everyone. */
      cancelInvite: () => closeHostTable(),

      /**
       * «Spiel verlassen» / «Zurück zur Auswahl». The host ends the table for everyone (confirming while it runs);
       * a guest leaves (confirming while it runs: the computer plays on for it, the game goes on for the others),
       * or says no while the invitation is open.
       */
      async leave(): Promise<void> {
        const l = store.live();
        if (!l) return;
        const running = l.status === 'playing' && store.game()?.phase !== 'over';
        const confirm = l.role === 'host' ? store.i18n.live_end_confirm() : store.i18n.live_leave_confirm();
        if (running && !(await store._alertService.confirm(confirm, true))) return;
        if (l.role === 'host') {
          await closeHostTable();
          return;
        }
        if (l.status === 'invited') void store._tableService.answer(l.tableId, myPk(), false);
        endLive();
      },

      /** A tap on a card of the hand: gives it in the exchange, else selects it (a second tap deselects). */
      selectCard(id: number): void {
        if (store.mustGive()) {
          act({ type: 'exchange', seat: store.mySeat(), cardId: id });
          return;
        }
        if (!store.myTurn() || !store.playable().includes(id)) return;
        if (store.selectedCardId() === id) {
          patchState(store, NO_SELECTION);
          return;
        }
        patchState(store, { ...NO_SELECTION, selectedCardId: id });
        // exactly one (rank, move) for this card: play it at once
        const cp = store.cardPlays();
        if (cp.length === 1 && cp[0].moves.length === 1) play(cp[0].moves[0]);
      },

      /** A tap on a lit marble: narrows the selected card's moves, or picks the marble for the next part of a 7. */
      chooseMarble(ref: MarbleRef): void {
        if (!store.selectable().some(r => sameRef(r, ref))) return;
        if (store.isSeven()) {
          const parts = store.sevenOptions().filter(o => sameRef(o.marble, ref));
          if (parts.length === 1) addPart(parts[0]);
          else patchState(store, { sevenMarble: ref });
          return;
        }
        patchState(store, { picked: [...store.picked(), ref] });
        playIfDecided();
      },

      /** A button of the move chooser. */
      choose(option: KringDogOption): void {
        if (!store.options().includes(option)) return;
        switch (option.kind) {
          case 'rank':
            patchState(store, { jokerAs: option.as, picked: [], sevenParts: [], sevenMarble: null });
            // that rank allows exactly one move: play it
            if (store.activeMoves().length === 1) play(store.activeMoves()[0]);
            return;
          case 'move':
            play(option.move);
            return;
          case 'part':
            addPart(option.part);
            return;
        }
      },

      /** «zurück»: one step back while choosing. */
      undo(): void {
        if (store.sevenMarble()) patchState(store, { sevenMarble: null });
        else if (store.sevenParts().length) patchState(store, { sevenParts: store.sevenParts().slice(0, -1) });
        else if (store.picked().length) patchState(store, { picked: store.picked().slice(0, -1) });
        else if (store.jokerAs()) patchState(store, { jokerAs: null });
      },

      /** Gives a card to the partner in the exchange. */
      give(cardId: number): void {
        if (store.mustGive()) act({ type: 'exchange', seat: store.mySeat(), cardId });
      },

      /** No legal move: the whole hand is discarded. */
      discard(): void {
        if (store.canDiscard()) act({ type: 'discard', seat: store.mySeat() });
      },

      async openRules(): Promise<void> {
        await openKringDogRules(store._modalController, store.i18n);
      },

      dismissNote(): void {
        patchState(store, { liveNote: null });
      },

      /** Stops computer moves and the live game's timers for good (page destroyed); the stored records stay. */
      stop(): void {
        store._timer.stopped = true;
        cancelComputer();
        stopLive();
      },
    };
  }),
);
