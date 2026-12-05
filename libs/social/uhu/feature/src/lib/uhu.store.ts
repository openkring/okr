import { computed, effect, inject, Injector } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { combineLatest, firstValueFrom, from, map, of } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import {
  UhuChannel, UhuHelperModel, UhuLevel, UhuLibraryEntryModel, UhuRatingModel, UhuReportModel, UhuRequestContact, UhuRequestModel, UhuRequestState,
} from '@okr/shared-models';
import { navigateByUrl, resourceParams, showToast } from '@okr/shared-util-angular';
import { generateRandomString, getFullName, getItemLabel, isOperator, isUhuModerator, zurichStoreDateTime } from '@okr/shared-util-core';
import {
  UhuCallablesService, UhuHelperService, UhuLibraryService, UhuModeratorView, UhuPartnerView, UhuRatingService, UhuReportService, UhuRequestService,
} from '@okr/social-uhu-data-access';
import {
  checkSendRequest, defaultDisplayName, describeReportTarget, uhuEntryFingerprint, uhuReportTargetPersonKeys, getUhuRequestActions, isUhuEnabled, newHelperProfile, normalizeLibraryEntry, sortHelpers, UHU_I18N_KEYS, UHU_TOPICS_CATEGORY,
  UHU_REVIEW_NOTE_MAX, UhuI18n, UhuReportTargetView, UhuRequestAction, UhuSendCheck,
} from '@okr/social-uhu-util';
// The modals of the ui lib inject no store, so a static import is safe. The one host modal of this lib is loaded
// with `await import()`; only its type is imported here (memory: store <-> modal import cycle).
import {
  UhuContactModal, UhuHelperEditModal, UhuRatingModal, UhuReportModal, UhuRequestEditModal, UhuThanksModal,
} from '@okr/social-uhu-ui';
import { VideoCallLauncherService } from '@okr/video-feature';
import type { UhuHelperModalResult } from './uhu-helper-profile.modal';

/** The sentinel of the topic select for «no topic filter». */
export const UHU_ALL = 'all';

export type UhuHelperSegment = 'general' | 'club';
export type UhuRequestSegment = 'asking' | 'helping';
/** The ActionSheet actions of a request: the lifecycle actions of the util plus the two contact actions. */
export type UhuRowAction = UhuRequestAction | 'open_chat' | 'give_contact';

export interface UhuRequestGroup {
  state: UhuRequestState;
  requests: UhuRequestModel[];
}

/** Display order of the state groups in «Meine Anfragen». */
const STATE_ORDER: UhuRequestState[] = ['requested', 'accepted', 'awaitingPayment', 'done', 'paid', 'closed', 'declined', 'cancelled', 'expired'];

export type UhuState = {
  helperSegment: UhuHelperSegment;
  requestSegment: UhuRequestSegment;
  searchTerm: string;
  topicFilter: string;
  languageFilter: string;
  callOnly: boolean;
  /** request okey -> rated; filled from the `getUhuRequestState` callable only (no client can read `uhu-rated`) */
  rated: Record<string, boolean>;
  /** topic key -> resolved label (only for categories with translated items) */
  resolvedTopicLabels: Record<string, string>;
  /** bumped after a write, so the one-shot reads (own profile) run again */
  reloadCounter: number;
};

const initialState: UhuState = {
  helperSegment: 'general',
  requestSegment: 'asking',
  searchTerm: '',
  topicFilter: '',
  languageFilter: '',
  callOnly: false,
  rated: {},
  resolvedTopicLabels: {},
  reloadCounter: 0,
};

export function uhuStateLabel(i18n: UhuI18n, state: UhuRequestState): string {
  switch (state) {
    case 'requested': return i18n.state_requested();
    case 'accepted': return i18n.state_accepted();
    case 'declined': return i18n.state_declined();
    case 'cancelled': return i18n.state_cancelled();
    case 'done': return i18n.state_done();
    case 'awaitingPayment': return i18n.state_awaiting_payment();
    case 'paid': return i18n.state_paid();
    case 'closed': return i18n.state_closed();
    default: return i18n.state_expired();
  }
}

