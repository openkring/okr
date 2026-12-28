import { computed, inject, Injector } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ActionSheetController, AlertController, ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';

import { AiConsentService, AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import {
  ActivityType, AddressCollection, ProspectMilestoneKind, CategoryListModel, AddressModel, NewsletterSubscriptionCollection, NewsletterSubscriptionModel, PartnerSegment, PROSPECT_STAGES, ProspectModel, ProspectStage, ProspectStatus,
  SectionCollection, SectionModel,
} from '@okr/shared-models';
import { DateFormat, debugListLoaded, fill, getSystemQuery, getTodayStr, hasRole, nameMatches, safeStructuredClone } from '@okr/shared-util-core';
import {
  AlertService, AppNavigationService, createActionSheetButton, createActionSheetOptions, navigateByUrl, okrPrompt,
} from '@okr/shared-util-angular';

import { PartnerService } from '@okr/business-partner-data-access';
import { MarketingAgentError, MarketingAgentService, ProspectService } from '@okr/business-prospect-data-access';
import {
  AgentDraft, AgentErrorKind, PLATFORM_TENANT, PROSPECT_SOURCE_CATEGORY, PROSPECT_STAGE_CATEGORY, buildSourceCategory, buildStageCategory, sourceLabelsOf, sourceOptions, stageLabelsOf, stageOptions, AgentNewsletterBlock, EnrichmentChoice, FOLLOW_UP_KINDS, FollowUpKind, PROSPECT_I18N_KEYS, countByStage, isAgentAllowed, isDue, isStageChangeable,
  isInPool, isHiddenProspect, prospectBoard, milestoneKindLabel, milestonesOf, newsletterArticleOptions, newsletterMailBlocks, newsletterState, prospectStage, sortByNextStep, stageChangeText,
} from '@okr/business-prospect-util';
import { articlesToInsert } from '@okr/cms-section-util';
import { activeSubscribers } from '@okr/relationship-newsletter-util';
import { createItemLabeler } from './prospect-item-labels';
import { AddressService } from '@okr/subject-address-data-access';
import { CategoryService } from '@okr/category-data-access';

export type ProspectState = {
  searchTerm: string;
  isRevoking: boolean;
  stageFilter: ProspectStage | 'all' | 'due' | 'withdrawn';
  segmentFilter: PartnerSegment | 'all';
  /** list or Kanban board */
  view: 'list' | 'board';
  /** the prospect of the detail page (`prospect/:prospectKey`); '' on the list */
  prospectKey: string;
};

/** The prospect's contact data as the agent sheets need it (admins read the vault directly). */
interface ProspectContacts { emails: string[]; phones: string[] }

const initialState: ProspectState = {
  searchTerm: '',
  isRevoking: false,
  stageFilter: 'all',
  segmentFilter: 'all',
  view: 'list',
  prospectKey: '',
};

export const ProspectStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    aiConsentService: inject(AiConsentService),
    alertService: inject(AlertService),
    prospectService: inject(ProspectService),
    partnerService: inject(PartnerService),
    marketingAgentService: inject(MarketingAgentService),
    addressService: inject(AddressService),
    i18nService: inject(I18nService),
    categoryService: inject(CategoryService),
    injector: inject(Injector),
    modalController: inject(ModalController),
    actionSheetController: inject(ActionSheetController),
    alertController: inject(AlertController),
    router: inject(Router),
    appNavigationService: inject(AppNavigationService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(PROSPECT_I18N_KEYS),
    itemLabeler: createItemLabeler(store.i18nService, store.injector),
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
    // the detail page's prospect, live — '' on the list
    prospectResource: rxResource({
      params: () => ({ key: store.prospectKey(), currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => params.key && params.currentUser ? store.prospectService.read(params.key) : of(undefined),
    }),
    // the detail page's newsletter line: subscriptions that came from this prospect's invitation
    subscriptionsResource: rxResource({
      params: () => ({ key: store.prospectKey(), tenantId: store.appStore.tenantId(), currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => params.key && params.currentUser && params.tenantId
        ? store.appStore.firestoreService.searchData<NewsletterSubscriptionModel>(NewsletterSubscriptionCollection, [
          { key: 'tenants', operator: 'array-contains', value: params.tenantId },
          { key: 'prospectKey', operator: '==', value: params.key },
        ], 'none')
        : of([] as NewsletterSubscriptionModel[]),
    }),
    partnersResource: rxResource({
      params: () => ({ currentUser: store.appStore.currentUser() }),
      stream: () => store.partnerService.list(),
    }),
  })),

  withComputed((state) => ({
    /** every prospect, the hidden effort total included — only the effort chart reads this */
    allProspects: computed(() => state.prospectsResource.value() ?? []),
    prospects: computed(() => (state.prospectsResource.value() ?? []).filter(p => !isHiddenProspect(p))),
    isLoading: computed(() => state.prospectsResource.isLoading()),
    prospect: computed(() => state.prospectResource.value()),
    isProspectLoading: computed(() => state.prospectResource.isLoading()),
    newsletterState: computed(() => newsletterState(state.subscriptionsResource.value() ?? [])),
    currentUser: computed(() => state.appStore.currentUser()),
    /** true in the platform tenant, where claim/partner, agent actions, Versand and the user chart show (spec 1.209 §4.10) */
    isPlatform: computed(() => state.appStore.tenantId() === PLATFORM_TENANT),
    /** the six stages in the tenant's order, with icon, colour and hidden flag (code defaults without a category) */
    stageOptionList: computed(() => {
      const cat = state.appStore.tryGetCategory(PROSPECT_STAGE_CATEGORY);
      return stageOptions(cat, stageLabelsOf(state.i18n), state.itemLabeler(cat));
    }),
    sourceOptionList: computed(() => {
      const cat = state.appStore.tryGetCategory(PROSPECT_SOURCE_CATEGORY);
      return sourceOptions(cat, sourceLabelsOf(state.i18n), state.itemLabeler(cat));
    }),
    partnerNames: computed(() => new Map(
      (state.partnersResource.value() ?? []).map(p => [p.okey, p.name]))),
  })),

  withComputed((state) => ({
    // Withdrawn leads are hidden everywhere except in their own filter.
    filteredProspects: computed(() => {
      const filter = state.stageFilter();
      const segment = state.segmentFilter();
      const matching = state.prospects().filter(p => {
        if (!nameMatches(p.index, state.searchTerm())) return false;
        if (segment !== 'all' && p.segment !== segment) return false;
        if (filter === 'withdrawn') return p.status === 'withdrawn';
        if (p.status === 'withdrawn') return false;
        if (filter === 'all') return true;
        if (filter === 'due') return isDue(p);
        return prospectStage(p) === filter;
      });
      // «Fällig» is worked from the oldest due date down
      return filter === 'due' ? sortByNextStep(matching) : matching;
    }),
    stageCounts: computed(() => countByStage(state.prospects().filter(p => p.status !== 'withdrawn'))),
    dueCount: computed(() => state.prospects().filter(p => isDue(p)).length),
    // Not `status === 'open'`: a claim whose three months have elapsed is back in the pool the
    // moment it expires, whether or not anything has rewritten its status (C5 §3). The count in
    // the header has to agree with what a partner's `listProspects` actually returns.
    poolCount: computed(() => state.prospects().filter(p => isInPool(p)).length),
  })),

  withComputed((state) => ({
    /** Kanban columns over the searched / segment-filtered leads (the board ignores the stage chips) */
    boardColumns: computed(() => prospectBoard(state.filteredProspects(), state.stageOptionList())),
  })),

  withMethods((store) => ({
    setSearchTerm(searchTerm: string) { patchState(store, { searchTerm }); },

    setStageFilter(stageFilter: ProspectState['stageFilter']) { patchState(store, { stageFilter }); },
    /** The board shows every stage, so a stage chip filter is dropped when switching to it. */
    setView(view: ProspectState['view']) {
      patchState(store, view === 'board' ? { view, stageFilter: 'all' } : { view });
    },
    setSegmentFilter(segmentFilter: ProspectState['segmentFilter']) { patchState(store, { segmentFilter }); },
    setProspectKey(prospectKey: string) { patchState(store, { prospectKey }); },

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

    segmentLabel(segment: PartnerSegment): string {
      switch (segment) {
        case 'alumni': return store.i18n.segment_alumni();
        case 'steg':   return store.i18n.segment_steg();
        case 'coop':   return store.i18n.segment_coop();
        case 'kmu':    return store.i18n.segment_kmu();
        case 'foundation': return store.i18n.segment_foundation();
        default:       return store.i18n.segment_club();
      }
    },

    stageLabels(): Record<ProspectStage, string> {
      return stageLabelsOf(store.i18n);
    },

    /**
     * Open the category editor for `prospect_stage` or `prospect_source`. A tenant without the list gets
     * it created from the code defaults first (admin action, through the category service), so the editor
     * always has something to edit.
     */
    async editCategory(name: typeof PROSPECT_STAGE_CATEGORY | typeof PROSPECT_SOURCE_CATEGORY): Promise<void> {
      const user = store.appStore.currentUser();
      if (!hasRole('admin', user)) return;
      const tenantId = store.appStore.tenantId();
      let cat: CategoryListModel | undefined = store.appStore.tryGetCategory(name);
      if (!cat) {
        const draft = name === PROSPECT_STAGE_CATEGORY ? buildStageCategory(tenantId) : buildSourceCategory(tenantId);
        const key = await store.categoryService.create(draft, user);
        if (!key) {
          store.alertService.error(store.i18n.category_error());
          return;
        }
        store.appStore.reloadCategories();
        cat = { ...draft, okey: key };
      }
      // lazily: the category editor stays out of this lib's eager bundle, and its store needs its own injector
      const { CategoryStore } = await import('@okr/category-feature');
      const categoryStore = Injector.create({ providers: [CategoryStore], parent: store.injector }).get(CategoryStore);
      await categoryStore.edit(cat, false);
    },

    /**
     * Move a lead to another stage and record it as a `system` entry on its timeline.
     * Any of the six stages may be set by an admin, `customer` included (spec 1.209 §4.2).
     */
    async setStage(p: ProspectModel, stage: ProspectStage): Promise<void> {
      if (!isStageChangeable(p)) return;   // withdrawn or archived: the stage is fixed (a converted lead may change)
      const from = prospectStage(p);
      if (from === stage) return;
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
      if (!store.isPlatform()) return;   // partner claim and consent withdrawal exist in the platform tenant only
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

  // spec 1.192 §5.5 / §6.5: create, edit, page and the agent actions
  withMethods((store) => {
    const currentUser = () => store.appStore.currentUser();

    /** The plain message of a failed agent call (never the server's technical text). */
    const agentMessage = (kind: AgentErrorKind): string => {
      switch (kind) {
        case 'quota': return store.i18n.agent_error_quota();
        case 'not_allowed': return store.i18n.agent_error_not_allowed();
        case 'website': return store.i18n.agent_error_website();
        case 'url': return store.i18n.agent_error_url();
        default: return store.i18n.agent_error_other();
      }
    };

    /** Wraps a callable so the sheet gets an Error with the plain message. */
    const runAgent = <T extends AgentDraft>(call: () => Promise<T>) => async (): Promise<T> => {
      try {
        return await call();
      } catch (error) {
        console.error('ProspectStore: marketing agent call failed', error);
        throw new Error(agentMessage(error instanceof MarketingAgentError ? error.kind : 'other'));
      }
    };

    /** The prospect's live e-mails and phones, favourite first. Admins read `addresses` directly. */
    const loadContacts = async (p: ProspectModel): Promise<ProspectContacts> => {
      const query = getSystemQuery(p.tenants[0] ?? store.appStore.tenantId());
      query.push({ key: 'parentKey', operator: '==', value: `prospect.${p.okey}` });
      const addresses = await store.appStore.firestoreService.getDataOnce<AddressModel>(AddressCollection, query, 'none');
      const sorted = [...addresses].sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite));
      return {
        emails: sorted.filter(a => a.addressChannel === 'email' && a.email).map(a => a.email),
        phones: sorted.filter(a => a.addressChannel === 'phone' && a.phone).map(a => a.phone),
      };
    };

    /** Every action of the marketing agent goes through here, so the AI question comes before each of them. */
    const openAgentSheet = async (componentProps: Record<string, unknown>) => {
      const aiAllowed = await store.aiConsentService.ensure();
      // dynamic: the modal lib is only needed when a sheet opens (and keeps the store ↔ modal edge one-way)
      const { AgentResultModal } = await import('./agent-result.modal');
      const modal = await store.modalController.create({ component: AgentResultModal, componentProps: { ...componentProps, aiAllowed } });
      await modal.present();
      return modal.onWillDismiss();
    };

    const pickFromSheet = async <T extends string>(title: string, items: { value: T; label: string; icon: string }[]): Promise<T | undefined> => {
      const options = createActionSheetOptions(title);
      const imgixBaseUrl = store.appStore.env.services.imgixBaseUrl;
      for (const item of items) options.buttons.push(createActionSheetButton(item.value, item.label, imgixBaseUrl, item.icon));
      options.buttons.push(createActionSheetButton('cancel', store.i18n.cancel(), imgixBaseUrl, 'cancel'));
      const sheet = await store.actionSheetController.create(options);
      await sheet.present();
      const { data } = await sheet.onDidDismiss();
      const action = data?.action as string | undefined;
      return action && action !== 'cancel' ? action as T : undefined;
    };

    /** Opens the Versand composer with the draft, addressed to this prospect alone (spec 1.192 §6.4). */
    const openFollowUpEditor = async (p: ProspectModel, email: string, subject: string, body: string): Promise<void> => {
      // the Versand lib is loaded only when a Versand starts: it carries the composer and its editor
      const { openBulkEmailFlow } = await import('@okr/content-pdf-template-feature');
      await openBulkEmailFlow({
        modalController: store.modalController,
        firestoreService: store.appStore.firestoreService,
        appStore: store.appStore,
        tenantId: store.appStore.tenantId(),
      }, [{ personKey: `prospect.${p.okey}`, name: p.contactName || p.name, email }],
      undefined, undefined, undefined,
      { subject, blocks: [{ id: crypto.randomUUID(), type: 'text', html: body }] });
    };

    /** The live newsletter groups of the tenant (`kind 'newsletter'`), by name. */
    const newsletterGroups = () => store.appStore.allGroupsAndChats()
      .filter(g => g.kind === 'newsletter' && !g.isArchived)
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      /**
       * Edit (or, with an empty okey, create) a prospect in the edit modal and save the result.
       * `preset` opens the form with some fields already changed (e.g. stage `lost`, which needs a reason).
       */
      async edit(p: ProspectModel, readOnly = false, preset: Partial<ProspectModel> = {}): Promise<void> {
        const { ProspectEditModal } = await import('./prospect-edit.modal');
        const modal = await store.modalController.create({
          component: ProspectEditModal,
          componentProps: {
            prospect: safeStructuredClone({ ...p, ...preset }),
            tenantId: store.appStore.tenantId(),
            currentUser: currentUser(),
            allTags: store.appStore.getTags('prospect'),
            readOnly,
            isPlatform: store.isPlatform(),
          },
        });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<ProspectModel>();
        if (role !== 'confirm' || !data || readOnly) return;
        if (!data.okey) {
          const key = await store.prospectService.createManual(data);
          if (key) store.prospectsResource.reload();
          return;
        }
        const from = prospectStage(p);
        try {
          await store.prospectService.updateCrm(p, data);
        } catch (error) {
          console.error('ProspectStore.edit: save failed', error);
          store.alertService.error(store.i18n.save_error());
          return;
        }
        const to = prospectStage(data);
        if (from !== to) {
          const commentKey = await store.prospectService.addActivity(
            p.okey, 'system', stageChangeText(from, to, store.stageLabels()), currentUser());
          if (!commentKey) store.alertService.error(store.i18n.timeline_error());
        }
      },

      /** A new lead entered by hand (spec 1.192 §5.5): `manual`, stage `new`. */
      async add(): Promise<void> {
        const p = new ProspectModel(store.appStore.tenantId());
        p.okey = '';
        p.source = 'manual';
        await this.edit(p);
      },

      async openPage(p: ProspectModel): Promise<void> {
        // the page's back button calls AppNavigationService.back(), which pops the top entry and
        // navigates to the one below -> seed the history so that it returns to the prospect list,
        // not to '/' (the dashboard).
        const url = `/prospect/${p.okey}`;
        store.appNavigationService.resetLinkHistory(store.router.url);
        store.appNavigationService.pushLink(url);
        await navigateByUrl(store.router, url);
      },

      /**
       * The contact person's page, opened from the prospect page: a deeper stack, so `pushLink` only (no reset).
       * «Back» returns to the prospect, and a second «back» to the list the prospect page was opened from.
       */
      async openPerson(personKey: string): Promise<void> {
        const url = `/person/${personKey}`;
        store.appNavigationService.pushLink(url);
        await navigateByUrl(store.router, url);
      },

      /** Stage picker. `lost` needs a reason, so it goes through the edit modal with the stage preset. */
      async chooseStage(p: ProspectModel): Promise<void> {
        if (!isStageChangeable(p)) return;
        const current = prospectStage(p);
        const stage = await pickFromSheet<ProspectStage>(store.i18n.as_stage(),
          store.stageOptionList().filter(o => !o.hidden && o.key !== current)
            .map(o => ({ value: o.key, label: o.label, icon: o.icon })));
        if (!stage) return;
        await this.chooseStageTo(p, stage);
      },

      /**
       * Move a lead to `to` (picker and board drop). `lost` needs a reason, so it goes through the edit
       * modal with the stage preset; cancelling it leaves the lead where it was.
       */
      async chooseStageTo(p: ProspectModel, to: ProspectStage): Promise<void> {
        if (!isStageChangeable(p)) return;
        if (to === 'lost') {
          await this.edit(p, false, { stage: 'lost' });
          return;
        }
        await store.setStage(p, to);
      },

      /** «Notiz / Anruf / Demo erfassen»: one line of text onto the timeline. */
      async recordActivity(p: ProspectModel, type: Extract<ActivityType, 'note' | 'call' | 'demo'>): Promise<void> {
        const header = type === 'call' ? store.i18n.record_call() : type === 'demo' ? store.i18n.record_demo() : store.i18n.record_note();
        // a lead with milestones asks which one the entry belongs to (none = the general timeline)
        let milestone: ProspectMilestoneKind | undefined;
        const present = milestonesOf(p);
        if (present.length > 0) {
          const choice = await pickFromSheet<string>(store.i18n.milestone_pick_title(), [
            { value: 'none', label: store.i18n.milestone_pick_none(), icon: 'note' },
            ...present.map(m => ({ value: m.kind, label: milestoneKindLabel(store.i18n, m.kind), icon: 'flag' })),
          ]);
          if (!choice) return;   // cancelled
          milestone = choice === 'none' ? undefined : choice as ProspectMilestoneKind;
        }
        const text = (await okrPrompt(store.alertController, header, store.i18n.record_placeholder(),
          store.i18n.record_ok(), store.i18n.cancel()))?.trim();
        if (!text) return;
        const key = await store.prospectService.addActivity(p.okey, type, text, currentUser(), milestone);
        if (!key) store.alertService.error(store.i18n.activity_error());
      },

      async summarize(p: ProspectModel): Promise<void> {
        if (!isAgentAllowed(p)) return;
        const { data, role } = await openAgentSheet({
          mode: 'summary', prospect: p,
          run: runAgent(() => store.marketingAgentService.summarize(p.okey)),
        });
        if (role !== 'confirm' || !data?.summary) return;
        try {
          await store.prospectService.updateCrm(p, { summary: data.summary, summaryAt: getTodayStr(DateFormat.StoreDateTime) });
        } catch (error) {
          console.error('ProspectStore.summarize: save failed', error);
          store.alertService.error(store.i18n.save_error());
        }
      },

      async draftFollowUp(p: ProspectModel): Promise<void> {
        if (!isAgentAllowed(p)) return;
        const { emails } = await loadContacts(p);
        // without an e-mail the draft could not be sent: do not spend agent quota on it
        if (emails.length === 0) {
          await store.alertService.notify(store.i18n.agent_title_follow_up(), store.i18n.agent_no_email());
          return;
        }
        const kindLabels: Record<FollowUpKind, string> = {
          'after-demo': store.i18n.kind_after_demo(),
          'after-call': store.i18n.kind_after_call(),
          'reminder': store.i18n.kind_reminder(),
        };
        const kind = await pickFromSheet<FollowUpKind>(store.i18n.kind_title(),
          FOLLOW_UP_KINDS.map(k => ({ value: k, label: kindLabels[k], icon: 'mail' })));
        if (!kind) return;
        const { data, role } = await openAgentSheet({
          mode: 'followUp', prospect: p, hasEmail: true,
          run: runAgent(() => store.marketingAgentService.draftFollowUp(p.okey, kind)),
        });
        if (role !== 'confirm' || !data) return;
        await openFollowUpEditor(p, emails[0], data.subject ?? '', data.body ?? '');
      },

      /**
       * «Zum Newsletter einladen»: pick a newsletter, confirm the address, then the server stores a pending sign-up
       * and mails the double-opt-in link. The address is read from `addresses` (admins may), like the follow-up
       * does; the server picks it again itself, so the dialog only names it.
       */
      async inviteToNewsletter(p: ProspectModel): Promise<void> {
        if (!isAgentAllowed(p)) return;
        const { emails } = await loadContacts(p);
        if (emails.length === 0) {
          await store.alertService.notify(store.i18n.as_newsletter(), store.i18n.agent_no_email());
          return;
        }
        const groups = newsletterGroups();
        if (groups.length === 0) {
          await store.alertService.notify(store.i18n.as_newsletter(), store.i18n.newsletter_no_group());
          return;
        }
        const groupKey = await pickFromSheet<string>(store.i18n.newsletter_title(),
          groups.map(g => ({ value: g.okey, label: g.name, icon: 'mail' })));
        if (!groupKey) return;
        const group = groups.find(g => g.okey === groupKey);
        const ok = await store.alertService.confirm(
          fill(store.i18n.newsletter_confirm(), { email: emails[0], group: group?.name ?? '' }), true);
        if (ok !== true) return;
        try {
          const { state } = await store.marketingAgentService.inviteToNewsletter(p.okey, groupKey);
          const message = state === 'already-subscribed' ? store.i18n.newsletter_already()
            : state === 'recently-invited' ? store.i18n.newsletter_recently() : store.i18n.newsletter_invited();
          await store.alertService.showToast(message);
        } catch (error) {
          console.error('ProspectStore.inviteToNewsletter failed', error);
          const kind = error instanceof MarketingAgentError ? error.kind : 'other';
          store.alertService.error(kind === 'no_group' ? store.i18n.newsletter_error_no_group()
            : kind === 'no_email' ? store.i18n.agent_no_email() : agentMessage(kind));
        }
      },

      /**
       * «Newsletter entwerfen» (list header): pick a newsletter, then the sheet offers the tenant's latest articles and a
       * hint; the agent drafts subject + blocks. Accepted, the Versand editor opens on the newsletter's active subscribers
       * with `groupKey` + `newsletter` (the server admits subscribers only and adds the unsubscribe link). Nothing is sent here.
       */
      async draftNewsletter(): Promise<void> {
        const groups = newsletterGroups();
        if (groups.length === 0) {
          await store.alertService.notify(store.i18n.as_draft_newsletter(), store.i18n.newsletter_no_group());
          return;
        }
        const groupKey = groups.length === 1 ? groups[0].okey : await pickFromSheet<string>(store.i18n.newsletter_title(),
          groups.map(g => ({ value: g.okey, label: g.name, icon: 'mail' })));
        const group = groups.find(g => g.okey === groupKey);
        if (!group) return;
        const tenantId = store.appStore.tenantId();
        const sections = await store.appStore.firestoreService.getDataOnce<SectionModel>(SectionCollection, getSystemQuery(tenantId), 'none');
        // published articles of this tenant only: `articlesToInsert` also admits `system` ones, which the server refuses
        const articles = newsletterArticleOptions(articlesToInsert(sections, currentUser(), tenantId)
          .filter(s => s.state === 'published' && (s.tenants ?? []).includes(tenantId)));
        const { data, role } = await openAgentSheet({
          mode: 'newsletter', articles, groupName: group.name,
          runNewsletter: async (articleKeys: string[], hint: string) => {
            try {
              return await store.marketingAgentService.draftNewsletter(group.okey, articleKeys, hint);
            } catch (error) {
              console.error('ProspectStore.draftNewsletter: marketing agent call failed', error);
              // the newsletter's own texts: there is no prospect here
              const kind = error instanceof MarketingAgentError ? error.kind : 'other';
              // the article text only for the article refusal; not an admin / not the platform tenant reads plain «not allowed»
              throw new Error(kind === 'article' ? store.i18n.newsletter_error_article()
                : kind === 'not_allowed' ? store.i18n.newsletter_error_not_allowed()
                : kind === 'no_group' ? store.i18n.newsletter_error_no_group() : agentMessage(kind));
            }
          },
        });
        if (role !== 'confirm' || !data) return;
        const blocks = newsletterMailBlocks((data.blocks ?? []) as AgentNewsletterBlock[], () => crypto.randomUUID());
        // the read rule needs `tenants array-contains` + `groupKey` (as NewsletterSubscriptionService.listByGroup)
        const subscriptions = await store.appStore.firestoreService.getDataOnce<NewsletterSubscriptionModel>(NewsletterSubscriptionCollection, [
          { key: 'tenants', operator: 'array-contains', value: tenantId },
          { key: 'groupKey', operator: '==', value: group.okey },
        ], 'none');
        const subscribers = activeSubscribers(subscriptions);
        await store.appStore.loadDirectory(subscribers.map(s => `person.${s.personKey}`));
        const recipients = subscribers.map(s => ({
          personKey: s.personKey,
          name: s.personName,
          email: store.appStore.getDirectoryEntry(`person.${s.personKey}`)?.favEmail ?? '',
        }));
        const { openBulkEmailFlow } = await import('@okr/content-pdf-template-feature');
        await openBulkEmailFlow({
          modalController: store.modalController,
          firestoreService: store.appStore.firestoreService,
          appStore: store.appStore,
          tenantId,
        }, recipients, undefined, undefined, group.okey, { newsletter: true, subject: data.subject ?? '', blocks });
      },

      async enrichFromWebsite(p: ProspectModel): Promise<void> {
        if (!isAgentAllowed(p)) return;
        const url = (await okrPrompt(store.alertController, store.i18n.agent_url_title(), store.i18n.agent_url_placeholder(),
          store.i18n.agent_continue(), store.i18n.cancel(), p.website, 'text'))?.trim();
        if (!url) return;
        const contacts = await loadContacts(p);
        const { data, role } = await openAgentSheet({
          mode: 'website', prospect: p, knownEmails: contacts.emails, knownPhones: contacts.phones,
          run: runAgent(() => store.marketingAgentService.enrichFromWebsite(p.okey, url)),
        });
        if (role !== 'confirm' || !data) return;
        const choice = data as EnrichmentChoice;
        if (Object.keys(choice.fields).length > 0) {
          try {
            await store.prospectService.updateCrm(p, { ...choice.fields, enrichedAt: getTodayStr(DateFormat.StoreDateTime) } as Partial<ProspectModel>);
          } catch (error) {
            console.error('ProspectStore.enrichFromWebsite: save failed', error);
            store.alertService.error(store.i18n.save_error());
          }
        }
        // contact data goes through AddressService (favourite handling, index), parentKey `prospect.<okey>`
        const tenantId = p.tenants[0] ?? store.appStore.tenantId();
        const newContacts: { channel: 'email' | 'phone'; value: string; first: boolean }[] = [];
        if (choice.email) newContacts.push({ channel: 'email', value: choice.email, first: contacts.emails.length === 0 });
        if (choice.phone) newContacts.push({ channel: 'phone', value: choice.phone, first: contacts.phones.length === 0 });
        for (const c of newContacts) {
          const address = new AddressModel(tenantId);
          address.parentKey = `prospect.${p.okey}`;
          address.addressChannel = c.channel;
          if (c.channel === 'email') address.email = c.value; else address.phone = c.value;
          address.isFavorite = c.first;
          address.isArchived = false;
          const key = await store.addressService.create(address, currentUser());
          if (!key) store.alertService.error(store.i18n.contact_error());
        }
      },
    };
  }),
);
