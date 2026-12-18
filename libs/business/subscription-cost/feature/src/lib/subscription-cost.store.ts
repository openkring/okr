import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { catchError, combineLatest, map, of } from 'rxjs';

import { ContractService } from '@okr/business-contract-data-access';
import { ContractStore } from '@okr/business-contract-feature';
import { coalesceContract, newSubscriptionTerms } from '@okr/business-contract-util';
import { CostEntryService } from '@okr/business-subscription-cost-data-access';
import {
  availableSegments,
  cancelledEndDate,
  contractTotal,
  CostCard,
  CostDetail,
  CostDriver,
  CostSegmentFilter,
  costView,
  dropStaleApiEntries,
  cycleText,
  effectiveEntries,
  filterBySegment,
  forecastEntries,
  isBillingCycle,
  isCancelled,
  itemSeries,
  lastMonths,
  latestCompleteMonth,
  latestSync,
  MissingCostCard,
  missingProcessors,
  monthKey,
  monthlyTotals,
  monthRows,
  nextMonths,
  planEstimates,
  providerAvatarKey,
  providerName,
  safeHttpsUrl,
  segmentOf,
  sortCostCards,
  SUBSCRIPTION_COST_I18N_KEYS,
  SubscriptionCostI18n,
  topDrivers,
} from '@okr/business-subscription-cost-util';
import { ExchangeRateService } from '@okr/finance-exchange-rate-data-access';
import { PROCESSOR_CATALOGUE } from '@okr/security-processing-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { ContractModel, CostEntryModel, CostSegment, CurrencyCode, ExchangeRateModel } from '@okr/shared-models';
import { AlertService, resourceParams } from '@okr/shared-util-angular';
import { convertDateFormatToString, DateFormat, debugListLoaded, fill, hasRole, zurichStoreDate } from '@okr/shared-util-core';

/** Number of months on the dashboard: 12 complete months plus the current month-to-date. */
const MONTH_COUNT = 13;
/** Months the trend graph looks ahead, after the current month (with the cancellations). */
const FORECAST_MONTHS = 6;

export type SubscriptionCostState = {
  segment: CostSegmentFilter;
  selectedContractKey: string;
  isSyncing: boolean;
  /** Europe/Zurich StoreDate, fixed when the page opens. */
  today: string;
};

const CATALOGUE_NAMES = new Map(PROCESSOR_CATALOGUE.map(e => [e.key, e.name]));
const CATALOGUE_DPA = new Map(PROCESSOR_CATALOGUE.map(e => [e.key, e.dpaUrl]));

function viewDate(storeDate: string): string {
  return storeDate ? convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.ViewDate, false) : '';
}

/**
 * «Plattformkosten» (spec 1.198 §7.1): monthly cost per subscription contract.
 *
 * `entries` is the one effective list every figure is built from: the stored entries reduced by
 * source priority (`effectiveEntries`) plus the plan estimates of the complete months without an
 * actual entry. The current month is never estimated: it shows what the APIs report so far (§12 Q7).
 *
 * ContractStore must be provided next to this store (the page does): «Abo erfassen» reuses its
 * contract edit modal.
 */
