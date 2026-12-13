import { PLATFORM_ID, computed, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { openKringDogRules } from '@okr/games-kringdog-ui';
import {
  KRINGDOG_COMPUTER_DELAY_MS,
  KRINGDOG_I18N_KEYS,
  KRINGDOG_SETTINGS_KEY,
  KringDogAction,
  KringDogI18n,
  KringDogState,
  MarbleRef,
  Move,
  Rank,
  Seat,
  apply,
  applyMove,
  chooseAction,
  isLegal,
  legalPlays,
  newGame,
  pickMove,
  readGame,
  sameRef,
  sevenNextParts,
  writeGame,
} from '@okr/games-kringdog-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';
import { fill, getAvatarInfoForCurrentUser } from '@okr/shared-util-core';

/** Solo now; the live modes follow with the live table (Task 13). */
export type KringDogMode = 'solo' | 'with' | 'against' | 'four';
const MODES: readonly KringDogMode[] = ['solo', 'with', 'against', 'four'];

export type KringDogSplitPart = Extract<Move, { kind: 'split' }>['parts'][number];

/** One button of the move chooser: the rank a Joker stands for, a whole move, or the next part of a 7. */
export type KringDogOption =
  | { kind: 'rank'; as: Rank }
  | { kind: 'move'; move: Move }
  | { kind: 'part'; part: KringDogSplitPart };

export type KringDogStoreState = {
  game: KringDogState | null;
  mode: KringDogMode;
  /** the person's real seat (0 in solo) */
  mySeat: Seat;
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
const randomSeed = () => Math.floor(Math.random() * 2 ** 31);
const sumSteps = (parts: KringDogSplitPart[]) => parts.reduce((s, p) => s + p.steps, 0);

const NO_SELECTION = { selectedCardId: null, jokerAs: null, picked: [], sevenParts: [], sevenMarble: null } satisfies Partial<KringDogStoreState>;

function readMode(): KringDogMode {
  try {
    const raw = localStorage.getItem(KRINGDOG_SETTINGS_KEY);
    const mode = raw ? (JSON.parse(raw) as { mode?: unknown }).mode : undefined;
    return MODES.find(m => m === mode) ?? 'solo';
  } catch {
    return 'solo';
  }
}

function writeMode(mode: KringDogMode): void {
  try {
    localStorage.setItem(KRINGDOG_SETTINGS_KEY, JSON.stringify({ mode }));
  } catch {
    /* storage unavailable: the choice is simply not remembered */
  }
}

/**
 * One game of KringDog on this device. Solo: the person (seat 0) and a computer partner (seat 2) against
 * two computers. The game is kept per user in localStorage (`kringdog.game.<uid>`) after every change, so a
 * reload continues where it stopped, also in the middle of the exchange.
 *
 * Computer seats act one at a time, `KRINGDOG_COMPUTER_DELAY_MS` after the state they act on; a scheduled
 * action is dropped once the game has moved on (generation and state identity), and `stop()` cancels it.
 *
 * Choosing a move: a card tap plays at once when the card allows exactly one move. Otherwise the marbles
 * its moves name light up and each marble tap narrows (`pickMove`); moves the marbles cannot tell apart go
 * to the chooser. A Joker first asks for its rank, a 7 is built part by part (`sevenNextParts`). Every
 * move played is a `Move` taken unchanged from `legalPlays` (a 7: the parts as chosen, checked by `isLegal`).
 *
 * Provide it on the page; it is deliberately not rooted.
 */
export const KringDogStore = signalStore(
  withState<KringDogStoreState>({ game: null, mode: 'solo', mySeat: 0, ...NO_SELECTION }),

  withProps(() => ({
    _browser: isPlatformBrowser(inject(PLATFORM_ID)),
    appStore: inject(AppStore),
    _alertService: inject(AlertService),
    _modalController: inject(ModalController),
    i18n: inject(I18nService).translateAll(KRINGDOG_I18N_KEYS) as KringDogI18n,
    _uid: { value: '' },
    _timer: { handle: undefined as ReturnType<typeof setTimeout> | undefined, generation: 0 },
  })),

  withComputed(store => {
    const myTurn = computed(() => {
      const g = store.game();
      return !!g && g.phase === 'play' && g.turn === store.mySeat();
    });
    const plays = computed(() => {
      const g = store.game();
      return g && myTurn() ? legalPlays(g, store.mySeat()) : [];
    });
    const mustGive = computed(() => {
      const g = store.game();
      return !!g && g.phase === 'exchange' && g.given[store.mySeat()] === null;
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
      /** display names in real seat order */
      seatNames: computed(() => {
        const user = store.appStore.currentUser();
        const me = (user && getAvatarInfoForCurrentUser(user)?.name1) || store.i18n.you();
        return SEATS.map(s => (s === store.mySeat() ? me : fill(store.i18n.computer_n(), { n: s })));
      }),
    };
  }),

  withMethods(store => {
    function persist(): void {
      if (store._uid.value && store._browser) writeGame(store._uid.value, store.game());
    }

    function cancelComputer(): void {
      clearTimeout(store._timer.handle);
      store._timer.handle = undefined;
      store._timer.generation++;
    }

    /** Applies `action` to the game; false (and nothing changes) when the rules refuse it, e.g. a stale tap. */
    function act(action: KringDogAction): boolean {
      const g = store.game();
      if (!g || !isLegal(g, action)) return false;
      patchState(store, { game: apply(g, action), ...NO_SELECTION });
      persist();
      maybeComputer();
      return true;
    }

    /** The computer seat to act next on this device, or null when it is the person's move (or the game is over). */
    function computerSeat(g: KringDogState): Seat | null {
      const me = store.mySeat();
      if (g.phase === 'exchange') return SEATS.find(s => s !== me && g.given[s] === null) ?? null;
      if (g.phase === 'play' && g.turn !== me) return g.turn;
      return null;
    }

    /** Schedules the next computer action, one at a time; it is dropped when the game moved on meanwhile. */
    function maybeComputer(): void {
      const g = store.game();
      if (!g || !store._browser) return;
      const seat = computerSeat(g);
      if (seat === null) return;
      clearTimeout(store._timer.handle);
      const generation = ++store._timer.generation;
      store._timer.handle = setTimeout(() => {
        if (generation !== store._timer.generation || store.game() !== g) return;
        act(chooseAction(g, seat));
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
      cancelComputer();
      patchState(store, { game: newGame(randomSeed()), mode: 'solo', mySeat: 0, ...NO_SELECTION });
      if (store._browser) writeMode('solo');
      persist();
      maybeComputer();
    }

    return {
      /** Loads the game of `uid` (the signed-in user); a switch of user drops the previous user's game here. */
      load(uid: string): void {
        if (!uid || uid === store._uid.value) return;
        cancelComputer();
        store._uid.value = uid;
        if (!store._browser) return;
        patchState(store, { game: readGame(uid), mode: readMode(), mySeat: 0, ...NO_SELECTION });
        maybeComputer();
      },

      newSolo,

      /** «Neues Spiel» while a game runs: the running game is lost, so the person confirms first. */
      async restart(): Promise<void> {
        if (store.game()?.phase !== 'over' && !(await store._alertService.confirm(store.i18n.new_game_confirm(), true))) return;
        newSolo();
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

      /** Stops pending computer moves (page destroyed). */
      stop(): void {
        cancelComputer();
      },

      /** the marbles a chooser move names, for its label */
        };
  }),
);
