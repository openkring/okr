import { PLATFORM_ID, computed, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { ActivityService } from '@okr/activity-data-access';
import { JassPlayer, JassStorageFlag, jassUserKey, prependToJassArchive, readStored, writeStored } from '@okr/games-jasstafel-util';
import {
  COMPUTER_DELAY_MS,
  Card,
  SCHIEBER_GAME_KEY,
  SCHIEBER_I18N_KEYS,
  SchieberAction,
  SchieberI18n,
  SchieberRuleError,
  SchieberState,
  Seat,
  TrumpMode,
  apply,
  cardId,
  computerCard,
  computerTrump,
  createSchieber,
  currentHandResult,
  isSchieberState,
  legalCards,
  schieberTotals,
  toJassGame,
  trumpChooser,
  viewFor,
} from '@okr/games-schieber-util';
import { AvatarInfo } from '@okr/shared-models';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';
import { DateFormat, fill, getAvatarInfoForCurrentUser, getTodayStr, newAvatarInfo } from '@okr/shared-util-core';

/** The person always sits at seat 0; seats 1–3 are computers. */
const ME: Seat = 0;

export type SchieberStoreState = {
  game: SchieberState | null;
  /** when the finished game went into the Jasstafel history; null while it is not saved yet */
  savedAt: string | null;
  /** false once the browser refused to store: the game goes on, a note says it is not kept */
  storageOk: boolean;
};

const randomSeed = () => Math.floor(Math.random() * 2 ** 31);

/**
 * One game of Schieber: the person (seat 0) with a computer partner (seat 2) against two computers.
 *
 * The game is kept per user in localStorage (`schieber.game.<uid>`) after every action, so a
 * reload continues where it stopped. Computer seats act one at a time after `COMPUTER_DELAY_MS`;
 * each scheduled action carries the `generation` it was started for and is dropped once a new
 * game has moved the generation on. A finished game goes once into the Jasstafel history.
 *
 * Provide it on the page; it is deliberately not rooted.
 */
export const SchieberStore = signalStore(
  withState<SchieberStoreState>({ game: null, savedAt: null, storageOk: true }),

  withProps(() => ({
    _browser: isPlatformBrowser(inject(PLATFORM_ID)),
    appStore: inject(AppStore),
    _activityService: inject(ActivityService),
    _alertService: inject(AlertService),
    i18n: inject(I18nService).translateAll(SCHIEBER_I18N_KEYS) as SchieberI18n,
    _uid: { value: '' },
    _timer: { handle: undefined as ReturnType<typeof setTimeout> | undefined, generation: 0 },
  })),

  withComputed(store => {
    const myTurn = computed(() => {
      const g = store.game();
      return !!g && g.phase === 'play' && g.turn === ME;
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
        return !!g && g.phase === 'trump' && trumpChooser(g) === ME;
      }),
      canPush: computed(() => {
        const g = store.game();
        return !!g && g.phase === 'trump' && !g.pushed && g.announcer === ME;
      }),
      totals: computed(() => { const g = store.game(); return g ? schieberTotals(g) : { a: 0, b: 0 }; }),
      running: computed(() => { const g = store.game(); return g ? currentHandResult(g) : null; }),
      /** points (multiplied) of the last completed hand, per side */
      lastHand: computed(() => {
        const g = store.game();
        if (!g || !g.results.length) return null;
        const after = schieberTotals(g);
        const before = schieberTotals({ ...g, results: g.results.slice(0, -1) });
        return { a: after.a - before.a, b: after.b - before.b, match: g.results[g.results.length - 1].matchSide ?? null };
      }),
    };
  }),

  withMethods(store => {
    function persist(): void {
      const uid = store._uid.value;
      if (!uid || !store._browser) return;
      const flag: JassStorageFlag = { ok: true };
      writeStored(jassUserKey(SCHIEBER_GAME_KEY, uid), { game: store.game(), savedAt: store.savedAt() }, flag);
      if (!flag.ok) patchState(store, { storageOk: false });
    }

    function logGame(action: 'start' | 'finish'): void {
      store._activityService.logGame('schieber', action, store.appStore.currentUser);
    }

    function myAvatar(): AvatarInfo {
      const user = store.appStore.currentUser();
      return (user && getAvatarInfoForCurrentUser(user)) || newAvatarInfo('', store.i18n.you(), '', 'person', '', '', '');
    }

    function computerName(n: number): string {
      return fill(store.i18n.computer(), { n });
    }

    /** Puts the finished game into the Jasstafel history, once. */
    function saveFinished(): void {
      const g = store.game();
      const uid = store._uid.value;
      if (!g || g.phase !== 'gameDone' || store.savedAt() || !uid) return;
      const players: JassPlayer[] = [
        { avatar: myAvatar() },
        ...[1, 2, 3].map(n => ({ avatar: newAvatarInfo('', computerName(n), '', 'person', '', '', '') })),
      ];
      const now = getTodayStr(DateFormat.StoreDateTime);
      const ok = prependToJassArchive(uid, toJassGame(g.id, players, g.results, g.startedAt, now));
      patchState(store, { savedAt: now, storageOk: store.storageOk() && ok });
      logGame('finish');
    }

    function cancelComputer(): void {
      clearTimeout(store._timer.handle);
      store._timer.handle = undefined;
      store._timer.generation++;
    }

    function act(action: SchieberAction): void {
      const g = store.game();
      if (!g) return;
      try {
        patchState(store, { game: apply(g, action) });
      } catch (e) {
        if (e instanceof SchieberRuleError) return; // a stale tap: the state did not change
        throw e;
      }
      saveFinished();
      persist();
      maybeComputer();
    }

    /** Schedules the next computer action, if a computer seat is to act. */
    function maybeComputer(): void {
      const g = store.game();
      if (!g || !store._browser) return;
      let seat: Seat | null = null;
      if (g.phase === 'trump' && trumpChooser(g) !== ME) seat = trumpChooser(g);
      if (g.phase === 'play' && g.turn !== ME) seat = g.turn;
      if (seat === null) return;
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
        game: createSchieber(randomSeed(), { now: getTodayStr(DateFormat.StoreDateTime) }),
        savedAt: null,
      });
      persist();
      logGame('start');
      maybeComputer();
    }

    return {
      /** Loads the game of `uid` (the signed-in user), or starts one. */
      load(uid: string): void {
        if (!uid || uid === store._uid.value) return;
        cancelComputer();
        store._uid.value = uid;
        const flag: JassStorageFlag = { ok: true };
        const raw = readStored<{ game?: unknown; savedAt?: unknown }>(jassUserKey(SCHIEBER_GAME_KEY, uid), flag);
        if (!flag.ok) patchState(store, { storageOk: false });
        if (raw && isSchieberState(raw.game)) {
          patchState(store, { game: raw.game, savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : null });
          saveFinished();
          maybeComputer();
        } else {
          newGame();
        }
      },
      newGame,
      /** «Neue Partie» while a game runs: it is not saved, so the person confirms first. */
      async restart(): Promise<void> {
        if (store.game()?.phase !== 'gameDone' && !(await store._alertService.confirm(store.i18n.new_game_confirm(), true))) return;
        newGame();
      },
      play(card: Card): void {
        if (store.myTurn()) act({ type: 'playCard', seat: ME, card });
      },
      chooseTrump(trump: TrumpMode): void {
        if (store.myChoice()) act({ type: 'chooseTrump', seat: ME, trump });
      },
      push(): void {
        if (store.canPush()) act({ type: 'push', seat: ME });
      },
      nextHand(): void {
        act({ type: 'nextHand' });
      },
      /** Stops pending computer moves (page destroyed). */
      stop: cancelComputer,
      /** The display names in seat order. */
      names(): string[] {
        return [myAvatar().name1 || store.i18n.you(), computerName(1), computerName(2), computerName(3)];
      },
    };
  }),
);