export const SubscriptionCostStore = signalStore(
  withState<SubscriptionCostState>({ segment: 'all', selectedContractKey: '', isSyncing: false, today: zurichStoreDate() }),
  withProps(() => ({
    appStore: inject(AppStore),
    alertService: inject(AlertService),
    contractService: inject(ContractService),
    contractStore: inject(ContractStore),
    costEntryService: inject(CostEntryService),
    exchangeRateService: inject(ExchangeRateService),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(SUBSCRIPTION_COST_I18N_KEYS) as SubscriptionCostI18n,
  })),

  withComputed((state) => {
    const currentMonth = computed(() => monthKey(state.today()));
    const months = computed(() => lastMonths(currentMonth(), MONTH_COUNT));
    return {
      currentUser: computed(() => state.appStore.currentUser()),
      tenantId: computed(() => state.appStore.tenantId()),
      isAdmin: computed(() => hasRole('admin', state.appStore.currentUser())),
      currentMonth,
      months,
      completeMonths: computed(() => months().slice(0, -1)),
      /** The current month (as a full month) and the months after it. */
      forecastMonths: computed(() => [currentMonth(), ...nextMonths(currentMonth(), FORECAST_MONTHS)]),
      latestMonth: computed(() => latestCompleteMonth(state.today())),
    };
  }),

  withProps((store) => ({
    contractsResource: rxResource({
      params: resourceParams(() => ({ isAdmin: store.isAdmin(), tenantId: store.tenantId() })),
      stream: ({ params }) => {
        if (!params.isAdmin) return of({ items: [] as ContractModel[], failed: false });
        // Checked: a failed listener must not read as «no subscriptions» (same as the contract list)
        return store.contractService.listStaffChecked(true).pipe(
          map(({ items, failed }) => ({ items: items.filter(c => c.contractType === 'subscription').map(coalesceContract), failed })),
        );
      },
    }),
    entriesResource: rxResource({
      params: resourceParams(() => ({ isAdmin: store.isAdmin(), tenantId: store.tenantId(), fromMonth: store.months()[0] })),
      stream: ({ params }) => {
        if (!params.isAdmin || !params.tenantId) return of([] as CostEntryModel[]);
        return store.costEntryService.list(params.tenantId, params.fromMonth).pipe(
          debugListLoaded<CostEntryModel>('SubscriptionCostStore.entries', store.currentUser()),
        );
      },
    }),
  })),

  withComputed((state) => {
    const contracts = computed(() => (state.contractsResource.hasValue() ? state.contractsResource.value()?.items : undefined) ?? []);
    return {
      contracts,
      /** the contracts listener failed (e.g. denied): not the same as «no subscriptions» */
      loadFailed: computed(() => state.contractsResource.hasValue() && !!state.contractsResource.value()?.failed),
      actualEntries: computed(() => (state.entriesResource.hasValue() ? state.entriesResource.value() : undefined) ?? []),
      /** The foreign currencies of the subscriptions, sorted (a stable resource key). */
      currencies: computed(() => [...new Set(contracts().map(c => c.value?.currency).filter((c): c is string => !!c && c !== 'CHF'))].sort()),
      isLoading: computed(() =>
        (state.contractsResource.isLoading() && !state.contractsResource.hasValue())
        || (state.entriesResource.isLoading() && !state.entriesResource.hasValue())),
    };
  }),

  withProps((store) => ({
    /** `1 fromCurrency = rate CHF`. A missing rate only drops that estimate (planEstimates). */
    ratesResource: rxResource({
      params: resourceParams(() => ({ currencies: store.currencies() })),
      stream: ({ params }) => {
        if (params.currencies.length === 0) return of([] as ExchangeRateModel[]);
        return combineLatest(params.currencies.map(currency =>
          store.exchangeRateService.listForPair(currency as CurrencyCode, 'CHF' as CurrencyCode).pipe(catchError(() => of([] as ExchangeRateModel[]))),
        )).pipe(map(lists => lists.flat()));
      },
    }),
  })),

  withComputed((state) => {
    const rates = computed(() => (state.ratesResource.hasValue() ? state.ratesResource.value() : undefined) ?? []);
    // api entries of a contract that no longer syncs from the provider would block its plan estimates
    const actual = computed(() => dropStaleApiEntries(state.actualEntries(), state.contracts()));
    const allEntries = computed(() => [
      ...effectiveEntries(actual()),
      ...planEstimates(state.contracts(), state.completeMonths(), actual(), rates()),
    ]);
    const view = computed(() => costView(allEntries(), state.contracts(), state.months(), state.latestMonth(), state.segment()));
    const forecast = computed(() => forecastEntries(state.contracts(), state.forecastMonths(), actual(), state.latestMonth(), rates()));
    return {
      segments: computed(() => availableSegments(state.contracts())),
      allEntries,
      /** Expected monthly totals of the selected segment: the current month as a full month, then the next months. */
      forecastTotals: computed(() => {
        const keys = new Set(filterBySegment(state.contracts(), state.segment()).map(c => c.okey));
        return monthlyTotals(forecast().filter(e => keys.has(e.contractKey)), state.contracts(), state.forecastMonths());
      }),
      view,
      viewContracts: computed(() => view().contracts),
      entries: computed(() => view().entries),
    };
  }),

  withComputed((state) => {
    const cards = computed<CostCard[]>(() => {
      const month = state.latestMonth();
      const entries = state.entries();
      return sortCostCards(state.viewContracts().map(c => {
        const own = entries.filter(e => e.contractKey === c.okey && e.month === month);
        const name = providerName(c, CATALOGUE_NAMES.get(c.subscription?.processorKey ?? '') ?? '');
        return {
          contractKey: c.okey,
          name,
          subtitle: c.name && c.name !== name ? c.name : '',
          avatarKey: providerAvatarKey(c),
          segment: segmentOf(c),
          plan: c.subscription?.plan ?? '',
          amountChf: contractTotal(entries, c.okey, month),
          isEstimate: own.length > 0 && own.every(e => e.source === 'plan'),
          isCancelled: isCancelled(c),
          endDate: viewDate(cancelledEndDate(c)),
        };
      }));
    });
    return {
      // the graph, the top 3 and the cards follow the segment filter; the KPIs never do (costView)
      totals: computed(() => state.view().totals),
      kpis: computed(() => state.view().kpis),
      cards,
      top3: computed<CostDriver[]>(() => {
        // the contract's own name tells two subscriptions of one provider apart («Google Cloud», «Google Play»)
        const names = new Map(cards().map(c => [c.contractKey, c.subtitle || c.name]));
        return topDrivers(state.entries(), state.contracts(), state.latestMonth(), 3)
          .filter(d => d.amountChf > 0)
          .map(d => ({ ...d, name: names.get(d.contractKey) ?? d.contractKey }));
      }),
      missing: computed<MissingCostCard[]>(() => state.segment() !== 'all'
        ? []
        : missingProcessors(PROCESSOR_CATALOGUE.map(e => e.key), state.contracts())
          .map(processorKey => ({ processorKey, name: CATALOGUE_NAMES.get(processorKey) ?? processorKey }))
          .sort((a, b) => a.name.localeCompare(b.name))),
    };
  }),

  withComputed((state) => ({
    selectedCard: computed(() => state.cards().find(c => c.contractKey === state.selectedContractKey())),
    selectedContract: computed(() => state.contracts().find(c => c.okey === state.selectedContractKey())),
  })),

  withComputed((state) => ({
    /** Everything the detail panel shows for the selected card; undefined when none is selected. */
    detail: computed<CostDetail | undefined>(() => {
      const contract = state.selectedContract();
      const card = state.selectedCard();
      if (!contract || !card) return undefined;
      const i18n = state.i18n;
      const terms = contract.subscription;
      const cycle = contract.billingCycle;
      const cycleLabel = isBillingCycle(cycle) ? i18n[`cycle_${cycle}`]() : cycle;
      const sync = latestSync(state.actualEntries(), contract.okey);
      const processorKey = terms?.processorKey ?? '';
      return {
        card,
        contractKey: contract.okey,
        plan: terms?.plan ?? '',
        cycle: cycleText(contract.value, cycle, cycleLabel, i18n.per_month()) || i18n.detail_no_price(),
        currency: contract.value?.currency ?? '',
        source: i18n[`costSource_${terms?.costSource ?? 'manual'}`](),
        lastSync: sync ? convertDateFormatToString(sync, DateFormat.StoreDateTime, DateFormat.ViewDateTime, false) : i18n.detail_never(),
        // https only: ion-button is a custom element, Angular does not sanitize its [href]
        billingUrl: safeHttpsUrl(terms?.billingUrl),
        dpaUrl: safeHttpsUrl(processorKey ? CATALOGUE_DPA.get(processorKey) : terms?.dpaUrl),
        months: state.completeMonths(),
        items: itemSeries(state.allEntries(), contract.okey, state.completeMonths()),
        rows: monthRows(state.allEntries(), contract.okey, state.months()).reverse(),
      };
    }),
  })),

  withMethods((store) => ({
    setSegment(segment: CostSegmentFilter): void {
      patchState(store, { segment });
      const selected = store.selectedContract();
      if (selected && segment !== 'all' && segmentOf(selected) !== segment) patchState(store, { selectedContractKey: '' });
    },

    /** Tapping the selected card again closes the detail. */
    select(contractKey: string): void {
      patchState(store, { selectedContractKey: store.selectedContractKey() === contractKey ? '' : contractKey });
    },

    /** «Aktualisieren»: runs the GCP sync now; the entries listener picks up the result. */
    async refresh(): Promise<void> {
      if (store.isSyncing() || !store.isAdmin()) return;
      patchState(store, { isSyncing: true });
      try {
        const result = await store.costEntryService.syncGcpNow();
        await store.alertService.showToast(fill(store.i18n.refresh_conf(), { contracts: result.contracts, written: result.written }));
      } catch (error) {
        console.error('SubscriptionCostStore.refresh', error);
        await store.alertService.showToast(store.i18n.refresh_error());
      } finally {
        patchState(store, { isSyncing: false });
      }
    },

    /**
     * «Abo erfassen» (a grey card or the toolbar): the contract edit modal, preset to a subscription
     * of that processor. The contracts listener shows the new card once it is saved.
     */
    async addSubscription(processorKey = ''): Promise<void> {
      const contract = new ContractModel(store.tenantId());
      contract.contractType = 'subscription';
      contract.subscription = { ...newSubscriptionTerms(), processorKey };
      contract.name = processorKey ? (CATALOGUE_NAMES.get(processorKey) ?? '') : '';
      await store.contractStore.edit(contract, false);
    },

    segmentLabel(segment: CostSegment | 'all'): string {
      return store.i18n[`segment_${segment}`]();
    },
  })),
);