export function uhuActionLabel(i18n: UhuI18n, action: UhuRowAction): string {
  switch (action) {
    case 'accept': return i18n.action_accept();
    case 'decline': return i18n.action_decline();
    case 'cancel': return i18n.action_cancel();
    case 'done': return i18n.action_done();
    case 'thank': return i18n.action_thank();
    case 'rate': return i18n.action_rate();
    case 'report': return i18n.action_report();
    case 'open_chat': return i18n.action_open_chat();
    default: return i18n.action_give_contact();
  }
}

/** The channels of a request cannot name one the helper does not offer (the model default is `['chat']`). */
export function pruneChannels(preferred: UhuChannel[], offered: UhuChannel[]): UhuChannel[] {
  const pruned = preferred.filter((c) => offered.includes(c));
  if (pruned.length > 0) return pruned;
  return offered.length > 0 ? [offered[0]] : [];
}

/**
 * UHU (spec 1.188 §14): helpers, the person's own profile and requests, the filters of the helper list, and
 * every action of the screens. Provided by each page, so the listeners live exactly as long as the page.
 *
 * The modals of `social-uhu-ui` inject nothing of this store, so they are imported statically. The host modal of
 * this lib (`UhuHelperProfileModal`) is loaded with `await import()`.
 */
/** What the moderation page holds per report: the view plus the persons the target is about. */
type UhuReportTargetEntry = UhuReportTargetView & { personKeys: string[] };

/** The reason of a callable's `failed-precondition` refusal (its message, e.g. 'changed', 'ownTarget'), else ''. */
function refusalOf(error: unknown): string {
  const e = error as { code?: unknown; message?: unknown } | null;
  return typeof e?.code === 'string' && e.code.endsWith('failed-precondition') && typeof e.message === 'string' ? e.message : '';
}

