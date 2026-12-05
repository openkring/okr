import { computed, effect, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { firstValueFrom, map, Observable, of } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { UhuEntryKind, UhuFollowModel, UhuHelperModel, UhuLibraryEntryModel, UhuRatingModel, UhuReportModel } from '@okr/shared-models';
import { resourceParams, showToast, VersionCheckService } from '@okr/shared-util-angular';
import { generateRandomString, getItemLabel, zurichStoreDateTime } from '@okr/shared-util-core';
import {
  UhuCallablesService, UhuFollowService, UhuHelperService, UhuLibraryService, UhuRatingService, UhuReportService,
} from '@okr/social-uhu-data-access';
import {
  canSubmitEntry, entryAverage, hasUhuVideoSource, normalizeLibraryEntry, filterEntries, isEntryStale, isUhuEnabled, sortEntries, toggleFollowTopic, UHU_FOLLOW_TOPICS_MAX,
  UHU_I18N_KEYS, UHU_LIBRARY_PATH, UHU_TOPICS_CATEGORY, UhuI18n, UhuSignedVideo,
} from '@okr/social-uhu-util';
// The modals of the ui lib inject no store, so a static import is safe (memory: store <-> modal import cycle).
import { UhuLibraryEntryEditModal, UhuRatingModal, UhuReportModal, UhuThanksModal } from '@okr/social-uhu-ui';

import { UHU_ALL } from './uhu.store';

/** The list route; the entry page is `${UHU_LIBRARY_URL}/<key>`. */
export const UHU_LIBRARY_URL = UHU_LIBRARY_PATH;

export type UhuLibrarySegment = 'all' | 'mine';
export type UhuLibrarySort = 'newest' | 'best';

/** What the reader already did with an entry; only the `getUhuEntryState` callable knows it. */
export interface UhuEntryReaderState {
  isRated: boolean;
  isThanked: boolean;
}

export type UhuLibraryState = {
  segment: UhuLibrarySegment;
  searchTerm: string;
  topicFilter: string;
  languageFilter: string;
  kindFilter: UhuEntryKind | '';
  sort: UhuLibrarySort;
  /** entry okey -> what the reader already did */
  readerStates: Record<string, UhuEntryReaderState>;
  /** topic key -> resolved label (only for categories with translated items) */
  resolvedTopicLabels: Record<string, string>;
  /** a follow write is under way: a second tap waits for its snapshot */
  followSaving: boolean;
};

const initialState: UhuLibraryState = {
  segment: 'all',
  searchTerm: '',
  topicFilter: '',
  languageFilter: '',
  kindFilter: '',
  sort: 'newest',
  readerStates: {},
  resolvedTopicLabels: {},
  followSaving: false,
};

/**
 * UHU help library (spec 1.188 §10): the published entries, the person's own entries, the filters of the list and
 * every action of the list and the entry page. Provided by each page, so the listeners live exactly as long as the page.
 *
 * Submitting needs a 1LS helper profile that moderation did not hide (`canSubmitEntry`). «Einreichen» saves the entry
 * as `review`; only a moderator publishes it (reviewUhuEntry), and a content edit of a published entry returns it to
 * `review` (the service does that). The author's name on an
 * entry is that profile's `displayName`, copied again on every save (the rules compare the two).
 */
export const UhuLibraryStore = signalStore(
  withState(initialState),

  withProps(() => ({
    appStore: inject(AppStore),
    libraryService: inject(UhuLibraryService),
    helperService: inject(UhuHelperService),
    reportService: inject(UhuReportService),
    ratingService: inject(UhuRatingService),
    followService: inject(UhuFollowService),
    callables: inject(UhuCallablesService),
    versionCheck: inject(VersionCheckService),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    toastController: inject(ToastController),
    router: inject(Router),
    i18nService: inject(I18nService),
  })),

  withProps((store) => ({
    i18n: store.i18nService.translateAll(UHU_I18N_KEYS) as UhuI18n,
  })),

  withComputed((store) => {
    const tenantId = computed(() => store.appStore.tenantId());
    const personKey = computed(() => store.appStore.currentUser()?.personKey ?? '');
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
      personKey,
      enabled,
      topicCategory,
      topicKeys,
      topicLabelMap,
      /** parallel to `topicKeys`, for the form */
      topicLabelList: computed(() => topicKeys().map((k) => topicLabelMap()[k] ?? k)),
      currentVersion: computed(() => store.versionCheck.getCurrentVersion()),
    };
  }),

  withProps((store) => ({
    publishedResource: rxResource({
      params: resourceParams(() => ({ on: store.enabled() && !!store.personKey() })),
      stream: ({ params }) => (params.on ? store.libraryService.listPublished() : of([] as UhuLibraryEntryModel[])),
    }),
    /**
     * the author's own entries, also where the club switched UHU off: the rules let the author read them, and the
     * author may still withdraw or remove them
     */
    mineResource: rxResource({
      params: resourceParams(() => ({ personKey: store.personKey() })),
      stream: ({ params }) => (params.personKey ? store.libraryService.listMine(params.personKey) : of([] as UhuLibraryEntryModel[])),
    }),
    /** the person's 1LS helper profile: the publish right and the author name */
    ownHelperResource: rxResource({
      params: resourceParams(() => ({ personKey: store.enabled() ? store.personKey() : '', tenantId: store.tenantId() })),
      stream: ({ params }) =>
        params.personKey && params.tenantId
          ? store.helperService.readMine(params.personKey, params.tenantId).pipe(map((mine) => mine.ls1))
          : of(undefined as UhuHelperModel | undefined),
    }),
    /**
     * the reader's followed topics (`uhu-follows/<personKey>`, a live document): the chips show what is stored, so a
     * refused write never leaves a chip looking followed
     */
    followResource: rxResource({
      params: resourceParams(() => ({ personKey: store.enabled() ? store.personKey() : '' })),
      stream: ({ params }) => (params.personKey ? store.followService.read(params.personKey) : of(undefined as UhuFollowModel | undefined)),
    }),
  })),

  withComputed((store) => {
    const published = computed(() => (store.publishedResource.value() ?? []).map(normalizeLibraryEntry));
    /** the author's own entries without the removed (archived) ones */
    const mine = computed(() => (store.mineResource.value() ?? []).filter((e) => e.isArchived !== true).map(normalizeLibraryEntry));
    const ownHelper = computed(() => store.ownHelperResource.value());
    /** submitted, waiting for a moderator (not yet in the lists) */
    const inReview = computed(() => mine().filter((e) => e.state === 'review'));
    /**
     * returned by a moderator: back to `draft` with the reason in `reviewNote`. Judged by `state`, never by a
     * non-empty `publishedAt` (a rejected entry keeps its old stamp).
     */
    const rejected = computed(() => mine().filter((e) => e.state === 'draft' && (e.reviewNote ?? '').trim() !== ''));
    /** with UHU off only the author's own entries are reachable: the segment is «Meine Beiträge» */
    const activeSegment = computed<UhuLibrarySegment>(() => (store.enabled() ? store.segment() : 'mine'));
    const entriesOfSegment = computed(() => (activeSegment() === 'mine' ? mine() : published()));
    const visibleEntries = computed(() => sortEntries(
      filterEntries(entriesOfSegment(), {
        topic: store.topicFilter() || undefined,
        language: store.languageFilter() || undefined,
        kind: store.kindFilter() || undefined,
        text: store.searchTerm(),
      }),
      store.sort(),
    ));
    return {
      published,
      mine,
      activeSegment,
      ownHelper,
      inReview,
      rejected,
      entriesOfSegment,
      visibleEntries,
      canSubmit: computed(() => store.enabled() && canSubmitEntry(ownHelper())),
      followedTopicKeys: computed(() => store.followResource.value()?.topicKeys ?? []),
      /**
       * the follow document has been read: before that (or after a failed read) an empty list is unknown, not «none»,
       * and a save would replace the stored topics with the one tapped
       */
      followReady: computed(() => {
        const status = store.followResource.status();
        return (status === 'resolved' || status === 'local') && !!store.personKey();
      }),
      isLoading: computed(() => {
        const res = activeSegment() === 'mine' ? store.mineResource : store.publishedResource;
        return res.isLoading() && res.value() === undefined;
      }),
    };
  }),

  withMethods((store) => {
    const toast = async (message: string): Promise<void> => showToast(store.toastController, message);
    const toastError = (): Promise<void> => toast(store.i18n.error_unknown());
    const setReaderState = (key: string, patch: Partial<UhuEntryReaderState>): void =>
      patchState(store, (s) => ({
        readerStates: { ...s.readerStates, [key]: { ...(s.readerStates[key] ?? { isRated: false, isThanked: false }), ...patch } },
      }));

    /**
     * Uploads a video file for a saved entry (prepare + signed PUT); resolves the storage path for `videoDocumentKey`,
     * or undefined after the toast `entry_video_upload_failed`.
     */
    const uploadVideo = async (entryKey: string, file: File): Promise<string | undefined> => {
      try {
        return await store.callables.uploadEntryVideo(entryKey, file);
      } catch {
        await toast(store.i18n.entry_video_upload_failed());
        return undefined;
      }
    };

    /** Opens the edit modal and saves its result; returns the saved key, or undefined when nothing was saved. */
    const editAndSave = async (entry: UhuLibraryEntryModel): Promise<string | undefined> => {
      const helper = store.ownHelper();
      if (!store.canSubmit() || !helper) return undefined;
      const entryKey = entry.okey;
      const modal = await store.modalController.create({
        component: UhuLibraryEntryEditModal,
        componentProps: {
          entry, topics: store.topicKeys(), topicLabels: store.topicLabelList(),
          // the upload needs the entry's key: a new entry is saved first
          canUploadVideo: !!entryKey,
          uploadVideo: entryKey ? (file: File) => uploadVideo(entryKey, file) : undefined,
        },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<UhuLibraryEntryModel>();
      if (role !== 'confirm' || !data) return undefined;
      // only the fields of the chosen kind are kept: a leftover from switching the kind is never stored
      const outgoing: UhuLibraryEntryModel = data.kind === 'video' ? { ...data, body: '' } : { ...data, videoUrl: '', videoDocumentKey: '' };
      try {
        const key = await store.libraryService.save(outgoing, { personKey: store.personKey(), name: helper.displayName }, store.currentVersion());
        if (!key) await toastError();
        return key;
      } catch {
        await toastError();
        return undefined;
      }
    };

    /** «Melden» of an entry or of one of its ratings: the report modal, then the report (spec §16). */
    const reportTarget = async (target: UhuReportModel['target'], targetKey: string): Promise<void> => {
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
      try {
        const saved = await store.reportService.create(report);
        if (saved === undefined) await toastError();
      } catch {
        await toastError();
      }
    };

    return {
      /*---------------- filters ----------------*/
      setSegment(segment: UhuLibrarySegment): void { patchState(store, { segment }); },
      setSearchTerm(searchTerm: string): void { patchState(store, { searchTerm }); },
      setTopicFilter(topic: string): void { patchState(store, { topicFilter: topic === UHU_ALL ? '' : topic }); },
      setLanguageFilter(language: string): void { patchState(store, { languageFilter: store.languageFilter() === language ? '' : language }); },
      setKindFilter(kind: UhuEntryKind): void { patchState(store, { kindFilter: store.kindFilter() === kind ? '' : kind }); },
      setSort(sort: UhuLibrarySort): void { patchState(store, { sort }); },
      setResolvedTopicLabels(resolvedTopicLabels: Record<string, string>): void { patchState(store, { resolvedTopicLabels }); },

      /*---------------- reading ----------------*/
      isStale(entry: UhuLibraryEntryModel): boolean {
        return isEntryStale(entry.kringVersion, store.currentVersion());
      },

      average(entry: UhuLibraryEntryModel): number | undefined {
        return entryAverage(entry);
      },

      isAuthor(entry: UhuLibraryEntryModel | undefined): boolean {
        return !!entry && !!store.personKey() && entry.authorPersonKey === store.personKey();
      },

      /** The author edits while the entry is not hidden by moderation and not removed, and they may publish. */
      canEdit(entry: UhuLibraryEntryModel | undefined): boolean {
        return !!entry && this.isAuthor(entry) && entry.state !== 'hidden' && entry.isArchived !== true && store.canSubmit();
      },

      /** The published ratings of an entry, as the helper profile lists them (phase A); the view sorts them by month. */
      ratingsFor(entryKey: string): Observable<UhuRatingModel[]> {
        return store.ratingService.listForEntry(entryKey);
      },

      readEntry(key: string) {
        return store.libraryService.read(key).pipe(map((e) => (e ? normalizeLibraryEntry(e) : undefined)));
      },

      /**
       * Signed poster and MP4 of an entry's uploaded video, asked only after the reader tapped play (click-to-load);
       * undefined when there is none or the function refused or failed (the view then shows `entry_video_unavailable`).
       */
      async signVideo(entry: UhuLibraryEntryModel): Promise<UhuSignedVideo | undefined> {
        if (!entry.okey || !entry.videoDocumentKey) return undefined;
        try {
          return await store.callables.signEntryVideo(entry.okey);
        } catch {
          return undefined;
        }
      },

      async openEntry(entry: UhuLibraryEntryModel): Promise<void> {
        await store.router.navigateByUrl(`${UHU_LIBRARY_URL}/${entry.okey}`);
      },

      /** Who rated or thanked an entry is unreadable for clients: ask the callable once per entry. */
      async loadReaderState(entry: UhuLibraryEntryModel): Promise<UhuEntryReaderState> {
        const known = store.readerStates()[entry.okey];
        if (known) return known;
        let state: UhuEntryReaderState = { isRated: false, isThanked: false };
        try {
          state = await store.callables.getEntryState(entry.okey);
        } catch {
          // unknown: offer the actions, the functions refuse a second thanks or rating
        }
        setReaderState(entry.okey, state);
        return state;
      },

      /*---------------- following (Monday digest) ----------------*/
      /**
       * Follow or unfollow a topic. The chips read `followResource` (the stored document), so nothing flips before the
       * write lands; a write the rules refuse rolls back in the snapshot.
       */
      async toggleFollow(topicKey: string): Promise<void> {
        const personKey = store.personKey();
        if (!store.enabled() || !personKey || !topicKey || store.followSaving() || !store.followReady()) return;
        const topicKeys = toggleFollowTopic(store.followedTopicKeys(), topicKey);
        if (topicKeys.length > UHU_FOLLOW_TOPICS_MAX) return;
        patchState(store, { followSaving: true });
        try {
          await store.followService.save(personKey, topicKeys, store.followResource.value() !== undefined);
        } catch {
          await toastError();
        } finally {
          patchState(store, { followSaving: false });
        }
      },

      /*---------------- video ----------------*/
      uploadVideo(entryKey: string, file: File): Promise<string | undefined> {
        return uploadVideo(entryKey, file);
      },

      /*---------------- writing ----------------*/
      /** «Beitrag schreiben»: a new draft in the current topic filter; afterwards «Meine Beiträge» shows it. */
      async add(): Promise<void> {
        if (!store.canSubmit()) return;
        const entry = new UhuLibraryEntryModel();
        entry.topicKeys = store.topicFilter() ? [store.topicFilter()] : [];
        entry.language = store.languageFilter() || 'de';
        const key = await editAndSave(entry);
        if (key) patchState(store, { segment: 'mine' });
      },

      /** «Einreichen»: saves the entry as `review`; a moderator approves it, and only then it appears in the lists. */
      async submit(entry: UhuLibraryEntryModel): Promise<void> {
        if (!this.canEdit(entry) || entry.state === 'review') return;
        const helper = store.ownHelper();
        if (!helper) return;
        // a video draft may be saved without its source (the upload needs the saved entry), but not submitted
        if (!hasUhuVideoSource(entry)) {
          await toast(store.i18n.validation_video_missing());
          return;
        }
        try {
          const key = await store.libraryService.save({ ...entry, state: 'review' }, { personKey: store.personKey(), name: helper.displayName }, store.currentVersion());
          await toast(key ? store.i18n.notice_submitted() : store.i18n.error_unknown());
        } catch {
          await toastError();
        }
      },

      async edit(entry: UhuLibraryEntryModel): Promise<void> {
        if (!this.canEdit(entry)) return;
        await editAndSave(entry);
      },

      /**
       * «Entfernen»: the author archives the entry (no hard delete); true only when it was removed. A refused or failed
       * write shows the friendly error (the service hands it to the write as its toast) and returns false.
       */
      async archive(entry: UhuLibraryEntryModel): Promise<boolean> {
        if (!this.isAuthor(entry) || entry.isArchived) return false;
        const alert = await store.alertController.create({
          message: store.i18n.entry_archive_confirm(),
          buttons: [{ text: store.i18n.cancel(), role: 'cancel' }, { text: store.i18n.action_archive(), role: 'confirm' }],
        });
        await alert.present();
        const { role } = await alert.onDidDismiss();
        if (role !== 'confirm') return false;
        try {
          await store.libraryService.archive(entry, store.i18n.error_unknown());
          return true;
        } catch {
          return false; // the write already showed error_unknown
        }
      },

      async thank(entry: UhuLibraryEntryModel): Promise<void> {
        if (this.isAuthor(entry)) return;
        const modal = await store.modalController.create({ component: UhuThanksModal });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<string>();
        if (role !== 'confirm' || data === undefined) return;
        try {
          const result = await store.callables.thankEntry(entry.okey, data);
          if (result.ok) setReaderState(entry.okey, { isThanked: true });
          await toast(result.ok ? store.i18n.notice_thanked() : store.i18n.error_unknown());
        } catch {
          await toastError();
        }
      },

      async rate(entry: UhuLibraryEntryModel): Promise<void> {
        if (this.isAuthor(entry)) return;
        const modal = await store.modalController.create({ component: UhuRatingModal });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<{ stars: number; text: string }>();
        if (role !== 'confirm' || !data) return;
        try {
          const result = await store.callables.rateEntry(entry.okey, data.stars, data.text);
          if (result.ok) setReaderState(entry.okey, { isRated: true });
          await toast(result.ok ? store.i18n.notice_rated() : store.i18n.error_unknown());
        } catch {
          await toastError();
        }
      },

      async report(entry: UhuLibraryEntryModel): Promise<void> {
        await reportTarget('entry', entry.okey);
      },

      /** «Melden» on one of an entry's ratings (spec §16, as on a helper's profile); moderation then moves the entry's counters. */
      async reportRating(ratingKey: string): Promise<void> {
        await reportTarget('rating', ratingKey);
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

export type UhuLibraryStoreType = InstanceType<typeof UhuLibraryStore>;
