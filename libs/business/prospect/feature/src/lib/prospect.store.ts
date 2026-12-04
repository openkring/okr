import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { PartnerSegment, ProspectModel, ProspectStage, ProspectStatus } from '@okr/shared-models';
import { debugListLoaded, nameMatches } from '@okr/shared-util-core';
import { AlertService } from '@okr/shared-util-angular';

import { PartnerService } from '@okr/business-partner-data-access';
import { ProspectService } from '@okr/business-prospect-data-access';
import { PROSPECT_I18N_KEYS, countByStage, isDue, isInPool, prospectStage, stageChangeText } from '@okr/business-prospect-util';

export type ProspectState = {
  searchTerm: string;
  isRevoking: boolean;
  stageFilter: ProspectStage | 'all' | 'due' | 'withdrawn';
  segmentFilter: PartnerSegment | 'all';
};

const initialState: ProspectState = {
  searchTerm: '',
  isRevoking: false,
  stageFilter: 'all',
  segmentFilter: 'all',
};

export const ProspectStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    alertService: inject(AlertService),
    prospectService: inject(ProspectService),
    partnerService: inject(PartnerService),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(PROSPECT_I18N_KEYS),
  })),
  withProps((store) => ({
    prospectsResource: rxResource({
      params: () => ({ currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => store.prospectService.list().pipe(
        debugListLoaded<ProspectModel>('ProspectStore.prospects', params.currentUser),
      ),
    }),
    // Same lookup as the metering ledger: a claim stores a `partnerKey`, and a key is not a
    // name anyone can act on.
    partnersResource: rxResource({
      params: () => ({ currentUser: store.appStore.currentUser() }),
      stream: () => store.partnerService.list(),
    }),
  })),

  withComputed((state) => ({
    prospects: computed(() => state.prospectsResource.value() ?? []),
    isLoading: computed(() => state.prospectsResource.isLoading()),
    currentUser: computed(() => state.appStore.currentUser()),
    partnerNames: computed(() => new Map(
      (state.partnersResource.value() ?? []).map(p => [p.okey, p.name]))),
  })),

  withComputed((state) => ({
    // Withdrawn leads are hidden everywhere except in their own filter.
    filteredProspects: computed(() => {
      const filter = state.stageFilter();
      const segment = state.segmentFilter();
      return state.prospects().filter(p => {
        if (!nameMatches(p.index, state.searchTerm())) return false;
        if (segment !== 'all' && p.segment !== segment) return false;
        if (filter === 'withdrawn') return p.status === 'withdrawn';
        if (p.status === 'withdrawn') return false;
        if (filter === 'all') return true;
        if (filter === 'due') return isDue(p);
        return prospectStage(p) === filter;
      });
    }),
    stageCounts: computed(() => countByStage(state.prospects().filter(p => p.status !== 'withdrawn'))),
    dueCount: computed(() => state.prospects().filter(p => isDue(p)).length),
    // Not `status === 'open'`: a claim whose three months have elapsed is back in the pool the
    // moment it expires, whether or not anything has rewritten its status (C5 §3). The count in
    // the header has to agree with what a partner's `listProspects` actually returns.
    poolCount: computed(() => state.prospects().filter(p => isInPool(p)).length),
  })),

  withMethods((store) => ({
    setSearchTerm(searchTerm: string) { patchState(store, { searchTerm }); },

    setStageFilter(stageFilter: ProspectState['stageFilter']) { patchState(store, { stageFilter }); },
    setSegmentFilter(segmentFilter: ProspectState['segmentFilter']) { patchState(store, { segmentFilter }); },

    reload() { store.prospectsResource.reload(); },

    partnerName(partnerKey: string): string {
      return partnerKey ? (store.partnerNames().get(partnerKey) ?? partnerKey) : '';
    },

    statusLabel(status: ProspectStatus): string {
      switch (status) {
        case 'claimed':   return store.i18n.status_claimed();
        case 'converted': return store.i18n.status_converted();
        case 'expired':   return store.i18n.status_expired();
        case 'withdrawn': return store.i18n.status_withdrawn();
        default:          return store.i18n.status_open();
      }
    },

    stageLabels(): Record<ProspectStage, string> {
      return {
        new: store.i18n.stage_new(),
        contacted: store.i18n.stage_contacted(),
        demo: store.i18n.stage_demo(),
        trial: store.i18n.stage_trial(),
        customer: store.i18n.stage_customer(),
        lost: store.i18n.stage_lost(),
      };
    },

    /**
     * Move a lead to another stage and record it as a `system` entry on its timeline.
     * `customer` is never client-settable (the rules deny it; it follows an observed conversion).
     */
    async setStage(p: ProspectModel, stage: ProspectStage): Promise<void> {
      const from = prospectStage(p);
      if (from === stage) return;
      if (stage === 'customer') {
        store.alertService.error(store.i18n.stage_customer_error());
        return;
      }
      try {
        await store.prospectService.updateCrm(p, { stage });
      } catch (error) {
        console.error('ProspectStore.setStage: stage write failed', error);
        store.alertService.error(store.i18n.stage_error());
        return;
      }
      // The stage is saved; a missing timeline entry is a separate, lesser failure.
      const commentKey = await store.prospectService.addActivity(
        p.okey, 'system', stageChangeText(from, stage, this.stageLabels()), store.appStore.currentUser());
      if (!commentKey) {
        console.error(`ProspectStore.setStage: timeline entry for ${p.okey} was not saved`);
        store.alertService.error(store.i18n.timeline_error());
      }
    },

    async setNextStep(p: ProspectModel, text: string, date: string): Promise<void> {
      try {
        await store.prospectService.updateCrm(p, { nextStep: text, nextStepDate: date });
      } catch (error) {
        console.error('ProspectStore.setNextStep failed', error);
        store.alertService.error(store.i18n.next_step_error());
      }
    },

    /**
     * C5 §7 — a revocation beats an active claim, immediately.
     *
     * The partner is named back to the admin rather than mailed automatically: the partner became
     * an independent controller the moment they received the lead (Vertragswerk Teil III.2), so
     * what is owed them is a notice that contact must stop — their own copy is their own erasure
     * duty, and bkaiser cannot delete data in a partner's installation.
     */
    async revoke(prospect?: ProspectModel): Promise<void> {
      if (!prospect || store.isRevoking()) return;
      const ok = await store.alertService.confirm(store.i18n.revoke_confirm(), true);
      if (ok !== true) return;
      patchState(store, { isRevoking: true });
      try {
        const result = await store.prospectService.revoke(prospect.okey);
        await store.alertService.showToast(store.i18n.revoke_conf());
        if (result.partnerToNotify) {
          await store.alertService.confirm(`${store.i18n.revoke_notify()} ${result.partnerName}`, false);
        }
        this.reload();
      } catch (error) {
        store.alertService.error(`${store.i18n.revoke_error()} ${error}`);
      } finally {
        patchState(store, { isRevoking: false });
      }
    },
  })),
);
