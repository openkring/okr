import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, LoadingController, ModalController, NavController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { catchError, firstValueFrom, map, of, switchMap, take, timeout } from 'rxjs';

import type { DiaryLocationPick, DiaryNeighbours } from '@okr/content-diary-ui';
import { TrackService } from '@okr/mobility-tracker-data-access';
import { TrackPoint } from '@okr/mobility-tracker-util';
import { DiaryAlbumService, DiaryArchiveService, DiaryAutomationService, DiaryMediaService, DiaryService, DiarySourcesService, DiaryWeatherService, deviceTimezone } from '@okr/content-diary-data-access';
import {
  addDiaryBacklogResults, diaryAutomationOf, diaryBacklogParams, DiaryBacklogResult, EMPTY_DIARY_BACKLOG_RESULT, parseDiaryExportYear,
  DIARY_I18N_KEYS, DiarySectionRoute, DiaryTrackCard, DiaryTrackChange, toDiaryTrackCards, customLocationAvatar, locationAvatar, mainLocation, DiaryFilter, DiaryMediaResult, DiaryRange, DiaryStateFilter, albumKey, albumRefOf,
  decodeDiaryFilter, diaryFilterLabel, diaryListUrl, diaryMonthMatches, diaryRangeOfYear, diaryRangeTree, diaryStateMatches, encodeDiaryFilter,
  diaryTrackModeLabel, formatDiaryDate, getDiaryIndex, groupDiariesByMonth, hasDiaryWeather, inDiaryDateRange, newDiary, trackFilterDates, trackFilterTitle,
  diaryAvatarId, diariesWithLocationReference, sharedPlaceForHit, diaryLocationLabel, inChunks, linkLocationInDiary, locationLinkTargets,
} from '@okr/content-diary-util';
import { LocationService, PlaceIndexService, PlaceSearchService } from '@okr/location-data-access';
import { PlaceHit, PlaceIndexEntry, placeHitToLocation } from '@okr/location-util';
import { AvatarInfo, DiaryAlbumKind, DiaryAlbumModel, DiaryAutomation, DiaryModel, DiarySourceModel, LocationModel, PersonModelName, TransportMode, TripModel, DiaryModelName } from '@okr/shared-models';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AlertService, resourceParams } from '@okr/shared-util-angular';
import { DateFormat, addIndexElement, convertDateFormatToString, fill, getTodayStr, nameMatches } from '@okr/shared-util-core';
import { selectDate } from '@okr/shared-ui';

import { openLocationEditor } from './diary-location.helper';
import type { DiaryLocationSearchResult } from './diary-location-search.modal';

export type DiaryStoreState = {
  searchTerm: string;
  /** a year, decade or century (spec 1.106 §1.2); undefined = every year (deliberately expensive) */
  selectedRange: DiaryRange | undefined;
  /** 1–12 narrows the selected range to that month of every year in it; 0 = all months */
  selectedMonth: number;
  selectedState: DiaryStateFilter;
  /** month accordions on/off — remembered per device (spec 1.106 §1.1) */
  groupByMonth: boolean;
  /**
   * The active album, trip, tag or date filter (spec 1.114 §5); undefined = the year range.
   * An album/trip/tag filter is carried by the route's `listId` (`person.<okey>`, `trip.<okey>`, …);
   * a date filter has no listId and lives in the store only.
   */
  filter: DiaryFilter | undefined;
  /** the route segments this list was opened with — `setFilter`/`clearFilter` navigate from them */
  listId: string;
  contextMenuName: string;
};

const GROUP_BY_MONTH_KEY = 'okr.diary.groupByMonth';
/** the diary's track cards give up after this long (offline: the trip query never answers) */
const TRACKS_TIMEOUT_MS = 5000;

function readGroupByMonth(): boolean {
  try { return localStorage.getItem(GROUP_BY_MONTH_KEY) === 'true'; } catch { return false; }
}

function writeGroupByMonth(value: boolean): void {
  try { localStorage.setItem(GROUP_BY_MONTH_KEY, String(value)); } catch { /* private mode: not remembered */ }
}

/** A function, so the year is read when the store is created: the app may stay open over New Year. */
const initialState = (): DiaryStoreState => ({
  searchTerm: '',
  selectedRange: diaryRangeOfYear(new Date().getFullYear()),
  selectedMonth: 0,
  selectedState: 'all',
  groupByMonth: readGroupByMonth(),
  filter: undefined,
  listId: 'all',
  contextMenuName: 'c-diary',
});

/** `history.state` key under which `setFilter` hands the full filter (title, dates) to the new list. */
const FILTER_STATE_KEY = 'diaryFilter';
/** «link all» writes this many days at once, then the next batch (spec 1.178 §6.3) */
const LOCATION_LINK_BATCH = 200;

function readHandedFilter(): DiaryFilter | undefined {
  try {
    const handed = (history.state ?? {})[FILTER_STATE_KEY] as DiaryFilter | undefined;
    return handed && typeof handed.key === 'string' && typeof handed.kind === 'string' ? handed : undefined;
  } catch { return undefined; }
}

function tagsOf(tags: string): string[] {
  return [...new Set((tags ?? '').split(',').map(tag => tag.trim()).filter(tag => !!tag))].sort((a, b) => a.localeCompare(b));
}

