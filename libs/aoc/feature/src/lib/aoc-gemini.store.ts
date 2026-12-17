import { PLATFORM_ID, computed, effect, inject, untracked } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { AlertController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { collection, doc, limit, orderBy, query } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { fromRef } from 'rxfire/firestore';
import { Subscription } from 'rxjs';

import { FIRESTORE, activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import {
  GEMINI_FEATURES, GeminiControlCollection, GeminiControlDoc, GeminiControlKey, GeminiUsageCollection, GeminiUsageDoc,
} from '@okr/shared-models';
import { confirm, notify, okrPrompt, showToast } from '@okr/shared-util-angular';
import { OPERATOR_TENANT_ID, fill, geminiLimitChf, geminiLimitReached, geminiStatus, usdToChf } from '@okr/shared-util-core';
import {
  AOC_GEMINI_I18N_KEYS, GeminiMonthRow, formatChf, geminiControlErrorReason, geminiFeatureRows, geminiLoadState, geminiPreviousMonths,
  geminiProgress, geminiProjectionChf, geminiRaisedLimit, geminiRefusedDays, geminiTenantRows, geminiUtcMonth,
  parseChfAmount,
} from '@okr/aoc-util';

import { loadTenantConfigs } from './aoc-tenant-allocation.store';

type LoadState = 'loading' | 'ready' | 'failed';

type ControlRequest =
  | { action: 'budget'; budgetChf: number }
  | { action: 'block' }
  | { action: 'unblock'; limitChf?: number };

export type AocGeminiState = {
  control: Partial<GeminiControlDoc> | undefined;
  controlLoad: LoadState;
  /** `month` is the document id (yyyy-mm); every other field of a document may be missing. */
  usageDocs: { month: string; usage: Partial<GeminiUsageDoc> }[];
  usageLoad: LoadState;
  tenantNames: Record<string, string>;
  /** UTC milliseconds, set when the store is created and moved on every minute so a month change shows while the page stays open. */
  nowMs: number;
  /** A change is being asked for or sent: every button is disabled, so a double click sends one request. */
  busy: boolean;
};

const initialState: AocGeminiState = {
  control: undefined,
  controlLoad: 'loading',
  usageDocs: [],
  usageLoad: 'loading',
  tenantNames: {},
  nowMs: 0,
  busy: false,
};

const TICK_MS = 60_000;

/** How long the page waits for the server before it says the numbers could not be loaded. */
const SERVER_WAIT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Spec 1.231 §7: cost, budget and block of the Gemini functions, for the operator. Both documents are read live
 * and raw; `gemini-control` is read as the one document `state`, never listed, because it also holds technical
 * claim markers. Changes go through the callable `updateGeminiControl`.
 */
export const AocGeminiStore = signalStore(
  // a function: `Date.now()` is read when the page opens, not when the module loads
  withState(() => ({ ...initialState, nowMs: Date.now() })),
  withProps(() => ({
    appStore: inject(AppStore),
    firestore: inject(FIRESTORE),
    firestoreService: inject(FirestoreService),
    alertController: inject(AlertController),
    toastController: inject(ToastController),
    isBrowser: isPlatformBrowser(inject(PLATFORM_ID)),
    i18n: inject(I18nService).translateAll(AOC_GEMINI_I18N_KEYS),
    streams: [] as Subscription[],
    /** the minute tick; held apart from the streams, which a retry replaces */
    ticker: { id: undefined as ReturnType<typeof setInterval> | undefined, wait: undefined as ReturnType<typeof setTimeout> | undefined, started: false },
  })),

  withComputed(store => {
    const isOperator = computed(() => store.appStore.tenantId() === OPERATOR_TENANT_ID);
    const month = computed(() => geminiUtcMonth(store.nowMs()));
    // no document for the current month yet: nothing was counted, which is a real 0 and not a gap
    const usage = computed<Partial<GeminiUsageDoc>>(() => store.usageDocs().find(d => d.month === month())?.usage ?? {});
    const costUsd = computed(() => (typeof usage().costUsd === 'number' ? (usage().costUsd as number) : 0));
    const costChf = computed(() => usdToChf(costUsd(), store.control()));
    const limitChf = computed(() => geminiLimitChf(store.control(), month()));
    const featureRows = computed(() => geminiFeatureRows(usage(), store.control()));
    const projectionChf = computed(() => geminiProjectionChf(costUsd(), store.control(), store.nowMs()));
    return {
      isOperator,
      month,
      usage,
      costChf,
      limitChf,
      failed: computed(() => store.controlLoad() === 'failed' || store.usageLoad() === 'failed'),
      loaded: computed(() => store.controlLoad() === 'ready' && store.usageLoad() === 'ready'),
      status: computed(() => geminiStatus(store.control(), usage(), month())),
      raisedLimitChf: computed(() => geminiRaisedLimit(store.control(), month())),
      progress: computed(() => geminiProgress(costChf(), limitChf())),
      projectionChf,
      projectionOver: computed(() => {
        const projection = projectionChf();
        return projection !== undefined && limitChf() > 0 && projection > limitChf();
      }),
      featureRows,
      callsThisMonth: computed(() => featureRows().reduce((total, row) => total + row.calls, 0)),
      tenantRows: computed(() => geminiTenantRows(usage(), store.control(), store.tenantNames())),
      previousRows: computed<GeminiMonthRow[]>(() => geminiPreviousMonths(store.usageDocs(), month(), store.control())),
      indexedDocuments: computed(() => (typeof usage().indexedDocuments === 'number' ? (usage().indexedDocuments as number) : 0)),
      unpricedModels: computed(() => (Array.isArray(usage().unpricedModels) ? (usage().unpricedModels as unknown[]).filter((m): m is string => typeof m === 'string' && m.length > 0) : [])),
      refusedDays: computed(() => geminiRefusedDays(usage(), month())),
    };
  }),

  withComputed(store => ({
    /** The limit is reached or passed: unblocking then needs a higher limit for this month. */
    limitReached: computed(() => geminiLimitReached(store.costChf(), store.limitChf())),
    featureLabel: computed(() => {
      const i18n = store.i18n;
      return {
        receipts: i18n.feature_receipts(),
        contracts: i18n.feature_contracts(),
        assistant: i18n.feature_assistant(),
        marketing: i18n.feature_marketing(),
        webExtract: i18n.feature_webExtract(),
      } satisfies Record<(typeof GEMINI_FEATURES)[number], string>;
    }),
  })),

  withMethods(store => {
    const callable = () =>
      httpsCallable<ControlRequest, { status: string }>(getFunctions(activeFirebaseApp(), 'europe-west6'), 'updateGeminiControl');

    const tell = (message: string) => notify(store.alertController, store.i18n.title(), message, store.i18n.ok());

    /** Sends one request; the live streams show the result. Returns what went wrong, or undefined when it worked. */
    async function send(req: ControlRequest, done: string): Promise<'amount' | 'limit-needed' | 'other' | undefined> {
      try {
        await callable()(req);
      } catch (e) {
        const reason = geminiControlErrorReason(e);
        if (reason === 'other') console.warn('AocGeminiStore: updateGeminiControl failed', e);
        return reason;
      }
      await showToast(store.toastController, done);
      return undefined;
    }

    /** Asks for the higher limit of this month and sends the unblock with it. */
    async function unblockWithLimit(): Promise<void> {
      const i18n = store.i18n;
      const text = await okrPrompt(
        store.alertController, fill(i18n.unblock_header(), { cost: formatChf(store.costChf()) }), i18n.unblock_placeholder(),
        i18n.save(), i18n.cancel(), undefined, 'text');
      if (text === undefined) return;
      const limitChf = parseChfAmount(text);
      if (limitChf === undefined || limitChf <= store.costChf()) {
        await tell(limitChf === undefined ? i18n.error_amount() : i18n.error_limit());
        return;
      }
      const failure = await send({ action: 'unblock', limitChf }, i18n.done_unblock());
      if (failure) await tell(failure === 'amount' ? i18n.error_limit() : i18n.error_other());
    }

    /** Runs a change with the buttons disabled until it is over. */
    async function exclusive(work: () => Promise<void>): Promise<void> {
      if (store.busy()) return;
      patchState(store, { busy: true });
      try {
        await work();
      } finally {
        patchState(store, { busy: false });
      }
    }

    /** Cached data may be shown; an absent document or empty list from the cache alone is not an answer. */
    function settle(current: LoadState, hasData: boolean, fromCache: boolean): LoadState {
      const next = geminiLoadState(hasData, fromCache);
      return next === 'ready' ? 'ready' : current === 'failed' ? 'failed' : 'loading';
    }

    function subscribe(): void {
      store.streams.splice(0).forEach(s => s.unsubscribe());
      clearTimeout(store.ticker.wait);
      patchState(store, { controlLoad: 'loading', usageLoad: 'loading' });
      // no answer from the server in time (offline): say so, and fill in when it comes after all
      store.ticker.wait = setTimeout(() => patchState(store, state => ({
        controlLoad: state.controlLoad === 'loading' ? 'failed' : state.controlLoad,
        usageLoad: state.usageLoad === 'loading' ? 'failed' : state.usageLoad,
      })), SERVER_WAIT_MS);
      store.streams.push(
        fromRef(doc(store.firestore, GeminiControlCollection, GeminiControlKey), { includeMetadataChanges: true }).subscribe({
          next: snap => patchState(store, state => ({
            control: snap.exists() && isRecord(snap.data()) ? (snap.data() as Partial<GeminiControlDoc>) : undefined,
            controlLoad: settle(state.controlLoad, snap.exists(), snap.metadata.fromCache),
          })),
          error: e => {
            console.warn('AocGeminiStore: could not read the control document', e);
            patchState(store, { controlLoad: 'failed' });
          },
        }),
        fromRef(query(collection(store.firestore, GeminiUsageCollection), orderBy('month', 'desc'), limit(12)), { includeMetadataChanges: true }).subscribe({
          next: snap => patchState(store, state => ({
            usageDocs: snap.docs.map(d => ({ month: d.id, usage: d.data() as Partial<GeminiUsageDoc> })),
            usageLoad: settle(state.usageLoad, !snap.empty, snap.metadata.fromCache),
          })),
          error: e => {
            console.warn('AocGeminiStore: could not read the usage documents', e);
            patchState(store, { usageLoad: 'failed' });
          },
        }),
      );
    }

    return {
      subscribe,

      async changeBudget(): Promise<void> {
        await exclusive(async () => {
          const i18n = store.i18n;
          const raised = store.raisedLimitChf();
          const budget = store.control()?.budgetChf;
          const header = raised ? fill(i18n.budget_header_raised(), { limit: formatChf(raised) }) : i18n.budget_header();
          const text = await okrPrompt(
            store.alertController, header, i18n.budget_placeholder(), i18n.save(), i18n.cancel(),
            typeof budget === 'number' && budget > 0 ? String(budget) : undefined, 'text');
          if (text === undefined) return;
          const budgetChf = parseChfAmount(text);
          if (budgetChf === undefined) {
            await tell(i18n.error_amount());
            return;
          }
          const failure = await send({ action: 'budget', budgetChf }, i18n.done_budget());
          if (failure) await tell(failure === 'amount' ? i18n.error_amount() : i18n.error_other());
        });
      },

      async block(): Promise<void> {
        await exclusive(async () => {
          const i18n = store.i18n;
          if (!(await confirm(store.alertController, i18n.block_confirm(), i18n.block_confirm_ok(), i18n.cancel(), true))) return;
          const failure = await send({ action: 'block' }, i18n.done_block());
          if (failure) await tell(i18n.error_other());
        });
      },

      async unblock(): Promise<void> {
        await exclusive(async () => {
          if (store.limitReached()) return unblockWithLimit();
          const failure = await send({ action: 'unblock' }, store.i18n.done_unblock());
          // the server saw the limit reached before this page did
          if (failure === 'limit-needed') return unblockWithLimit();
          if (failure) await tell(store.i18n.error_other());
        });
      },
    };
  }),

  withHooks({
    onInit(store) {
      patchState(store, { nowMs: Date.now() });
      if (!store.isBrowser) return;
      store.ticker.id = setInterval(() => patchState(store, { nowMs: Date.now() }), TICK_MS);
      // only the operator reads; the tenant id can arrive after this hook, so react to it
      effect(() => {
        if (!store.isOperator() || store.ticker.started) return;
        store.ticker.started = true;
        untracked(() => {
          store.subscribe();
          // the names are a nicety: without them a tenant shows under its id
          void loadTenantConfigs(store.firestoreService).then(
            configs => patchState(store, { tenantNames: Object.fromEntries(Object.entries(configs).map(([id, c]) => [id, c.appName ?? ''])) }),
            e => console.warn('AocGeminiStore: could not load the tenant names', e),
          );
        });
      });
    },
    onDestroy(store) {
      store.streams.splice(0).forEach(s => s.unsubscribe());
      clearInterval(store.ticker.id);
      clearTimeout(store.ticker.wait);
    },
  }),
);