export const UhuStore = signalStore(
  withState(initialState),

  withProps(() => ({
    appStore: inject(AppStore),
    helperService: inject(UhuHelperService),
    libraryService: inject(UhuLibraryService),
    requestService: inject(UhuRequestService),
    ratingService: inject(UhuRatingService),
    reportService: inject(UhuReportService),
    callables: inject(UhuCallablesService),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    toastController: inject(ToastController),
    router: inject(Router),
    injector: inject(Injector),
    i18nService: inject(I18nService),
  })),

  withProps((store) => ({
    i18n: store.i18nService.translateAll(UHU_I18N_KEYS) as UhuI18n,
  })),

  withComputed((store) => {
    const tenantId = computed(() => store.appStore.tenantId());
    const currentUser = computed(() => store.appStore.currentUser());
    const personKey = computed(() => currentUser()?.personKey ?? '');
    const enabled = computed(() => isUhuEnabled(store.appStore.appConfig().enabledFeatures));
    const topicCategory = computed(() => store.appStore.tryGetCategory(UHU_TOPICS_CATEGORY));
    /** an empty or missing list (before it is seeded) is no error: no chips, no options */
    const topicKeys = computed(() => (topicCategory()?.items ?? []).map((i) => i.name));
    const topicLabelMap = computed(() => {
      const category = topicCategory();
      const out: Record<string, string> = {};
      for (const key of topicKeys()) {
        const label = getItemLabel(category, key);
        out[key] = store.resolvedTopicLabels()[key] ?? (label.startsWith('@') ? key : label);
      }
      return out;
    });
    return {
      tenantId,
      currentUser,
      personKey,
      enabled,
      topicCategory,
      topicKeys,
      topicLabelMap,
      /** parallel to `topicKeys`, for the forms */
      topicLabelList: computed(() => topicKeys().map((k) => topicLabelMap()[k] ?? k)),
      /** the operator alone: the moderator list, the role and the partner mark (their callables are operator-only) */
      isOperator: computed(() => isOperator(currentUser())),
      /** the operator or a user with `roles.uhuModerator`: the report and review queues, `moderateUhu`, `reviewUhuEntry` */
      isModerator: computed(() => isUhuModerator(currentUser())),
    };
  }),

  withProps((store) => ({
    helpers1lsResource: rxResource({
      params: resourceParams(() => ({ on: store.enabled() && !!store.personKey() })),
      stream: ({ params }) => (params.on ? store.helperService.list1ls() : of([] as UhuHelperModel[])),
    }),
    helpers2lsResource: rxResource({
      params: resourceParams(() => ({ on: store.enabled() && !!store.personKey(), tenantId: store.tenantId() })),
      stream: ({ params }) => (params.on && params.tenantId ? store.helperService.list2ls(params.tenantId) : of([] as UhuHelperModel[])),
    }),
    mineResource: rxResource({
      params: resourceParams(() => ({ personKey: store.enabled() ? store.personKey() : '', tenantId: store.tenantId(), reload: store.reloadCounter() })),
      stream: ({ params }) =>
        params.personKey && params.tenantId
          ? store.helperService.readMine(params.personKey, params.tenantId)
          : of({} as { ls1?: UhuHelperModel; ls2?: UhuHelperModel }),
    }),
    asRequesterResource: rxResource({
      params: resourceParams(() => ({ personKey: store.enabled() ? store.personKey() : '' })),
      stream: ({ params }) => (params.personKey ? store.requestService.listAsRequester(params.personKey) : of([] as UhuRequestModel[])),
    }),
    asHelperResource: rxResource({
      params: resourceParams(() => ({ personKey: store.enabled() ? store.personKey() : '' })),
      stream: ({ params }) => (params.personKey ? store.requestService.listAsHelper(params.personKey) : of([] as UhuRequestModel[])),
    }),
    // The moderator's queues: gated on moderator status alone, not on UHU being on in the moderator's own tenant
    // (the rules and the moderateUhu / reviewUhuEntry callables are moderator-gated, too).
    openReportsResource: rxResource({
      params: resourceParams(() => ({ on: store.isModerator(), reload: store.reloadCounter() })),
      stream: ({ params }) => (params.on ? store.reportService.listOpen() : of([] as UhuReportModel[])),
    }),
    /** entries submitted for review, for the moderation page (moderators only) */
    reviewQueueResource: rxResource({
      params: resourceParams(() => ({ on: store.isModerator(), reload: store.reloadCounter() })),
      stream: ({ params }) => (params.on ? store.libraryService.listInReview() : of([] as UhuLibraryEntryModel[])),
    }),
    /** the moderators of every club (operator only; the users rules hide other clubs' users, so a callable reads them) */
    moderatorsResource: rxResource({
      params: resourceParams(() => ({ on: store.isOperator(), reload: store.reloadCounter() })),
      stream: ({ params }) => (params.on ? from(store.callables.listModerators()) : of([] as UhuModeratorView[])),
    }),
    /**
     * the 1LS helpers for the operator's «Moderation» segment, read regardless of UHU being on in the operator's
     * own tenant (helpers1lsResource follows `enabled`); `reload` refreshes the partner chips after a mark
     */
    operatorHelpersResource: rxResource({
      params: resourceParams(() => ({ on: store.isOperator(), reload: store.reloadCounter() })),
      stream: ({ params }) => (params.on ? store.helperService.list1lsAll() : of([] as UhuHelperModel[])),
    }),
  })),

  withProps((store) => ({
    /** report okey -> what the moderator sees of the reported profile, request or rating (spec §16) */
    reportTargetsResource: rxResource({
      params: resourceParams(() => ({
        reports: (store.openReportsResource.value() ?? []).map((r) => ({ okey: r.okey, target: r.target, targetKey: r.targetKey })),
      })),
      stream: ({ params }) => {
        if (params.reports.length === 0) return of({} as Record<string, UhuReportTargetEntry>);
        return combineLatest(params.reports.map((r) => store.reportService.readTarget(r.target, r.targetKey).pipe(
          map((doc) => [r.okey, { ...describeReportTarget(r.target, doc), personKeys: uhuReportTargetPersonKeys(r.target, doc) }] as const)))).pipe(
          map((pairs) => Object.fromEntries(pairs) as Record<string, UhuReportTargetEntry>));
      },
    }),
  })),

  withComputed((store) => {
    const mine = computed(() => store.mineResource.value() ?? {});
    const asRequester = computed(() => store.asRequesterResource.value() ?? []);
    const asHelper = computed(() => store.asHelperResource.value() ?? []);
    const notMe = (h: UhuHelperModel): boolean => h.personKey !== store.personKey();

    const matchesFilters = (h: UhuHelperModel): boolean => {
      const term = store.searchTerm().trim().toLowerCase();
      if (store.topicFilter() && !(h.topicKeys ?? []).includes(store.topicFilter())) return false;
      if (store.languageFilter() && !(h.languages ?? []).includes(store.languageFilter())) return false;
      if (store.callOnly() && !(h.channels ?? []).includes('call')) return false;
      if (term && !`${h.displayName} ${h.intro} ${h.availability}`.toLowerCase().includes(term)) return false;
      return true;
    };
    /** Firestore reads skip the model defaults: coalesce the arrays */
    const normalize = (h: UhuHelperModel): UhuHelperModel => ({
      ...h, topicKeys: h.topicKeys ?? [], languages: h.languages ?? [], channels: h.channels ?? [],
    });

    const helpers1ls = computed(() => (store.helpers1lsResource.value() ?? []).filter(notMe).map(normalize));
    const helpers2ls = computed(() => (store.helpers2lsResource.value() ?? []).filter(notMe).map(normalize));

    const visibleHelpers = computed(() => {
      const club = store.helperSegment() === 'club';
      const sorted = sortHelpers((club ? helpers2ls() : helpers1ls()).filter(matchesFilters), store.topicFilter(), store.languageFilter());
      if (!club) return sorted;
      // admins (the default 2LS profiles) first; the sort inside each group is kept
      return [...sorted.filter((h) => h.isDefault2ls), ...sorted.filter((h) => !h.isDefault2ls)];
    });

    const requestsOfSegment = computed(() => (store.requestSegment() === 'asking' ? asRequester() : asHelper()));
    const requestGroups = computed<UhuRequestGroup[]>(() =>
      STATE_ORDER
        .map((state) => ({ state, requests: requestsOfSegment().filter((r) => r.state === state) }))
        .filter((g) => g.requests.length > 0));

    return {
      mine,
      asRequester,
      asHelper,
      helpers1ls,
      helpers2ls,
      visibleHelpers,
      requestsOfSegment,
      requestGroups,
      openAsRequesterCount: computed(() => asRequester().filter((r) => r.state === 'requested' || r.state === 'accepted').length),
      /** open reports; a volunteer moderator does not see those about themselves (ruling R6), the operator sees all */
      openReports: computed(() => {
        const reports = store.openReportsResource.value() ?? [];
        const me = store.personKey();
        if (store.isOperator() || !me) return reports;
        const targets = store.reportTargetsResource.value() ?? {};
        return reports.filter((r) => !(targets[r.okey]?.personKeys ?? []).includes(me));
      }),
      reviewQueue: computed(() => (store.reviewQueueResource.value() ?? []).map(normalizeLibraryEntry)),
      /** the 1LS helpers, for the operator's moderator picker and partner marks (paused profiles included) */
      operatorHelpers: computed(() => store.operatorHelpersResource.value() ?? []),
      moderators: computed(() => store.moderatorsResource.value() ?? []),
      reportTargets: computed(() => store.reportTargetsResource.value() ?? {}),
      isLoadingHelpers: computed(() => {
        const res = store.helperSegment() === 'club' ? store.helpers2lsResource : store.helpers1lsResource;
        return res.isLoading() && res.value() === undefined;
      }),
      isLoadingRequests: computed(() => {
        const res = store.requestSegment() === 'asking' ? store.asRequesterResource : store.asHelperResource;
        return res.isLoading() && res.value() === undefined;
      }),
      requesterName: computed(() => {
        const named = store.appStore.currentPerson() ?? store.currentUser();
        return named ? getFullName(named.firstName, named.lastName) : '';
      }),
    };
  }),

  withMethods((store) => {
    const toast = async (message: string): Promise<void> => showToast(store.toastController, message);
    const toastError = (): Promise<void> => toast(store.i18n.error_unknown());
    const reload = (): void => patchState(store, (s) => ({ reloadCounter: s.reloadCounter + 1 }));

    const sendError = (check: UhuSendCheck | string): string => {
      switch (check) {
        case 'self': return store.i18n.error_self();
        case 'paused': return store.i18n.error_paused();
        case 'otherTenant': return store.i18n.error_other_tenant();
        case 'tooManyOpen': return store.i18n.error_too_many_open();
        case 'helperFull': return store.i18n.error_helper_full();
        default: return store.i18n.error_unknown();
      }
    };

    /** the profile (own or other) of the request's helper, when the person is that helper */
    const ownHelperOf = (request: UhuRequestModel): UhuHelperModel | undefined => {
      const { ls1, ls2 } = store.mine();
      return [ls1, ls2].find((h) => h && h.okey === request.helperKey);
    };

    return {
      /*---------------- filters ----------------*/
      setHelperSegment(helperSegment: UhuHelperSegment): void { patchState(store, { helperSegment }); },
      setRequestSegment(requestSegment: UhuRequestSegment): void { patchState(store, { requestSegment }); },
      setSearchTerm(searchTerm: string): void { patchState(store, { searchTerm }); },
      setTopicFilter(topic: string): void { patchState(store, { topicFilter: topic === UHU_ALL ? '' : topic }); },
      setLanguageFilter(language: string): void { patchState(store, { languageFilter: store.languageFilter() === language ? '' : language }); },
      setCallOnly(callOnly: boolean): void { patchState(store, { callOnly }); },
      setResolvedTopicLabels(resolvedTopicLabels: Record<string, string>): void { patchState(store, { resolvedTopicLabels }); },

      /*---------------- helpers ----------------*/
      /** Other helpers of the same topic and level, for a declined or expired request (spec §7): at most two. */
      otherHelpersFor(request: UhuRequestModel): UhuHelperModel[] {
        const pool = request.level === '2ls' ? store.helpers2ls() : store.helpers1ls();
        const sameTopic = pool.filter((h) => h.okey !== request.helperKey && h.topicKeys.includes(request.topicKey));
        return sortHelpers(sameTopic, request.topicKey, '').slice(0, 2);
      },

      /** Tap on a helper: the profile modal; «Anfrage senden» continues in `sendRequestTo`, «Melden» in `report`. */
      async openHelper(helper: UhuHelperModel, topicKey = ''): Promise<void> {
        let ratings: UhuRatingModel[] = [];
        try {
          ratings = await firstValueFrom(store.ratingService.listForHelper(helper));
        } catch {
          ratings = []; // the profile still shows; the ratings area says «noch zu wenige»
        }
        const { UhuHelperProfileModal } = await import('./uhu-helper-profile.modal');
        const modal = await store.modalController.create({
          component: UhuHelperProfileModal,
          componentProps: { helper, ratings },
        });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<UhuHelperModalResult>();
        if (role === 'request') await this.sendRequestTo(helper, topicKey);
        else if (role === 'report') await this.report('helper', helper.okey);
        else if (role === 'reportRating' && data) await this.report('rating', data);
      },

      /** The request form, the pre-checks of `checkSendRequest`, then the `sendUhuRequest` callable. */
      async sendRequestTo(helper: UhuHelperModel, topicKey = ''): Promise<void> {
        const check = checkSendRequest({
          requesterPersonKey: store.personKey(),
          requesterTenant: store.tenantId(),
          helper,
          requesterOpen: store.openAsRequesterCount(),
          helperOpen: 0, // not readable by the client; the function enforces it
        });
        if (check !== 'ok') { await toast(sendError(check)); return; }

        const request = new UhuRequestModel();
        request.level = helper.level;
        request.tenants = [helper.level === '2ls' ? store.tenantId() : 'uhu'];
        request.helperKey = helper.okey;
        request.helperPersonKey = helper.personKey;
        request.helperName = helper.displayName;
        request.requesterPersonKey = store.personKey();
        request.requesterName = store.requesterName();
        request.requesterTenant = '';
        request.topicKey = topicKey || store.topicFilter() || helper.topicKeys[0] || '';
        request.preferredChannels = pruneChannels(request.preferredChannels, helper.channels);
        request.compensation = helper.compensation;

        const modal = await store.modalController.create({
          component: UhuRequestEditModal,
          componentProps: {
            request,
            topics: store.topicKeys(),
            topicLabels: store.topicLabelList(),
            helperChannels: helper.channels,
            requesterTenantId: store.tenantId(),
          },
        });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<UhuRequestModel>();
        if (role !== 'confirm' || !data) return;

        // the model default is ['chat'], a helper may not offer chat: only offered channels go out
        const outgoing: UhuRequestModel = { ...data, preferredChannels: pruneChannels(data.preferredChannels ?? [], helper.channels) };
        try {
          const result = await store.callables.sendRequest(outgoing);
          if ('error' in result) { await toast(sendError(result.error)); return; }
          await toast(store.i18n.notice_sent());
          await store.router.navigateByUrl(`/private/uhu/requests/${result.key}`);
        } catch {
          await toastError();
        }
      },

      /**
       * «Mein Helferprofil», one level at a time (spec 1.188 §5, §12): «Allgemein (alle Vereine)» is the 1LS profile,
       * «In unserem Verein» the 2LS one (an admin's default profile, or a member's opt-in). A missing profile is
       * built fresh — from the other level's offer when there is one, never with its admin flag or counters.
       */
      async editProfile(level: UhuLevel): Promise<void> {
        if (!store.personKey()) return;
        const { ls1, ls2 } = store.mine();
        const existing = level === '1ls' ? ls1 : ls2;
        const user = store.currentUser();
        const helper = existing ?? newHelperProfile(level, store.personKey(), store.tenantId(),
          defaultDisplayName(user?.firstName ?? '', user?.lastName ?? ''), level === '1ls' ? ls2 : ls1);
        const modal = await store.modalController.create({
          component: UhuHelperEditModal,
          componentProps: {
            helper,
            title: level === '1ls' ? store.i18n.profile_general() : store.i18n.profile_club(),
            topics: store.topicKeys(),
            topicLabels: store.topicLabelList(),
          },
        });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<UhuHelperModel>();
        if (role !== 'confirm' || !data) return;
        try {
          const saved = await store.helperService.save(data, store.currentUser(), store.appStore.defaultOrg()?.name ?? '',
            store.tenantId());
          if (!saved) { await toastError(); return; }
          reload();
        } catch {
          await toastError();
        }
      },

      async togglePause(helper: UhuHelperModel): Promise<void> {
        const saved = await store.helperService.pause(helper, !helper.isPaused);
        if (saved === undefined) await toastError(); else reload();
      },

      /*---------------- requests ----------------*/
      /** `uhu-rated` is unreadable for clients: ask the callable once per request */
      async isRated(request: UhuRequestModel): Promise<boolean> {
        const known = store.rated()[request.okey];
        if (known !== undefined) return known;
        let rated = false;
        try {
          rated = await store.callables.isRated(request.okey);
        } catch {
          rated = false; // unknown: offer the action, the function refuses a second rating
        }
        patchState(store, (s) => ({ rated: { ...s.rated, [request.okey]: rated } }));
        return rated;
      },

      /** The ActionSheet actions in their fixed order; the contact actions sit before «Melden». */
      async actionsFor(request: UhuRequestModel, actor: 'requester' | 'helper'): Promise<UhuRowAction[]> {
        const afterHelp = actor === 'requester' && ['done', 'paid', 'closed'].includes(request.state);
        const rated = afterHelp ? await this.isRated(request) : true;
        const base = getUhuRequestActions(request, actor, rated);
        const extra: UhuRowAction[] = [];
        if (request.matrixRoomId) extra.push('open_chat');
        if (actor === 'helper' && request.state === 'accepted') {
          const channels = ownHelperOf(request)?.channels ?? [];
          if (channels.includes('email') || channels.includes('external')) extra.push('give_contact');
        }
        const withoutReport = base.filter((a) => a !== 'report');
        return [...withoutReport, ...extra, ...base.filter((a) => a === 'report')];
      },

      async runAction(request: UhuRequestModel, action: UhuRowAction): Promise<void> {
        try {
          switch (action) {
            case 'accept': {
              await store.callables.accept(request.okey);
              await toast(store.i18n.state_accepted());
              break;
            }
            case 'decline':
            case 'cancel':
            case 'done': {
              const written = await store.requestService.transition(request, action);
              if (written === undefined) await toastError();
              break;
            }
            case 'thank': await this.thank(request); break;
            case 'rate': await this.rate(request); break;
            case 'report': await this.report('request', request.okey); break;
            case 'open_chat': await this.openChat(request.matrixRoomId); break;
            case 'give_contact': await this.giveContact(request); break;
          }
        } catch {
          await toastError();
        }
      },

      async thank(request: UhuRequestModel): Promise<void> {
        const modal = await store.modalController.create({ component: UhuThanksModal });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<string>();
        if (role !== 'confirm' || data === undefined) return;
        const result = await store.callables.thank(request.okey, data);
        await toast(result.ok ? store.i18n.notice_thanked() : store.i18n.error_unknown());
      },

      async rate(request: UhuRequestModel): Promise<void> {
        const modal = await store.modalController.create({ component: UhuRatingModal });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<{ stars: number; text: string }>();
        if (role !== 'confirm' || !data) return;
        const result = await store.callables.rate(request.okey, data.stars, data.text);
        if (result.ok) patchState(store, (s) => ({ rated: { ...s.rated, [request.okey]: true } }));
        await toast(result.ok ? store.i18n.notice_rated() : store.i18n.error_unknown());
      },

      async report(target: UhuReportModel['target'], targetKey: string): Promise<void> {
        const modal = await store.modalController.create({ component: UhuReportModal, componentProps: { target, targetKey } });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<{ reason: UhuReportModel['reason']; text: string }>();
        if (role !== 'confirm' || !data) return;
        const report = new UhuReportModel();
        report.okey = generateRandomString(20);
        report.target = target;
        report.targetKey = targetKey;
        report.reason = data.reason;
        report.text = data.text;
        report.reporterPersonKey = store.personKey();
        report.createdAt = zurichStoreDateTime();
        const saved = await store.reportService.create(report);
        if (saved === undefined) await toastError();
      },

      /** The DM was created by `acceptUhuRequest`; the chat page preselects the room. */
      async openChat(matrixRoomId: string): Promise<void> {
        if (!matrixRoomId) return;
        await navigateByUrl(store.router, '/private/chat/c-contentpage', { selectedRoom: matrixRoomId });
      },

      /**
       * «Anrufen» (spec 1.188 §8): the reminder first — the call only starts on its button; «Abbrechen» or a tap outside cancels —
       * then the Jitsi call of 1.187 with the request's key (no `video` add-on needed in either club).
       */
      async startCall(request: UhuRequestModel): Promise<void> {
        const otherKey = request.requesterPersonKey === store.personKey() ? request.helperPersonKey : request.requesterPersonKey;
        if (request.state !== 'accepted' || !otherKey) return;
        const alert = await store.alertController.create({
          message: store.i18n.call_reminder(),
          buttons: [{ text: store.i18n.cancel(), role: 'cancel' }, { text: store.i18n.action_call(), role: 'confirm' }],
        });
        await alert.present();
        const { role } = await alert.onDidDismiss();
        if (role !== 'confirm') return;
        await store.injector.get(VideoCallLauncherService).start({ origin: 'person', inviteeKeys: [otherKey], uhuRequestKey: request.okey });
      },

      async giveContact(request: UhuRequestModel): Promise<void> {
        const modal = await store.modalController.create({ component: UhuContactModal });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<UhuRequestContact>();
        if (role !== 'confirm' || !data) return;
        const saved = await store.requestService.writeContact(request.okey, data);
        if (saved === undefined) await toastError();
      },

      readContact(key: string) {
        return store.requestService.readContact(key);
      },

      readRequest(key: string | undefined) {
        return store.requestService.read(key);
      },

      /*---------------- moderation ----------------*/
      async moderate(report: UhuReportModel, action: 'hide' | 'dismiss'): Promise<void> {
        if (!store.isModerator()) return;
        try {
          const result = await store.callables.moderate({ target: report.target, targetKey: report.targetKey, reportKey: report.okey, action });
          if (result.ok) {
            await toast(action === 'hide' ? store.i18n.notice_hidden() : store.i18n.notice_dismissed());
            reload();
          } else {
            await toastError();
          }
        } catch (error) {
          if (refusalOf(error) === 'ownTarget') await toast(store.i18n.notice_own_target());
          else await toastError();
        }
      },

      /** Approve an entry in the review queue: it is published (the callable stamps `publishedAt`). */
      async approve(entry: UhuLibraryEntryModel): Promise<void> {
        if (!store.isModerator()) return;
        try {
          const fingerprint = await uhuEntryFingerprint(entry);
          const result = await store.callables.reviewEntry({ key: entry.okey, action: 'approve', fingerprint });
          if (result.ok) { await toast(store.i18n.notice_approved()); reload(); } else { await toastError(); }
        } catch (error) {
          if (refusalOf(error) === 'changed') { await toast(store.i18n.notice_changed()); reload(); }
          else await toastError();
        }
      },

      /** Return an entry to its author as `draft` with the reason (`note`, at most `UHU_REVIEW_NOTE_MAX` characters). */
      async reject(entry: UhuLibraryEntryModel, note: string): Promise<void> {
        if (!store.isModerator()) return;
        if (note.length > UHU_REVIEW_NOTE_MAX) { await toast(store.i18n.validation_review_note_too_long()); return; }
        try {
          const result = await store.callables.reviewEntry({ key: entry.okey, action: 'reject', note });
          if (result.ok) { await toast(store.i18n.notice_rejected()); reload(); } else { await toastError(); }
        } catch {
          await toastError();
        }
      },

      /*---------------- operator only ----------------*/
      async addModerator(person: { personKey: string }): Promise<boolean> {
        return this.setModerator(person.personKey, true);
      },

      async removeModerator(person: { personKey: string }): Promise<boolean> {
        return this.setModerator(person.personKey, false);
      },

      async setModerator(personKey: string, on: boolean): Promise<boolean> {
        if (!store.isOperator() || !personKey) return false;
        try {
          const result = await store.callables.setModerator(personKey, on);
          if (!result.ok) { await toastError(); return false; }
          await toast(on ? store.i18n.notice_moderator_added() : store.i18n.notice_moderator_removed());
          reload();
          return true;
        } catch {
          await toastError();
          return false;
        }
      },

      /** The active partners for the partner picker (operator only); undefined after a failure (with a toast). */
      async listPartners(): Promise<UhuPartnerView[] | undefined> {
        if (!store.isOperator()) return undefined;
        try {
          return await store.callables.listPartners();
        } catch {
          await toastError();
          return undefined;
        }
      },

      /** The partner mark of a helper (`partnerKey` '' clears it). */
      async setPartner(helper: UhuHelperModel, partnerKey: string): Promise<boolean> {
        if (!store.isOperator()) return false;
        try {
          const result = await store.callables.setHelperPartner(helper.okey, partnerKey);
          if (!result.ok) { await toastError(); return false; }
          await toast(store.i18n.notice_partner_saved());
          reload();
          return true;
        } catch {
          await toastError();
          return false;
        }
      },
    };
  }),

  withHooks({
    onInit(store) {
      // Categories whose items carry translation keys: resolve each label once the category is there.
      effect(() => {
        const category = store.topicCategory();
        const keys = store.topicKeys();
        const labels = keys.map((k) => ({ key: k, ref: getItemLabel(category, k) })).filter((l) => l.ref.startsWith('@'));
        if (labels.length === 0) return;
        void Promise.all(labels.map(async (l) => [l.key, await firstValueFrom(store.i18nService.translate(l.ref))] as const)).then((pairs) => {
          store.setResolvedTopicLabels(Object.fromEntries(pairs));
        });
      });
    },
  }),
);

export type UhuStoreType = InstanceType<typeof UhuStore>;