export const DiaryStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    diaryService: inject(DiaryService),
    albumService: inject(DiaryAlbumService),
    navController: inject(NavController),
    weatherService: inject(DiaryWeatherService),
    archiveService: inject(DiaryArchiveService),
    automationService: inject(DiaryAutomationService),
    sourcesService: inject(DiarySourcesService),
    mediaService: inject(DiaryMediaService),
    locationService: inject(LocationService),
    placeSearchService: inject(PlaceSearchService),
    placeIndex: inject(PlaceIndexService),
    modelSelectService: inject(ModelSelectService),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    loadingController: inject(LoadingController),
    alertService: inject(AlertService),
    i18nService: inject(I18nService),
    trackService: inject(TrackService),
  })),
  withProps(store => ({
    i18n: store.i18nService.translateAll(DIARY_I18N_KEYS),
    diariesResource: rxResource({
      params: resourceParams(() => ({
        authorKey: store.appStore.fbUser()?.uid ?? '',
        tenantId: store.appStore.tenantId(),
        range: store.selectedRange(),
        // while a filter is active the year range is not shown, so it is not queried either
        paused: !!store.filter(),
      })),
      stream: ({ params }) => params.authorKey && params.tenantId && !params.paused
        ? store.diaryService.listByRange(params.authorKey, params.tenantId, params.range)
        : of([] as DiaryModel[]),
    }),
    tripsResource: rxResource({
      params: () => ({ tenantId: store.appStore.tenantId() }),
      stream: ({ params }) => params.tenantId ? store.diaryService.listTravelTrips(params.tenantId) : of([] as TripModel[]),
    }),
  })),
  withProps(store => ({
    /** The entries of the active filter, over all years (spec 1.114 §3, §5). */
    filteredResource: rxResource({
      params: resourceParams(() => {
        const filter = store.filter();
        const trip = filter?.kind === 'trip' ? store.tripsResource.value()?.find(t => t.okey === filter.key) : undefined;
        return {
          authorKey: store.appStore.fbUser()?.uid ?? '',
          tenantId: store.appStore.tenantId(),
          kind: filter?.kind ?? '',
          key: filter?.key ?? '',
          from: filter?.from ?? '',
          to: filter?.to ?? '',
          // «Strecken»: the tracker trips are the recording person's (owner-only rules)
          personKey: filter?.kind === 'track' ? store.appStore.currentUser()?.personKey ?? '' : '',
          // identities only: the trip's span decides which untagged days belong to it
          trip: trip ? { okey: trip.okey, startDate: trip.startDate ?? '', endDate: trip.endDate ?? '' } : undefined,
        };
      }),
      stream: ({ params }) => {
        const { authorKey, tenantId, kind, key, from, to } = params;
        if (!authorKey || !tenantId || !kind) return of([] as DiaryModel[]);
        if (kind === 'date') return store.diaryService.listByDateRange(authorKey, tenantId, from, to);
        if (kind === 'track') {
          // The list stays diary-doc based: a day with a recorded track but no diary entry is not shown.
          // Offline the trip query may never answer — give up after TRACKS_TIMEOUT_MS with an empty list.
          if (!params.personKey) return of([] as DiaryModel[]);
          return store.trackService.listMine(params.personKey).pipe(
            take(1),
            timeout(TRACKS_TIMEOUT_MS),
            catchError(err => {
              // searchData turns listener errors into [] — this warning is the only trace of a timeout / failure
              console.warn('DiaryStore: «Strecken» trips not loaded', err);
              return of([] as TripModel[]);
            }),
            switchMap(trips => {
              const dates = trackFilterDates(trips, key, from, to);
              if (dates.length === 0) return of([] as DiaryModel[]);
              const days = new Set(dates);
              return store.diaryService.listByDateRange(authorKey, tenantId, dates[0], dates[dates.length - 1])
                .pipe(map(diaries => diaries.filter(d => days.has(d.date))));
            }),
          );
        }
        // until the trips are loaded: the days pointing at it by tripKey only
        const entries$ = kind === 'trip'
          ? store.diaryService.listByTrip(authorKey, tenantId, (params.trip ?? { okey: key, startDate: '', endDate: '' }) as TripModel)
          : store.diaryService.listByAlbum(authorKey, tenantId, key);
        // the Datum segment's narrowing of an album, tag or trip («Anna, 2015–2019»)
        return entries$.pipe(map(diaries => diaries.filter(d => inDiaryDateRange(d.date, from, to))));
      },
    }),
    /** Album titles for a filter opened from a link without one (deep link, reload). Loaded only then. */
    titleAlbumsResource: rxResource({
      params: resourceParams(() => {
        const filter = store.filter();
        const needed = !!filter && !filter.title && (filter.kind === 'person' || filter.kind === 'location' || filter.kind === 'event');
        return { authorKey: needed ? store.appStore.fbUser()?.uid ?? '' : '', tenantId: store.appStore.tenantId() };
      }),
      stream: ({ params }) => store.albumService.list(params.authorKey, params.tenantId),
    }),
  })),
  withComputed(store => ({
    authorKey: computed(() => store.appStore.fbUser()?.uid ?? ''),
    tenantId: computed(() => store.appStore.tenantId()),
    currentUser: computed(() => store.appStore.currentUser()),
    isLoading: computed(() => store.filter() ? store.filteredResource.isLoading() : store.diariesResource.isLoading()),
    diaries: computed((): DiaryModel[] => (store.filter() ? store.filteredResource.value() : store.diariesResource.value()) ?? []),
    travelTrips: computed((): TripModel[] => store.tripsResource.value() ?? []),
    /** The filter with its title resolved when the link carried none (album, trip or tag name). */
    activeFilter: computed((): DiaryFilter | undefined => {
      const filter = store.filter();
      if (!filter || filter.title || filter.kind === 'date') return filter;
      if (filter.kind === 'tag') return { ...filter, title: filter.key.slice('tag.'.length) };
      if (filter.kind === 'track') {
        const title = trackFilterTitle(filter.key, {
          tracks: store.i18n.albums_seg_track(),
          mode: (mode: TransportMode) => diaryTrackModeLabel(store.i18n, mode),
        });
        return { ...filter, title };
      }
      if (filter.kind === 'trip') {
        const trip = store.tripsResource.value()?.find(t => t.okey === filter.key);
        return trip ? { ...filter, title: trip.name } : filter;
      }
      const album = store.titleAlbumsResource.value()?.find(a => albumKey(a.kind, albumRefOf(a)) === filter.key);
      return album ? { ...filter, title: album.title } : filter;
    }),
    rangeTree: computed(() => diaryRangeTree()),
    /**
     * The active UI language, for weekday and month names. Transloco's language is not a signal;
     * reading a translated label first makes this re-evaluate when the language switches.
     */
    lang: computed(() => { store.i18n.title(); return store.i18nService.getActiveLang(); }),
    // the rule decides, not the role: whoever is signed in writes their own diary
    canWrite: computed(() => !!store.appStore.fbUser()?.uid),
  })),
  withComputed(store => ({
    /** The chip text, «Anna Muster · 01.01.2015–31.12.2019»; '' without a filter. */
    filterLabel: computed((): string => {
      const filter = store.activeFilter();
      if (!filter) return '';
      return diaryFilterLabel(filter, formatDiaryDate, { from: store.i18n.albums_filter_from(), to: store.i18n.albums_filter_to() })
        || filter.key;
    }),
    filteredDiaries: computed(() => store.diaries().filter(diary =>
      diaryStateMatches(diary, store.selectedState())
      // like the year range, the month is not shown while a filter is active, so it does not apply either
      && (!!store.filter() || diaryMonthMatches(diary.date, store.selectedMonth()))
      && nameMatches(diary.index || getDiaryIndex(diary), store.searchTerm()))),
  })),
  withComputed(store => ({
    groupedDiaries: computed(() => groupDiariesByMonth(store.filteredDiaries())),
  })),
  withMethods(store => {
    /** Reloads the list on screen: the filter's entries, or the year range. */
    const reloadList = (): void => {
      if (store.filter()) store.filteredResource.reload();
      else store.diariesResource.reload();
    };

    /**
     * Coordinates of a resolved location, for the weather call; undefined for free text.
     * Bounded by a timeout: if the location stream never emits, the save must still proceed —
     * worst case without weather, which `withWeather` already handles (no-coords toast, status
     * kept unless the author chose 'final').
     */
    const coordinatesOf = async (location: AvatarInfo | undefined): Promise<{ latitude: number; longitude: number } | undefined> => {
      if (!location?.key) return undefined;
      const record = await firstValueFrom(store.locationService.read(location.key).pipe(timeout(5000))).catch(() => undefined);
      return Number.isFinite(record?.latitude) && Number.isFinite(record?.longitude)
        ? { latitude: record!.latitude, longitude: record!.longitude }
        : undefined;
    };

    /**
     * The spec's one hard weather rule: weather is measured, never guessed, and an entry whose
     * day could not be measured stays a draft. Applied to `day` entries with a resolved place
     * only — an aggregate never has weather, and free text has no coordinate to ask for
     * (the entry keeps the status the author chose; the hint says why there is no weather).
     * An entry that ALREADY has weather is left alone: its measured line is not re-fetched on
     * every edit.
     */
    const withWeather = async (diary: DiaryModel): Promise<DiaryModel> => {
      if (diary.scope !== 'day' || hasDiaryWeather(diary.weather)) return diary;
      const coords = await coordinatesOf(mainLocation(diary));
      if (!coords) {
        // new entries start 'final' (newDiary), so only a set but unresolvable place is worth a hint
        if (diary.status === 'final' && mainLocation(diary)) store.alertService.showToast(store.i18n.weather_no_coords());
        return diary;
      }
      const weather = await store.weatherService.fetch({ date: diary.date, ...coords }).catch(() => null);
      if (!weather) {
        store.alertService.showToast(store.i18n.weather_draft_hint());
        return { ...diary, status: 'draft' };
      }
      return { ...diary, weather };
    };

    /** Adapts `ModelSelectService.selectLocation`'s result to the modal's own `DiaryLocationPick`. */
    const pickLocation = async (): Promise<DiaryLocationPick | undefined> => {
      const result = await store.modelSelectService.selectLocation('', false, true);
      if (result?.kind === 'predefined') return { location: locationAvatar(result.location) };
      if (result?.kind === 'custom') return { location: customLocationAvatar(result.label) };
      return undefined;
    };

    /** Albums point at real things only: a free-text location resolves to nothing. */
    const pickAlbumLocation = async (): Promise<AvatarInfo | undefined> => {
      const result = await store.modelSelectService.selectLocation('', false, false);
      return result?.kind === 'predefined' ? locationAvatar(result.location) : undefined;
    };

    const navigateToList = async (listId: string, filter?: DiaryFilter): Promise<void> => {
      const url = diaryListUrl(listId, store.contextMenuName());
      if (filter) await store.navController.navigateForward(url, { state: { [FILTER_STATE_KEY]: filter } });
      else await store.navController.navigateBack(url);
    };

    const setFilter = async (filter: DiaryFilter | undefined): Promise<void> => {
      if (!filter) { await clearFilter(); return; }
      const listId = encodeDiaryFilter(filter);
      // a date filter has no listId; an album already in the route is applied in place
      if (filter.kind === 'date' || listId === store.listId()) { patchState(store, { filter }); return; }
      await navigateToList(listId, filter);
    };

    /** Back to the year range: in place for a date filter, else back to the unfiltered list. */
    const clearFilter = async (): Promise<void> => {
      if (!decodeDiaryFilter(store.listId())) { patchState(store, { filter: undefined }); return; }
      await navigateToList('all');
    };

    const openEditor = async (diary: DiaryModel, lockDate: boolean): Promise<DiaryModel | undefined> => {
      const { DiaryEditModal } = await import('@okr/content-diary-ui');
      // one-shot: the picker only needs the list while the modal is open; a failure leaves the picker with the entry's own slugs
      const authorKey = store.authorKey();
      const eventAlbums = authorKey
        ? await firstValueFrom(store.albumService.list(authorKey, store.tenantId()).pipe(timeout(5000)))
            .then(albums => albums.filter(a => a.kind === 'event' && !a.isArchived))
            .catch((ex: unknown) => { console.warn('DiaryStore.openEditor: event albums not loaded', ex); return [] as DiaryAlbumModel[]; })
        : [];
      const modal = await store.modalController.create({
        component: DiaryEditModal,
        cssClass: 'modal-wide',
        componentProps: {
          diary, i18n: store.i18n, currentUser: store.currentUser(), tenantId: store.tenantId(),
          tagModel: DiaryModelName, travelTrips: store.travelTrips(), eventAlbums, readOnly: false, lockDate,
          // pickers are passed IN as callbacks — the modal must not inject ModelSelectService or
          // the store back (see the dynamic import above; store-modal-dynamic-import memory).
          selectLocation: pickLocation,
          selectPerson: () => store.modelSelectService.selectPersonAvatar(undefined, undefined, true, false),
        },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<DiaryModel>();
      return role === 'confirm' && data ? data : undefined;
    };

    /** «Diesen Tag gibt es schon» — true when the author chose to edit the existing day. */
    const confirmEditExisting = async (date: string): Promise<boolean> => {
      const alert = await store.alertController.create({
        header: store.i18n.create_exists_title(),
        // single braces: translateAll strips Transloco's {{params}} (memory: translateall-strips-double-brace-params)
        message: store.i18n.create_exists_message().replace('{date}', formatDiaryDate(date)),
        buttons: [
          { text: store.i18n.cancel(), role: 'cancel' },
          { text: store.i18n.create_exists_edit(), role: 'confirm' },
        ],
      });
      await alert.present();
      const { role } = await alert.onDidDismiss();
      return role === 'confirm';
    };

    /**
     * Drive files per entry, cached for the store's lifetime so paging back and forth does not
     * call Drive again (spec 1.106 §2.3). A failed call is evicted, so the next visit retries.
     * The thumbnails come inline as `data:` URLs; the cache never outlives the list page.
     */
    const mediaCache = new Map<string, Promise<DiaryMediaResult>>();
    const loadMedia = (diary: DiaryModel, reload = false): Promise<DiaryMediaResult> => {
      if (reload) {   // the author changed the Drive folder: drop the listing and its slider renditions
        mediaCache.delete(diary.okey);
        for (const key of [...imageCache.keys()]) if (key.startsWith(`${diary.okey}/`)) imageCache.delete(key);
      }
      let pending = mediaCache.get(diary.okey);
      if (!pending) {
        pending = store.mediaService.list(diary.okey);
        pending.catch(() => mediaCache.delete(diary.okey));
        mediaCache.set(diary.okey, pending);
      }
      return pending;
    };

    /**
     * The single-entry repair for the day entries the import left at code -1, offered in the read
     * view. Returns the saved entry so the view can show the weather in place; undefined = no
     * weather (no coordinates, or Open-Meteo has none — the toast says which).
     */
    const refreshWeather = async (diary: DiaryModel): Promise<DiaryModel | undefined> => {
      const coords = await coordinatesOf(mainLocation(diary));
      if (!coords) { store.alertService.showToast(store.i18n.weather_no_coords()); return undefined; }
      const weather = await store.weatherService.fetch({ date: diary.date, ...coords }).catch(() => null);
      if (!weather) { store.alertService.showToast(store.i18n.weather_draft_hint()); return undefined; }
      const updated = { ...diary, weather };
      // DiaryService.update already raises its own confirmation toast — no second one here.
      await store.diaryService.update(updated, store.currentUser());
      reloadList();
      return updated;
    };

    /** Slider-size renditions, cached like the listings; a failed load is evicted and retried. */
    const imageCache = new Map<string, Promise<string>>();
    const loadImage = (diary: DiaryModel, fileId: string): Promise<string> => {
      const key = `${diary.okey}/${fileId}`;
      let pending = imageCache.get(key);
      if (!pending) {
        pending = store.mediaService.loadImage(diary.okey, fileId);
        pending.catch(() => imageCache.delete(key));
        imageCache.set(key, pending);
      }
      return pending;
    };

    /**
     * The current person's recorded tracks of a day (spec 1.121 §7). Read once; offline or a slow first answer
     * must not hang the view, so both the trip query and the points reads give up after TRACKS_TIMEOUT_MS → [].
     */
    const loadTracks = async (diary: DiaryModel): Promise<DiaryTrackCard[]> => {
      const personKey = store.appStore.currentUser()?.personKey;
      if (!personKey || diary.scope !== 'day') return [];
      const work = (async () => {
        const trips = await firstValueFrom(store.trackService.listOfDay(personKey, store.tenantId(), diary.date));
        const pointsByTrip: Record<string, TrackPoint[][]> = {};
        const routesByTrip: Record<string, (DiarySectionRoute | undefined)[]> = {};
        await Promise.all(trips.filter(t => !!t.track).map(async t => {
          // readSection, not readPoints: it also brings the stored timetable line of a train/bus/ship (spec 1.129 §4.2)
          const read = await Promise.all((t.track?.sections ?? []).map((_, n) => store.trackService.readSection(t.okey, n).catch(err => {
            console.warn(`DiaryStore: points of track ${t.okey}/${n} not loaded`, err);
            return undefined;
          })));
          pointsByTrip[t.okey] = read.map(r => r?.points ?? []);
          routesByTrip[t.okey] = read.map(r => r?.transit);
        }));
        return toDiaryTrackCards(trips, pointsByTrip, routesByTrip);
      })();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const giveUp = new Promise<DiaryTrackCard[]>(resolve => {
        timer = setTimeout(() => {
          console.warn(`DiaryStore: tracks of ${diary.date} gave up after ${TRACKS_TIMEOUT_MS} ms`);
          resolve([]);
        }, TRACKS_TIMEOUT_MS);
      });
      const loaded = work.catch(err => {
        console.warn(`DiaryStore: tracks of ${diary.date} not loaded`, err);
        return [] as DiaryTrackCard[];
      });
      return Promise.race([loaded, giveUp]).finally(() => clearTimeout(timer));
    };

    /** a track photo's thumbnail as a displayable URL (TrackService caches per path) */
    const loadTrackThumb = (path: string): Promise<string> => store.trackService.readThumb(path);

    /**
     * Read-only track view; dynamic import like the view modal (store-modal-dynamic-import). Resolves, once the view
     * is closed, to what changed there: the new title, or that the track left the diary.
     */
    const openTrack = async (card: DiaryTrackCard): Promise<DiaryTrackChange> => {
      const { DiaryTrackModal } = await import('@okr/content-diary-ui');
      const change: DiaryTrackChange = {};
      const renameTrack = async (track: DiaryTrackCard, name: string): Promise<boolean> => {
        try {
          await store.trackService.rename(track.key, name);
          change.name = name;
          return true;
        } catch (error) {
          console.error('DiaryStore.renameTrack', error);
          void store.alertService.showToast(store.i18n.track_view_rename_failed());
          return false;
        }
      };
      // detached, like the tracker's own delete: archive() resolves only on the server's ack, offline never
      const removeTrack = (track: DiaryTrackCard): void => {
        change.removed = true;
        store.trackService.archive(track.key, track.tenants).catch((error: unknown) => {
          console.error('DiaryStore.removeTrack', error);
          void store.alertService.showToast(store.i18n.track_view_remove_failed());
        });
      };
      const modal = await store.modalController.create({
        component: DiaryTrackModal,
        cssClass: 'modal-wide',
        componentProps: { card, i18n: store.i18n, lang: store.lang(), loadThumb: loadTrackThumb, renameTrack, removeTrack },
      });
      await modal.present();
      await modal.onWillDismiss();
      return change;
    };

    /** prev/next/up of the shown entry (spec 1.106 §2.1) — queried, not taken from the loaded list. */
    const neighboursOf = async (diary: DiaryModel): Promise<DiaryNeighbours> => {
      const [prev, next, up] = await Promise.all([
        store.diaryService.findNeighbour(store.authorKey(), store.tenantId(), diary, 'prev'),
        store.diaryService.findNeighbour(store.authorKey(), store.tenantId(), diary, 'next'),
        store.diaryService.findUp(store.authorKey(), store.tenantId(), diary),
      ]);
      return { prev, next, up };
    };

    /** Read-only person modal from a diary avatar (pattern: TripViewModal.openPerson). */
    const openPersonView = async (avatar: AvatarInfo): Promise<void> => {
      if (avatar.modelType !== PersonModelName || !avatar.key) return;
      const person = store.appStore.getPerson(avatar.key);
      if (!person) return;
      const { PersonEditModal } = await import('@okr/subject-person-feature');
      const modal = await store.modalController.create({
        component: PersonEditModal,
        componentProps: {
          person,
          currentUser: store.appStore.currentUser(),
          tagModel: PersonModelName,
          tenantId: store.appStore.tenantId(),
          genders: store.appStore.getCategory('gender'),
          readOnly: true,
        },
      });
      await modal.present();
      await modal.onDidDismiss();
    };

    /** Read-only location modal from the diary's resolved location. */
    const openLocationView = async (avatar: AvatarInfo): Promise<void> => {
      if (!avatar.key) return;
      const location = await firstValueFrom(store.locationService.read(avatar.key).pipe(timeout(5000))).catch(() => undefined);
      if (!location) return;
      const { LocationEditModal } = await import('@okr/location-feature');
      const modal = await store.modalController.create({
        component: LocationEditModal,
        componentProps: { location, currentUser: store.appStore.currentUser(), readOnly: true },
      });
      await modal.present();
      await modal.onDidDismiss();
    };

    /**
     * `work` behind a spinner: the screen would otherwise look dead while the network answers (a
     * cold callable, a full server read). The overlay also blocks a second tap; always dismissed.
     */
    const whileLoading = async <T>(work: () => Promise<T>): Promise<T> => {
      const loading = await store.loadingController.create({});
      await loading.present();
      try {
        return await work();
      } finally {
        await loading.dismiss().catch(() => undefined);
      }
    };

    /** Step 1 (spec 1.178 §5): a saved location, a place-search hit or a hand-set pin; undefined on cancel. */
    const searchLocation = async (label: string, locations: LocationModel[]): Promise<DiaryLocationSearchResult | undefined> => {
      const { DiaryLocationSearchModal } = await import('./diary-location-search.modal');
      const modal = await store.modalController.create({
        component: DiaryLocationSearchModal,
        cssClass: 'modal-wide',
        componentProps: { label, locations, i18n: store.i18n },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<DiaryLocationSearchResult>();
      return role === 'confirm' && data ? data : undefined;
    };

    /** The index entries a hit may belong to (its municipality, its own name), fed to `sharedPlaceForHit`; none while the index is empty. */
    const sharedPlaceOf = async (hit: PlaceHit): Promise<{ link?: string; parentKey?: string }> => {
      const found: PlaceIndexEntry[][] = await Promise.all([
        store.placeIndex.search(hit.name, 50),
        hit.municipality ? store.placeIndex.search(hit.municipality, 50) : Promise.resolve([]),
        hit.bfsNr ? store.placeIndex.byKey([`ch-${hit.bfsNr}`]) : Promise.resolve([]),
      ]).catch(() => []);
      return sharedPlaceForHit(hit, found.flat());
    };

    /**
     * Step 2 (spec 1.178 §6.1–6.2): the location the choice stands for — a saved one as is, a new
     * one pre-filled, checked in the editor and created (quietly: the summary toast names it).
     * `created` tells the two apart for that toast. Undefined when cancelled or not saved.
     */
    const resolveLocation = async (
      choice: DiaryLocationSearchResult, label: string,
    ): Promise<{ location: LocationModel; created: boolean } | undefined> => {
      if (choice.kind === 'existing') return { location: choice.location, created: false };
      if (choice.kind === 'shared') {
        const shared = await whileLoading(() => firstValueFrom(store.locationService.read(choice.key).pipe(timeout(5000))).catch(() => undefined));
        if (!shared) void store.alertService.showToast(store.i18n.locationSearch_sharedGone());
        return shared ? { location: shared, created: false } : undefined;
      }
      const tenantId = store.tenantId();
      let seed: LocationModel;
      if (choice.kind === 'new') {
        const hit = choice.hit;
        // a hit that IS a shared place (municipality, locality) links it; any other hit is created below the shared city it lies in
        const shared = await whileLoading(() => sharedPlaceOf(hit));
        if (shared.link) {
          const linked = await whileLoading(() => firstValueFrom(store.locationService.read(shared.link as string).pipe(timeout(5000))).catch(() => undefined));
          // a missing doc or a read that times out falls through to creating the place; the user is not told
          if (linked) return { location: linked, created: false };
        }
        seed = placeHitToLocation(hit, tenantId);
        seed.parentKey = shared.parentKey ?? '';
        seed.seaLevel = (await whileLoading(() => store.placeSearchService.seaLevelOf(hit.lat, hit.lng))) ?? 0;
      } else {
        seed = new LocationModel(tenantId);
        seed.name = label;
        seed.latitude = choice.lat;
        seed.longitude = choice.lng;
      }
      const currentUser = store.currentUser();
      const saved = await openLocationEditor(store.modalController, seed, currentUser, true);
      if (!saved) return undefined;
      const okey = await store.locationService.create(saved, currentUser, true);
      return okey ? { location: { ...saved, okey }, created: true } : undefined;
    };

    /** «Nur diesen Tag» / «Alle n verknüpfen» — true for all. Not dismissable: the location exists by now. */
    const confirmLinkAll = async (label: string, count: number): Promise<boolean> => {
      const alert = await store.alertController.create({
        message: fill(store.i18n.locationLink_ask(), { label, count }),
        backdropDismiss: false,
        buttons: [
          { text: store.i18n.locationLink_one(), role: 'one' },
          { text: fill(store.i18n.locationLink_all(), { count }), role: 'all' },
        ],
      });
      await alert.present();
      const { role } = await alert.onDidDismiss();
      return role === 'all';
    };

    /** The summary toast: «gespeichert» only when the location was created here; «diesem Tag» for one day. */
    const linkSummary = (name: string, count: number, created: boolean): string => {
      const i18n = store.i18n;
      const text = created
        ? (count === 1 ? i18n.locationLink_doneOne() : i18n.locationLink_done())
        : (count === 1 ? i18n.locationLink_linkedOne() : i18n.locationLink_linked());
      return fill(text, { name, count });
    };

    /**
     * A tapped free-text place becomes a location (spec 1.178 §4): pick or create it, then link it
     * to this day or to every day of the author with the same text. The writes go out in batches,
     * quietly, and one toast sums them up (failed days named). Returns the linked shown entry, or
     * undefined when cancelled or its own write failed.
     *
     * The view may hold a stale copy (a neighbour paged back to after an earlier link): the day is
     * re-read first, and when it no longer holds this free text the fresh copy is returned as is —
     * no search, no second location, no write over newer data.
     */
    const createLocation = async (diary: DiaryModel, avatar: AvatarInfo): Promise<DiaryModel | undefined> => {
      const label = diaryLocationLabel(avatar);
      const referenceId = diaryAvatarId(avatar);
      // one server snapshot of the saved places: the cache-first stream could miss one and invite a duplicate
      const opened = await whileLoading(async () => {
        const current = (await store.diaryService.readFresh(diary.okey).catch(() => undefined)) ?? diary;
        if (!diariesWithLocationReference([current], referenceId).length) return { current, locations: undefined };
        const locations = await store.locationService.listOnce().catch(() => [] as LocationModel[]);
        return { current, locations };
      });
      const current = opened.current;
      if (!opened.locations) return current;
      const choice = await searchLocation(label, opened.locations);
      if (!choice) return undefined;

      // one server snapshot of ALL the author's days (spec §6.3) — not the cache-first subset; it
      // is read while the editor is open (no read on a cancelled search), and when it cannot be
      // read only the tapped day is linked
      const authorKey = store.authorKey();
      const tenantId = store.tenantId();
      const ownRead: Promise<DiaryModel[]> = authorKey && tenantId
        ? store.diaryService.listOnce(authorKey, tenantId).catch(() => [] as DiaryModel[])
        : Promise.resolve([]);

      const resolved = await resolveLocation(choice, label);
      if (!resolved) return undefined;
      const { location, created } = resolved;

      const own = await whileLoading(() => ownRead);
      const all = locationLinkTargets(own, current, referenceId);
      const targets = all.length > 1 && await confirmLinkAll(label, all.length) ? all : [all[0]];

      const currentUser = store.currentUser();
      const failed: string[] = [];
      let linked = 0;
      let shown: DiaryModel | undefined;
      for (const batch of inChunks(targets, LOCATION_LINK_BATCH)) {
        await Promise.all(batch.map(async target => {
          const updated = linkLocationInDiary(target, referenceId, location);
          const ok = !!(await store.diaryService.update(updated, currentUser, true).catch(() => undefined));
          if (!ok) { failed.push(target.date); return; }
          linked++;
          if (target.okey === current.okey) shown = updated;
        }));
      }
      const failures = failed.length
        ? ` ${store.i18n.update_error()} ${failed.sort().map(date => formatDiaryDate(date)).join(', ')}`
        : '';
      void store.alertService.showToast(linkSummary(location.name, linked, created) + failures);
      reloadList();
      return shown;
    };

    const editEntry = async (diary: DiaryModel): Promise<void> => {
      const edited = await openEditor(diary, true);
      if (!edited) return;
      // the date is the id: changing it is a new document, which this UI does not offer.
      // scope is pinned along with date — the two must agree, and the form itself locks the
      // scope/date controls in edit mode (DiaryForm `lockDate`), so this is a defensive mirror.
      const kept = { ...edited, date: diary.date, scope: diary.scope, okey: diary.okey };
      const ready = await withWeather(kept);
      await store.diaryService.update({ ...ready, index: getDiaryIndex(ready) }, store.currentUser());
      reloadList();
    };

    /**
     * Opens the trip edit modal and writes the result; the saved trip (okey set on create), or
     * undefined when cancelled or the write failed (FirestoreService already toasted the failure).
     */
    const editTravelTrip = async (trip?: TripModel): Promise<TripModel | undefined> => {
      const isNew = !trip;
      // dynamic import: the modal must not pull the store's module graph back in (store-modal-dynamic-import)
      const { DiaryTripEditModal } = await import('@okr/content-diary-ui');
      const draft = trip ?? Object.assign(new TripModel(store.tenantId()), { type: 'travel' });
      const modal = await store.modalController.create({
        component: DiaryTripEditModal,
        componentProps: { trip: draft, isNew, i18n: store.i18n },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<TripModel>();
      if (role !== 'confirm' || !data) return undefined;
      const saved: TripModel = { ...data, index: addIndexElement(addIndexElement('', 'n', data.name), 'd', data.startDate) };
      const key = isNew
        ? await store.diaryService.createTravelTrip(saved, store.currentUser())
        : await store.diaryService.updateTravelTrip(saved, store.currentUser());
      if (!key) return undefined;
      if (isNew) saved.okey = key;
      return saved;
    };

    return {
      editTravelTrip,

      setSearchTerm(searchTerm: string) { patchState(store, { searchTerm }); },
      setSelectedRange(selectedRange: DiaryRange | undefined) { patchState(store, { selectedRange }); },
      setSelectedMonth(selectedMonth: number) { patchState(store, { selectedMonth }); },
      toggleGroupByMonth() {
        const groupByMonth = !store.groupByMonth();
        writeGroupByMonth(groupByMonth);
        patchState(store, { groupByMonth });
      },
      setSelectedState(selectedState: DiaryStateFilter) { patchState(store, { selectedState }); },

      /**
       * A new entry for any day (spec 1.106 §1.4). The date is picked FIRST, so a taken day is
       * caught before anything is typed: the alert offers to edit that day instead, and
       * cancelling writes nothing. A free day opens the editor with the date locked — it can no
       * longer collide afterwards. The id is deterministic per date; an ARCHIVED (soft-deleted)
       * entry at that id counts as absent — `create` (`setDoc`) overwrites it with the fresh,
       * non-archived document, so a deleted day is not a dead end.
       */
      async add(): Promise<void> {
        if (!store.canWrite()) return;
        const today = convertDateFormatToString(getTodayStr(DateFormat.StoreDate), DateFormat.StoreDate, DateFormat.IsoDate);
        const iso = await selectDate(store.modalController, today, store.i18n.create_pick_date());
        if (!iso) return;
        const date = convertDateFormatToString(iso.slice(0, 10), DateFormat.IsoDate, DateFormat.StoreDate);
        const fresh = newDiary(store.tenantId(), store.authorKey(), date);
        const existing = await store.diaryService.readOnce(fresh.okey);
        if (existing && !existing.isArchived) {
          if (await confirmEditExisting(date)) await editEntry(existing);
          return;
        }
        const edited = await openEditor(fresh, true);
        if (!edited) return;
        const target = { ...edited, date: fresh.date, scope: fresh.scope, okey: fresh.okey };
        const ready = await withWeather(target);
        await store.diaryService.create({ ...ready, index: getDiaryIndex(ready) }, store.currentUser());
        reloadList();
      },

      edit: editEntry,

      setFilter,
      clearFilter,

      /**
       * Called by the list with its route segments. A filter listId (`person.<okey>`, `trip.<okey>`,
       * …) becomes the filter; `setFilter` handed the full filter (title, dates) along in the
       * navigation state, a deep link has only the key and its title is resolved (`activeFilter`).
       */
      initFromRoute(listId: string, contextMenuName: string): void {
        patchState(store, { listId, contextMenuName: contextMenuName || 'c-diary' });
        const decoded = decodeDiaryFilter(listId);
        if (!decoded) return;
        const handed = readHandedFilter();
        const filter: DiaryFilter = handed && handed.kind === decoded.kind && handed.key === decoded.key
          ? handed
          : { ...decoded, title: '', from: '', to: '' };
        patchState(store, { filter });
      },

      /**
       * «Archiv nach Drive exportieren» (spec 1.34 «Drive-Export», admin row of `c-diary`): asks for a year, runs
       * `exportDiaryBacklog` as a dry run, shows its counts and, once confirmed, exports the year. A call stops at
       * the server's time limit with a `nextDate`; both runs resume from there until the year is through.
       * Only the archive owner may call it — the server refuses everybody else.
       */
      async exportArchive(): Promise<void> {
        const currentYear = new Date().getFullYear();
        const value = await store.alertService.okrPrompt(store.i18n.archive_year_header(), store.i18n.archive_year_placeholder(), String(currentYear));
        if (value === undefined) return;
        const year = parseDiaryExportYear(value, currentYear);
        if (year === undefined) { void store.alertService.showToast(store.i18n.archive_year_invalid()); return; }
        const params = (result: DiaryBacklogResult) => diaryBacklogParams(year, result);
        const runYear = async (dryRun: boolean, message: string): Promise<DiaryBacklogResult> => {
          const loading = await store.loadingController.create({ message: fill(message, { year: String(year) }) });
          await loading.present();
          try {
            let total = EMPTY_DIARY_BACKLOG_RESULT;
            let fromDate: string | undefined;
            do {
              const part = await store.archiveService.exportBacklog(fromDate ? { year, dryRun, fromDate } : { year, dryRun });
              total = addDiaryBacklogResults(total, part);
              fromDate = part.nextDate;
            } while (fromDate);
            return total;
          } finally {
            await loading.dismiss();
          }
        };
        try {
          const dry = await runYear(true, store.i18n.archive_checking());
          if (dry.written === 0) {
            await store.alertService.notify(store.i18n.archive_year_header(), fill(store.i18n.archive_nothing(), params(dry)));
            return;
          }
          if (!await store.alertService.confirm(fill(store.i18n.archive_dry_run(), params(dry)), true)) return;
          const done = await runYear(false, store.i18n.archive_exporting());
          await store.alertService.notify(store.i18n.archive_done_header(), fill(store.i18n.archive_done(), params(done)));
        } catch (ex) {
          console.error('DiaryStore.exportArchive', ex);
          void store.alertService.showToast(store.i18n.archive_failed());
        }
      },

      /**
       * «Automatische Einträge» (spec 1.245). The settings doc is read from the server right before the dialog and again
       * before saving: the pulls of the profile page live in the same doc and are written as a whole.
       */
      async editAutomation(): Promise<void> {
        const uid = store.authorKey();
        const tenantId = store.tenantId();
        if (!uid || !tenantId) return;
        try {
          const automation = { ...diaryAutomationOf(await store.sourcesService.read(uid)), timezone: deviceTimezone() };
          const { DiaryAutomationEditModal } = await import('@okr/content-diary-ui');
          const modal = await store.modalController.create({
            component: DiaryAutomationEditModal,
            componentProps: { automation, i18n: store.i18n, locale: store.appStore.appConfig().locale },
          });
          await modal.present();
          const { data, role } = await modal.onWillDismiss<DiaryAutomation>();
          if (role !== 'confirm' || !data) return;
          const current: DiarySourceModel = (await store.sourcesService.read(uid))
            ?? { okey: uid, tenants: [tenantId], authorKey: uid, from: '', to: '', pulls: [] };
          if (!(await store.sourcesService.save({ ...current, automation: data }, store.i18n.automation_save_failed()))) return;
          store.automationService.applySettings(uid, data);
          void store.alertService.showToast(store.i18n.automation_saved());
        } catch (ex) {
          console.error('DiaryStore.editAutomation', ex);
          void store.alertService.showToast(store.i18n.automation_load_failed());
        }
      },

      /** «Alben» (spec 1.114 §4): pick an album, trip, tag or date range and filter the list by it. */
      async openAlbums(): Promise<void> {
        const authorKey = store.authorKey();
        const tenantId = store.tenantId();
        if (!authorKey || !tenantId) return;
        // dynamic import: the modals must not pull the store's module graph back in (store-modal-dynamic-import)
        const { DiaryAlbumsModal, DiaryAlbumEditModal } = await import('@okr/content-diary-ui');
        let albums = await firstValueFrom(store.albumService.list(authorKey, tenantId).pipe(timeout(10000)))
          .catch((ex: unknown) => {
            console.warn('DiaryStore.openAlbums: albums not loaded', ex);
            void store.alertService.showToast(store.i18n.albums_load_failed());
            return [] as DiaryAlbumModel[];
          });
        let trips = store.travelTrips();

        // The lists are kept here and merged after each write rather than re-read: a re-read
        // right after a write can still return the pre-write snapshot (firstvaluefrom-readmodel-returns-stale).
        const editAlbum = async (kind: DiaryAlbumKind, album?: DiaryAlbumModel): Promise<DiaryAlbumModel[]> => {
          const isNew = !album;
          const draft = album ?? Object.assign(new DiaryAlbumModel(tenantId), { kind, authorKey });
          const modal = await store.modalController.create({
            component: DiaryAlbumEditModal,
            componentProps: {
              album: draft, isNew, i18n: store.i18n, currentUser: store.currentUser(),
              selectPerson: () => store.modelSelectService.selectPersonAvatar(undefined, undefined, false, false),
              selectLocation: pickAlbumLocation,
            },
          });
          await modal.present();
          const { data, role } = await modal.onWillDismiss<DiaryAlbumModel>();
          if (role !== 'confirm' || !data) return albums;
          const saved: DiaryAlbumModel = { ...data, index: addIndexElement('', 'n', data.title) };
          const key = isNew
            ? await store.albumService.create(saved, store.currentUser())
            : await store.albumService.update(saved, store.currentUser());
          if (key) {
            if (isNew) saved.okey = key;
            albums = [...albums.filter(a => a.okey !== saved.okey), saved];
          }
          return albums;
        };

        const archiveAlbum = async (album: DiaryAlbumModel): Promise<DiaryAlbumModel[]> => {
          // the row goes only when the write went through; FirestoreService already toasted a failure
          if (await store.albumService.archive(album, store.currentUser())) albums = albums.filter(a => a.okey !== album.okey);
          return albums;
        };

        // «Strecken» only for a person with at least one recorded track — asked when the modal opens, not before
        const hasTracks = async (): Promise<boolean> => {
          const personKey = store.appStore.currentUser()?.personKey;
          if (!personKey) return false;
          return firstValueFrom(store.trackService.listMine(personKey).pipe(
            take(1),
            timeout(TRACKS_TIMEOUT_MS),
            map(trips => trips.length > 0),
            catchError(err => {
              console.warn('DiaryStore: «Strecken» availability not loaded', err);
              return of(false);
            }),
          ));
        };

        const editTrip = async (trip?: TripModel): Promise<TripModel[]> => {
          const saved = await editTravelTrip(trip);
          if (saved) trips = [...trips.filter(t => t.okey !== saved.okey), saved];
          return trips;
        };

        const modal = await store.modalController.create({
          component: DiaryAlbumsModal,
          cssClass: 'modal-wide',
          componentProps: {
            i18n: store.i18n, albums, trips, tags: tagsOf(store.appStore.getTags('diary')),
            imgixBaseUrl: store.appStore.env.services.imgixBaseUrl,
            newestDate: (key: string) => store.diaryService.newestAlbumDate(authorKey, tenantId, key),
            editAlbum, editTrip, archiveAlbum, activeFilter: store.activeFilter(), hasTracks,
            openTrip: (trip: TripModel) => { void store.navController.navigateForward(`/diary/trip/${trip.okey}`); },
          },
        });
        await modal.present();
        const { data, role } = await modal.onWillDismiss<DiaryFilter>();
        if (role === 'filter' && data) await setFilter(data);
      },

      async view(diary: DiaryModel): Promise<void> {
        const { DiaryViewModal } = await import('@okr/content-diary-ui');
        const modal = await store.modalController.create({
          component: DiaryViewModal,
          cssClass: 'modal-wide',
          componentProps: {
            diary, i18n: store.i18n, lang: store.lang(),
            neighbours: neighboursOf, openPerson: openPersonView, openLocation: openLocationView, createLocation, loadMedia, loadImage, refreshWeather,
            loadTracks, openTrack, loadTrackThumb,
          },
        });
        await modal.present();
        // the modal pages in place — 'edit' carries the entry that was on screen
        const { data, role } = await modal.onWillDismiss<DiaryModel>();
        if (role === 'edit') await editEntry(data ?? diary);
      },
    };
  }),
);
