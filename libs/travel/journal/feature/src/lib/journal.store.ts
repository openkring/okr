import { computed, effect, inject, untracked } from '@angular/core';
import { firstValueFrom, Subscription } from 'rxjs';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Network } from '@capacitor/network';
import { doc, getDoc } from 'firebase/firestore';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';

import { JOURNAL_GRAPHICAL_EDITORS } from '@okr/cms-section-util';
import { AvatarInfo, JournalBookModel, JournalChange, PlannedStop, SectionModel, TrackPhoto, TRANSPORT_MODES, TransportMode, TripModel } from '@okr/shared-models';
import { AppStore } from '@okr/shared-feature';
import { FIRESTORE } from '@okr/shared-config';
import { GoogleMapType, GoogleTiles } from '@okr/shared-data-access';
import { AppVersionConfig, compareAppVersions, CURRENT_APP_VERSION } from '@okr/shared-util-angular';
import { I18nService } from '@okr/shared-i18n';
import { convertDateFormatToString, DateFormat, getTodayStr } from '@okr/shared-util-core';
import { TrackService } from '@okr/mobility-tracker-data-access';
import {
  ChangeDraft, JournalBookService, JournalDb, JournalIcebergService, JournalIdentityService, JournalLockService, JournalPeerService, JournalPhotos, JournalSyncContext, JournalSyncService, JournalWebWriter, OsmExtract, PickedPhoto, PickedVideo, SkippedPhoto, VideoSkipReason,
  importTrackPhotos as importTrackPhotoFiles, toBase64,
} from '@okr/travel-journal-data-access';
import {
  BOOK_I18N_KEYS, BOOK_LABEL_MAX, journalPeriod, JournalFormModel, removableAuthorKeys, authorsWithout, bookLabelsOf, JournalBookI18n, bookPrintCandidates, entityStateKey, hasOthersSections, pagesOf, PRINT_FILL_LONG_PX, PRINT_FILL_SHORT_PX, FootprintFormModel, JOURNAL_I18N_KEYS, JournalI18n, FootprintView, footprintPosition, footprintsOf, ImageView, imagesOf, JournalState,
  allPhotoFiles, commentsOf, CommentView, COMMENT_MAX, commentsOfParent, FeedbackComment, isReactionActive, parseParentKey, reactionKey, reactionsOf, ReactionSummary, reactionWrite, JournalPhotoMode, JournalTileSource, journalsOf, journalTilePlan, MapArea, mapLayers, MapPlace, mapPlaces, parseMapAreas, parsePhotoMode, TileJob, JournalWriteRefused, lastSectionOrder, materialize, orderBetween, reorderedOrders, CONFLICT_FIELDS, dismissedField, isConflictCopyKey, originalOfCopy, SectionView, publishedPhotoFiles, viewOf, MAX_VIDEOS_PER_BLOCK, isVideoFile, coalesced, filesOnDevice, filesToCheckOnDevice,
  changedSectionFields, heroCoverPatch, JournalSectionType, newFootprintSections, sectionClipKeys, sectionImageKeys, stripUndefined,
  JournalLock, LOCK_HEARTBEAT_MS, LOCK_TTL_MS, lockedBy, mergeLocks, BoundAuthor, JournalWriteSlow, mergePending,
  AreaLayer, areaForWrite, areaLayerTilePlan, BaseLayerOption, baseLayerOptions, Bbox, finishRun, isUsable, layerDetailLevels, layerKindsFor,
  layerTilesToFree, MapLayerKind, MapSource, migrateOfflineMap, NO_OFFLINE_LAYER, offlineAreaKey, OfflineLayerStatus, parseOfflineLayer, pickBaseLayer, recoveredLayer,
  hourEndsAt, HourQueue, hourProgress, JOURNAL_HOUR_MS, footprintEntityKeys, footprintPhotoFiles, JournalSafety, JournalSafetyData, localHintDue, PhotoRows,
  knownSafety, safetyOfKeys, waitingClip, journalAuthorKeys, isTrackOutdated, trackCopyOf, trackCorrection, TrackCopyInput, trackKeyOf, trackOf, trackPhotoPlan, trackRecordFields, tracksOf, TrackView,
} from '@okr/travel-journal-util';
import type { IcebergSnapshot } from '@okr/travel-journal-util';

import { BookExportStatus, JournalBookExporter, NO_BOOK_EXPORT } from './journal-book-export.service';
import { JournalFileUrlService } from './journal-file-url.service';
import { JournalGoogleSessions } from './journal-google-sessions';
import { JournalWebPhotos, WebPhoto } from './journal-web-photos.service';
import { JournalWebVideos } from './journal-web-videos.service';

const SYNC_INTERVAL_MS = 2 * 60 * 1000;
const META_PHOTO_MODE = 'photoMode';
const META_HOUR_MINUTES = 'hourMinutes'; // rehearsal override of the Internet hour's length, in minutes
const HOUR_RETRY_MS = 15_000; // pause after a round that did not end idle (offline, error)
const HOUR_TICK_MS = 30_000;
const HOUR_MAX_STALLED = 3; // rounds in a row without progress that end the hour
const META_OFFLINE_MAP = 'offlineMap:'; // + journalKey: the phase 3 per-journal state, migrated once (phase 4 design §4)
const BASE_LAYER_KEY = 'okr.journal.baseLayer'; // the chosen base layer, per device (phase 4 design §2)
const STATS_CHUNK = 500; // tileStats / deleteTiles take at most 500 paths per call
const RECOVER_SAMPLE = 200; // tiles of an area's own plan looked at before a layer without a record is counted in full
const MAP_WORKERS = 4; // parallel tile requests: polite to GIBS, the USGS WMS, swisstopo and Protomaps
const PRESENT_CHUNK = 200;
const META_ACTIVE_JOURNAL = 'activeJournal'; // the journal last opened: the one P2P runs for
const META_PHOTOS_PAUSED = 'photosPaused'; // before the three photo modes
const META_WRITE_MIN_VERSION = 'writeMinVersion'; // app-version/app-version journalWriteMinVersion, cached for offline
const META_LOCAL_SINCE = 'localSince:'; // + journalKey: when the journal turned «only on this iPad» ('' = it is not)
const META_UPLOAD_SPEED = 'uploadBytesPerSecond'; // written by JournalSyncService after each upload
const SAFETY_DEBOUNCE_MS = 1_500; // a burst of writes, a sync round's status changes: one reload of the safety inputs
const SAFETY_MAX_WAIT_MS = 10_000; // ... but at the latest 10 s after the first trigger (an hour's rounds never starve it)

/**
 * The travel journal on this device (spec 1.113, plan 2). Reads and writes only SQLite through
 * JournalDb / JournalIdentityService — no Firestore, no app-config — so it works after an offline
 * cold start. Every action becomes change records; the in-memory state is updated only after the
 * database write succeeded. Plan 4: JournalSyncService exchanges the records with Firebase when
 * online (on start, when the network returns and every two minutes); offline nothing changes.
 */
export type FootprintFields = Partial<Pick<FootprintView, 'title' | 'placeName' | 'date' | 'time' | 'latitude' | 'longitude' | 'publishState' | 'plannedStopKey'>> & { transport?: string };

interface JournalStoreState {
  ready: boolean;
  native: boolean;
  error: string;
  changes: JournalChange[];
  photoMode: JournalPhotoMode;
  /** The Internet hour running on this device (memory only: not restored after a restart). */
  hour: { startedAt: number; endsAt: number } | undefined;
  hourQueue: HourQueue | undefined;
  hourMinutesLeft: number | undefined;
  /** The last measured upload speed (bytes/s) for the hour's estimate; undefined before the first hour. */
  hourSpeed: number | undefined;
  /** iPad: per journal what SQLite knows about its safety (spec 1.232 §5.1), reloaded after rounds, receipts, writes. */
  safety: Record<string, JournalSafetyData & { localSince?: number }>;
  safetyAt: number; // Date.now() of the last reload: the 24-hour hint's clock
  activeJournalKey: string;
  offlineLayers: Record<string, OfflineLayerStatus>; // this iPad's downloads, keyed `${journalKey}:${areaId}:${kind}` (phase 4 §4)
  online: boolean; // Capacitor Network status (web and native)
  google: { roadmap?: string; satellite?: string }; // Map Tiles URL templates; only while online and a session exists
  baseLayerId: string; // the stored choice ('' = none); the effective one is pickBaseLayer over the offered options
  bookPrints: BookPrintStatus;
  webLoaded: boolean; // web view: the authored journals have been loaded (or failed to)
  bookExport: BookExportStatus;
  locks: Record<string, JournalLock>; // edit locks of the active journal (spec 1.126 §6.2)
  writeMinVersion: string; // '' = no minimum known; below it the app may read but not write (spec 1.126 §6.4)
  lockClock: number; // Date.now(), refreshed every LOCK_CLOCK_MS, so lockOf re-evaluates expiry
  webUpload: { done: number; total: number } | undefined; // browser photo upload in progress (spec 1.126 phase 3 §3)
  videoPreparing: boolean; // a video pick is converting (iPad plugin) or uploading/converting (browser); one at a time (phase 5)
  presentFiles: Record<string, true>; // iPad: the 2048 px photo files and `-video.mp4` clips of the active journal that are on this device
  icebergsOn: boolean; // the «Eisberge» map overlay, per device (spec 2.122)
  icebergs: IcebergSnapshot | undefined; // the last snapshot: from getIcebergs, else the one this device stored
}

/** The phase 3 per-journal offline map record (`offlineMap:<journalKey>`), read only for the one-time migration. */
function parseLegacyOfflineMap(raw: string | undefined): { state: string; at: string; areaIds: string[]; total: number; failed: number } | undefined {
  try {
    const value = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
    if (value?.['state'] !== 'ready' && value?.['state'] !== 'partial') return undefined;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    return {
      state: value['state'], at: typeof value['at'] === 'string' ? value['at'] : '', total: num(value['total']), failed: num(value['failed']),
      areaIds: Array.isArray(value['areaIds']) ? value['areaIds'].filter((a): a is string => typeof a === 'string') : [],
    };
  } catch {
    return undefined; // a damaged entry counts as no map
  }
}

/** The layer kind that draws an area's phase 3 `source` (book and flyover still read `mapLayers` by source). */
const KIND_OF_SOURCE: Record<MapSource, MapLayerKind> = { antarctica: 'satellite', swisstopo: 'swisstopo', osm: 'osm' };
const layerKey = (journalKey: string, areaId: string, kind: MapLayerKind): string => `${journalKey}:${areaId}:${kind}`;
const uniqueJobs = (jobs: TileJob[]): TileJob[] => [...new Map(jobs.map((j) => [j.path, j])).values()];

function readStoredBaseLayer(): string {
  try {
    return localStorage.getItem(BASE_LAYER_KEY) ?? '';
  } catch {
    return '';
  }
}

/**
 * Print photos for the book (design §5.6): `uploaded` photos are in the bucket, `missing` are not in this iPad's Photos
 * library (or outside a limited selection), `failed` could not be read, written or uploaded — they are tried again next time.
 */
export interface BookPrintStatus {
  state: 'idle' | 'running' | 'done' | 'offline'; journalKey: string; done: number; total: number; uploaded: number; missing: number; failed: number;
}
export const NO_BOOK_PRINTS: BookPrintStatus = { state: 'idle', journalKey: '', done: 0, total: 0, uploaded: 0, missing: 0, failed: 0 };

/** The browser's offline flag (always false outside a browser). */
function isOffline(): boolean {
  return typeof navigator !== 'undefined' && !navigator.onLine;
}

const PRINT_CHUNK = 50; // prepareJournalPhotoUploads takes at most 50 files per call
const printFileOf = (imageKey: string): string => `${imageKey}-print.jpg`;

const initialState: JournalStoreState = {
  ready: false, native: Capacitor.isNativePlatform(), error: '', changes: [], photoMode: 'all', hour: undefined, hourQueue: undefined, hourMinutesLeft: undefined, hourSpeed: undefined, safety: {}, safetyAt: 0, activeJournalKey: '', offlineLayers: {}, online: !isOffline(), google: {}, baseLayerId: '', bookPrints: NO_BOOK_PRINTS,
  webLoaded: false, bookExport: NO_BOOK_EXPORT, locks: {}, writeMinVersion: '', lockClock: 0, webUpload: undefined,
  videoPreparing: false, presentFiles: {}, icebergsOn: false, icebergs: undefined,
};
const LOCK_CLOCK_MS = 15_000;
/** The trips behind a journal's tracks are compared again at most this often while the app stays open. */
const TRACK_CHECK_MS = 5 * 60_000;
type VideoSkip = { localIdentifier: string; reason: VideoSkipReason };

const isWebPhoto = (photo: PickedPhoto): photo is WebPhoto => 'imageKey' in photo && 'printSize' in photo;

export const JournalStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withProps(() => ({
    db: inject(JournalDb),
    identity: inject(JournalIdentityService),
    syncService: inject(JournalSyncService),
    peerService: inject(JournalPeerService),
    fileUrl: inject(JournalFileUrlService),
    appStore: inject(AppStore),
    bookService: inject(JournalBookService),
    bookExporter: inject(JournalBookExporter),
    lockService: inject(JournalLockService),
    webWriter: inject(JournalWebWriter),
    webPhotos: inject(JournalWebPhotos),
    webVideos: inject(JournalWebVideos),
    firestore: inject(FIRESTORE),
    trackService: inject(TrackService),
    googleTiles: inject(GoogleTiles),
    i18nService: inject(I18nService),
    icebergService: inject(JournalIcebergService),
  })),
  withProps(() => ({
    i18n: inject(I18nService).translateAll(JOURNAL_I18N_KEYS) as JournalI18n,
    bookI18n: inject(I18nService).translateAll(BOOK_I18N_KEYS) as JournalBookI18n,
  })),
  withComputed((store) => {
    const journalState = computed<JournalState>(() => materialize(store.changes()));
    return {
      journalState,
      journals: computed(() => journalsOf(journalState())),
      /** Who writes: on the iPad the bound author (SQLite, offline too); in the browser the signed-in person. */
      author: computed<BoundAuthor | undefined>(() => {
        if (store.native()) return store.identity.author();
        const personKey = store.appStore.currentUser()?.personKey;
        if (!personKey) return undefined;
        const person = store.appStore.currentPerson();
        return { personKey, name: person ? `${person.firstName} ${person.lastName}`.trim() : '' };
      }),
      /** Whether this device may write at all (menus and actions follow it, spec 1.126 phase 3 §2). */
      canWrite: computed(() => (store.native() ? !!store.identity.author() : !!store.appStore.currentUser()?.personKey)),
      syncStatus: computed(() => store.syncService.status()),
      peerStatus: computed(() => store.peerService.status()),
    };
  }),
  // «Gesichert» (spec 1.232 §5.1): pure over the records and the SQLite inputs `refreshSafety` loads into `safety`
  withComputed((store) => {
    const pageMarks = computed(() => {
      const marks = new Map<string, { safety: JournalSafety; clipWaiting: boolean }>();
      const state = store.journalState();
      const deviceId = store.identity.deviceId();
      for (const [journalKey, data] of Object.entries(store.safety())) {
        const images = imagesOf(state, journalKey);
        for (const fp of footprintsOf(state, journalKey)) {
          const keys = footprintEntityKeys(fp, state);
          const files = footprintPhotoFiles(fp.publishState, keys, images);
          marks.set(fp.key, { safety: safetyOfKeys(keys, files, data, deviceId), clipWaiting: waitingClip(files, data.photoRows) });
        }
      }
      return marks;
    });
    // undefined until this journal's data is loaded (or in the browser): no line, never an unchecked «Gesichert»
    const journalSafety = computed<JournalSafety | undefined>(() => {
      const journalKey = store.activeJournalKey();
      const data = store.safety()[journalKey];
      const state = store.journalState();
      const files = data ? publishedPhotoFiles(footprintsOf(state, journalKey), imagesOf(state, journalKey), state) : [];
      return knownSafety(undefined, files, data, store.identity.deviceId());
    });
    return {
      /** Footprint key → where the page is safe; only pages of journals whose data is loaded (none in the browser). */
      pageSafety: computed(() => new Map([...pageMarks()].map(([key, mark]) => [key, mark.safety]))),
      /** Footprint keys of pages with a clip on this iPad that waits for upload. */
      clipWaiting: computed(() => new Set([...pageMarks()].filter(([, mark]) => mark.clipWaiting).map(([key]) => key))),
      /** The active journal's state (worst of its records and published photos); undefined while unknown. */
      journalSafety,
      /** True once the active journal has been «only on this iPad» for 24 hours. */
      localHintDue: computed(() => journalSafety() === 'local'
        && localHintDue(store.safety()[store.activeJournalKey()]?.localSince, Math.max(store.safetyAt(), store.lockClock()))),
      /** The pages of all journals that exist only on this iPad, by journal and page order. */
      localPages: computed(() => journalsOf(store.journalState()).flatMap((j) => footprintsOf(store.journalState(), j.key)
        .filter((fp) => pageMarks().get(fp.key)?.safety === 'local')
        .map((fp) => ({ key: fp.key, title: fp.title, journalKey: j.key, journalTitle: j.title })))),
    };
  }),
  withMethods((store) => {
    let stopWeb: (() => void) | undefined; // the live web view's Firestore listeners
    let webRefresh: ReturnType<typeof setInterval> | undefined;
    let webPersonKey = '';
    let pending: JournalChange[] = []; // browser: records written here that no snapshot has confirmed yet
    /**
     * The tenant's iceberg resources from `getIcebergs` (USNIC import, spec 2.122). Offline or on failure the
     * snapshot this device stored last stays — the layer shows it with its observation dates, or nothing without one.
     */
    async function loadIcebergs(): Promise<void> {
      if (!store.online()) return;
      try {
        const res = await store.icebergService.fetch(store.appStore.tenantId());
        patchState(store, { icebergs: { revisedAt: res.revisedAt, icebergs: res.icebergs } });
      } catch (err: unknown) {
        console.warn('JournalStore.loadIcebergs: keeping the stored snapshot', err);
      }
    }

    function stopWebView(): void {
      stopWeb?.();
      stopWeb = undefined;
      webPersonKey = '';
      pending = [];
      if (webRefresh) clearInterval(webRefresh);
      webRefresh = undefined;
    }

    /** Stamps and stores the drafts, then applies them in memory. */
    async function write(drafts: ChangeDraft[]): Promise<JournalChange[]> {
      const minVersion = store.writeMinVersion();
      if (minVersion && compareAppVersions(CURRENT_APP_VERSION, minVersion) < 0) throw new JournalWriteRefused('outdated');
      if (!store.native()) return writeWeb(drafts);
      const changes = await store.identity.stampChanges(drafts);
      patchState(store, { changes: [...store.changes(), ...changes] });
      store.peerService.push(changes); // the other iPad, when connected, gets it at once
      return changes;
    }

    /**
     * The browser write (spec 1.126 phase 3, design §2): stamp, show at once (pending), commit to Firestore.
     * A refusal takes the records back out and rethrows; a commit not confirmed within 30 s keeps them (the SDK
     * keeps trying) and throws JournalWriteSlow, so the page can tell the user.
     */
    async function writeWeb(drafts: ChangeDraft[]): Promise<JournalChange[]> {
      if (isOffline()) throw new JournalWriteRefused('offline');
      const author = store.author();
      if (!author) throw new JournalWriteRefused('noAuthor');
      const tenantId = store.appStore.tenantId();
      if (!tenantId) throw new Error('journal: no tenant for the browser write');
      const changes = await store.webWriter.stamp(drafts, author.personKey, store.changes());
      if (changes.length === 0) return changes;
      pending = [...pending, ...changes];
      patchState(store, { changes: [...store.changes(), ...changes] });
      let result: 'confirmed' | 'slow';
      try {
        result = await store.webWriter.commit(changes, tenantId);
      } catch (error) {
        const ids = new Set(changes.map((c) => c.id));
        pending = pending.filter((c) => !ids.has(c.id));
        patchState(store, { changes: store.changes().filter((c) => !ids.has(c.id)) });
        throw error;
      }
      if (result === 'slow') throw new JournalWriteSlow();
      return changes;
    }

    function footprint(footprintKey: string): FootprintView | undefined {
      const view = viewOf(store.journalState()[entityStateKey('footprint', footprintKey)]);
      const journalKey = typeof view?.['journalKey'] === 'string' ? view['journalKey'] : undefined;
      return journalKey ? footprintsOf(store.journalState(), journalKey).find((f) => f.key === footprintKey) : undefined;
    }

    /**
     * Picks photos and builds one image record per imported photo (not yet written). `files` (browser only) are files
     * the page already picked inside the user's tap (a file dialog opened later may be ignored); native ignores it.
     */
    async function pickImages(journalKey: string, files?: File[] | Promise<File[]>): Promise<{ drafts: ChangeDraft[]; imageKeys: string[]; photos: PickedPhoto[]; skipped: SkippedPhoto[] }> {
      if (!store.author()) throw new JournalWriteRefused('noAuthor'); // before the picker opens
      if (!store.native()) return pickWebImages(journalKey, files);
      const { photos, skipped } = await JournalPhotos.pick({ journalKey });
      const drafts: ChangeDraft[] = [];
      const imageKeys: string[] = [];
      for (const photo of photos) {
        const key = crypto.randomUUID();
        imageKeys.push(key);
        drafts.push({
          journalKey, entity: 'image', entityKey: key, op: 'create',
          fields: {
            journalKey, takenAt: photo.takenAt, latitude: photo.latitude, longitude: photo.longitude,
            width: photo.width, height: photo.height, path2048: photo.path2048, path400: photo.path400,
            localIdentifier: photo.localIdentifier,
          },
        });
      }
      return { drafts, imageKeys, photos, skipped };
    }

    /**
     * Browser (spec 1.126 phase 5): picks clips, uploads each original and has the function convert it FIRST; only
     * converted clips get an image record (phase-3 rule). More files than one pick takes are cut off.
     */
    async function pickWebVideos(journalKey: string, limit: number, picked?: File[] | Promise<File[]>): Promise<{ videos: PickedVideo[]; skipped: VideoSkip[] }> {
      if (isOffline()) throw new JournalWriteRefused('offline');
      const files = (await (picked ?? store.webVideos.pickFiles())).slice(0, limit);
      if (files.length === 0) return { videos: [], skipped: [] };
      if (isOffline()) throw new JournalWriteRefused('offline'); // went offline while the dialog was open
      patchState(store, { webUpload: { done: 0, total: files.length } });
      try {
        return await store.webVideos.upload(journalKey, files, (done, total) => patchState(store, { webUpload: { done, total } }));
      } finally {
        patchState(store, { webUpload: undefined });
      }
    }

    /** Picks clips (iPad: the plugin converts each to the web version; browser: the converter function) and builds one image record per clip. */
    async function pickVideoImages(journalKey: string, limit: number, files?: File[] | Promise<File[]>): Promise<{ drafts: ChangeDraft[]; imageKeys: string[]; videos: PickedVideo[]; skipped: VideoSkip[] }> {
      if (!store.author()) throw new JournalWriteRefused('noAuthor'); // before the picker opens
      // one video pick at a time: two conversions in parallel would compete for the same encoder and upload
      if (store.videoPreparing()) throw new JournalWriteRefused('videoBusy');
      let videos: PickedVideo[];
      let skipped: VideoSkip[];
      patchState(store, { videoPreparing: true });
      try {
        if (store.native()) {
          ({ videos, skipped } = await JournalPhotos.pickVideos({ journalKey, limit }));
        } else {
          ({ videos, skipped } = await pickWebVideos(journalKey, limit, files));
        }
      } finally {
        patchState(store, { videoPreparing: false });
      }
      const drafts: ChangeDraft[] = [];
      const imageKeys: string[] = [];
      for (const video of videos) {
        const key = crypto.randomUUID();
        imageKeys.push(key);
        drafts.push({
          journalKey, entity: 'image', entityKey: key, op: 'create',
          fields: {
            journalKey, takenAt: video.takenAt, latitude: video.latitude, longitude: video.longitude,
            width: video.width, height: video.height, path2048: video.path2048, path400: video.path400,
            localIdentifier: video.localIdentifier, videoPath: video.videoPath, durationSec: video.durationSec,
          },
        });
      }
      return { drafts, imageKeys, videos, skipped };
    }

    /** The first photo imported into a footprint whose hero has no cover becomes the cover (`heroCoverPatch`). */
    function heroCoverDraft(journalKey: string, fp: FootprintView, imageKey: string | undefined): ChangeDraft | undefined {
      const patch = heroCoverPatch(fp.sections, imageKey);
      return patch && { journalKey, entity: 'section', entityKey: patch.sectionKey, op: 'set', fields: patch.fields };
    }

    /** A footprint without date or position takes them from its first photos or clips (ship time); undefined when nothing is missing. */
    function footprintFillDraft(journalKey: string, fp: FootprintView, photos: PickedPhoto[]): ChangeDraft | undefined {
      const fill: Record<string, unknown> = {};
      const position = footprintPosition(photos);
      if (fp.latitude === undefined && position) Object.assign(fill, position);
      // only well-formed capture times count: one malformed value must not hide the valid ones
      const earliest = photos.map((p) => p.takenAt).filter((t): t is string => !!t && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(t)).sort()[0];
      if (!fp.date && earliest) {
        const date = convertDateFormatToString(earliest, DateFormat.IsoDateTime, DateFormat.StoreDate, false);
        const time = convertDateFormatToString(earliest, DateFormat.IsoDateTime, DateFormat.Time, false);
        if (date) fill['date'] = date;
        if (time) fill['time'] = time;
      }
      if (Object.keys(fill).length === 0) return undefined;
      return { journalKey, entity: 'footprint', entityKey: fp.key, op: 'set', fields: fill, bases: basesOf(fp.hlcs, fill, CONFLICT_FIELDS['footprint'] ?? []) };
    }

    /**
     * Browser (spec 1.126 phase 3, design §3): picks files and uploads all their files FIRST; only photos whose
     * files are in the bucket get an image record, so an iPad never receives a section without its photos.
     */
    async function pickWebImages(journalKey: string, picked?: File[] | Promise<File[]>): Promise<{ drafts: ChangeDraft[]; imageKeys: string[]; photos: WebPhoto[]; skipped: SkippedPhoto[] }> {
      // offline every upload would fail and each photo would count as «skipped»: say «offline» instead
      if (isOffline()) throw new JournalWriteRefused('offline');
      const files = await (picked ?? store.webPhotos.pickFiles());
      if (files.length === 0) return { drafts: [], imageKeys: [], photos: [], skipped: [] };
      if (isOffline()) throw new JournalWriteRefused('offline'); // went offline while the dialog was open
      patchState(store, { webUpload: { done: 0, total: files.length } });
      let uploaded: { photos: WebPhoto[]; skipped: SkippedPhoto[] };
      try {
        uploaded = await store.webPhotos.upload(journalKey, files, (done, total) => patchState(store, { webUpload: { done, total } }));
      } finally {
        patchState(store, { webUpload: undefined });
      }
      const { photos, skipped } = uploaded;
      const drafts: ChangeDraft[] = [];
      const imageKeys: string[] = [];
      for (const photo of photos) {
        imageKeys.push(photo.imageKey);
        drafts.push({
          journalKey, entity: 'image', entityKey: photo.imageKey, op: 'create',
          fields: {
            journalKey, takenAt: photo.takenAt, latitude: photo.latitude, longitude: photo.longitude,
            width: photo.width, height: photo.height, path2048: photo.path2048, path400: photo.path400,
            localIdentifier: '', ...(photo.animPath ? { animPath: photo.animPath } : {}),
          },
        });
      }
      return { drafts, imageKeys, photos, skipped };
    }

    /**
     * Writes the image records of a photo pick; in the browser then records each photo's print size in the
     * book (design §3). A slow commit keeps the records (they will land), so the prints are recorded then too; any
     * other failure records none. A failed print entry is logged only: the book falls back to the 2048 px file.
     */
    async function writePhotos(journalKey: string, drafts: ChangeDraft[], photos: PickedPhoto[]): Promise<void> {
      if (store.native()) {
        await write(drafts);
        return;
      }
      let slow: JournalWriteSlow | undefined;
      try {
        await write(drafts);
      } catch (error) {
        if (!(error instanceof JournalWriteSlow)) throw error;
        slow = error;
      }
      const tenantId = store.appStore.tenantId();
      const personKey = store.author()?.personKey;
      if (tenantId && personKey) {
        for (const photo of photos) {
          if (!isWebPhoto(photo)) continue;
          try {
            await store.bookService.setPrint(journalKey, tenantId, photo.imageKey, photo.printSize, personKey);
          } catch (error) {
            console.error('journal: recording the print size failed', photo.imageKey, error);
          }
        }
      }
      if (slow) throw slow;
    }

    /**
     * Where a section (or a conflict copy of one) lives — existence check only: every author may edit any
     * section (spec 1.126 §6); the merge, not the store, resolves a clash. A copy has no entity of its own,
     * so its footprint comes from the original's raw fields (the original may be archived by now).
     */
    function sectionOf(sectionKey: string): { footprint: FootprintView; journalKey: string; section: SectionView } {
      const entityKey = isConflictCopyKey(sectionKey) ? originalOfCopy(sectionKey) : sectionKey;
      const state = store.journalState()[entityStateKey('section', entityKey)];
      const footprintKey = isConflictCopyKey(sectionKey)
        ? Object.values(state?.fields['footprintKey'] ?? {})[0]?.value
        : viewOf(state)?.['footprintKey'];
      const fp = typeof footprintKey === 'string' ? footprint(footprintKey) : undefined;
      const section = fp?.sections.find((b) => b.key === sectionKey);
      if (!fp || !section) throw new Error(`unknown section ${sectionKey}`);
      return { footprint: fp, journalKey: fp.journalKey, section };
    }

    /**
     * The `bases` of a write: for every conflict field written, the winning hlc the editor started from, or
     * '' ("based on nothing") when there is none. `hlcs` must be captured when the editor OPENED: a value
     * delivered while it was open was never seen, so it must not count as a base (spec 1.126 anti-goal 1). A field without a base would make the record count as legacy
     * and switch conflict detection off for everything before it.
     */
    function basesOf(hlcs: Record<string, string>, fields: Record<string, unknown>, conflictFields: readonly string[]): Record<string, string> | undefined {
      const bases: Record<string, string> = {};
      for (const field of Object.keys(fields)) if (conflictFields.includes(field)) bases[field] = hlcs[field] ?? '';
      return Object.keys(bases).length > 0 ? bases : undefined;
    }

    /**
     * iPad (decision 8): a recorded track's photos into the journal as images, by their PhotoKit id — a 2048 px and a
     * 400 px JPEG through the plugin's original export (the picker imports the same renditions). A photo this iPad's
     * library does not have (taken on another device, outside a limited selection, iCloud offline) is skipped. The
     * browser cannot reach a Photos library: every photo is skipped there.
     */
    async function importTrackPhotos(journalKey: string, photos: TrackPhoto[]): Promise<{ drafts: ChangeDraft[]; keys: Record<string, string>; skipped: number }> {
      if (!store.native()) return { drafts: [], keys: {}, skipped: photos.length };
      const { drafts, keys, skipped } = await importTrackPhotoFiles(journalKey, photos); // shared with the iPhone's outbox
      return { drafts, keys, skipped };
    }

    const trackChecks = new Map<string, number>(); // journal key → when its tracks were last compared with the trips

    /**
     * Picks up corrections of recorded trips (mode, distance, cut points, name, hidden photos): each track of the
     * journal that this author brought in is compared with its trip on the server and the changed fields are written.
     * Only the owner can correct a track (OWNED_ENTITIES) and read its trip. Runs in the background when a journal
     * opens or comes online; a failure leaves the copy as it is until the next check. New photos are not imported here
     * (choosing the track again does that).
     */
    async function refreshTracks(journalKey: string): Promise<void> {
      const me = store.author()?.personKey;
      if (!journalKey || !me || !store.canWrite() || !store.online()) return;
      if (Date.now() - (trackChecks.get(journalKey) ?? 0) < TRACK_CHECK_MS) return;
      const own = tracksOf(store.journalState(), journalKey).filter((t) => t.authorKey === me && t.tripKey !== '');
      if (own.length === 0) return; // the journal may still be loading
      trackChecks.set(journalKey, Date.now());
      for (const { key, tripKey } of own) {
        try {
          const trip = await store.trackService.readFromServer(tripKey);
          const images = (): ImageView[] => [...imagesOf(store.journalState(), journalKey).values()];
          const before = trackOf(store.journalState(), journalKey, key);
          if (!trip?.track || !before || !isTrackOutdated(before, trip, images())) continue;
          const reads = await Promise.all(trip.track.sections.map((_, n) => store.trackService.readSection(tripKey, n, 'server')));
          const sections = trip.track.sections.map((s, n) => ({ mode: s.mode, points: reads[n].points, distanceM: s.distanceM }));
          const track = trackOf(store.journalState(), journalKey, key);
          const fields = track && trackCorrection(track, trip, sections, images());
          if (fields) await write([{ journalKey, entity: 'track', entityKey: key, op: 'set', fields }]);
        } catch (error) {
          console.warn(`journal: track ${key} was not compared with its trip`, error);
        }
      }
    }

    /** Re-reads the log after a download; keeps records a write added meanwhile. */
    async function reload(): Promise<void> {
      const stored = await store.db.listChanges();
      const ids = new Set(stored.map((c) => c.id));
      patchState(store, { changes: [...stored, ...store.changes().filter((c) => !ids.has(c.id))] });
    }

    /**
     * iPad: which 2048 px photos and clips of the active journal are on this device. `fileUrl.url` builds a file URL
     * whether the file exists or not, so the story page (clips) and the section picker's `displayUrl` (photos) ask this
     * set: a clip shows its poster with «Video noch nicht geladen», a photo its missing-photo frame, until the file
     * arrives (Firebase download or P2P). Photos are asked for only while a graphical editor is on: nothing else needs
     * them. Refreshed when the journal opens, after records or files were stored, and after an own import; a request
     * during a run leads to one more run after it, so a file that has just arrived is always seen.
     */
    const refreshPresentFiles = coalesced(async () => {
      const journalKey = store.activeJournalKey();
      if (!store.native() || !journalKey) return;
      const wanted = filesToCheckOnDevice(imagesOf(store.journalState(), journalKey), JOURNAL_GRAPHICAL_EDITORS.length > 0);
      const present = await filesOnDevice(pagesOf(wanted, PRINT_CHUNK), store.presentFiles(),
        async (files) => (await JournalPhotos.presentFiles({ journalKey, files })).files);
      // another journal was opened meanwhile: its own run follows
      if (store.activeJournalKey() === journalKey) patchState(store, { presentFiles: present });
    });

    /**
     * iPad: loads what «Gesichert» needs from SQLite for every journal — the records still waiting, the peer receipts
     * and the photo rows of the published files (unknown ones are looked up on disk and registered, as a sync round
     * does) — and keeps `localSince:<journalKey>` while a journal is only on this iPad (spec 1.232 §5.1).
     */
    let safetyTimer: ReturnType<typeof setTimeout> | undefined;
    let safetyRunning: Promise<void> | undefined;
    let safetyAgain = false;
    let safetyFirstAt: number | undefined; // the first trigger since the last reload started
    function scheduleSafety(): void {
      if (!store.native()) return;
      clearTimeout(safetyTimer);
      const now = Date.now();
      safetyFirstAt ??= now;
      const wait = Math.max(0, Math.min(SAFETY_DEBOUNCE_MS, safetyFirstAt + SAFETY_MAX_WAIT_MS - now));
      safetyTimer = setTimeout(() => {
        safetyFirstAt = undefined;
        void refreshSafety();
      }, wait);
    }

    async function refreshSafety(): Promise<void> {
      if (safetyRunning) {
        safetyAgain = true; // a change during the reload: once more afterwards
        return safetyRunning;
      }
      safetyRunning = (async () => {
        do {
          safetyAgain = false;
          try {
            await loadSafety();
          } catch (error) {
            console.warn('journal: the safety marks could not be read', error); // keep the last known marks
          }
        } while (safetyAgain);
      })().finally(() => (safetyRunning = undefined));
      return safetyRunning;
    }

    async function loadSafety(): Promise<void> {
      if (!store.native() || !store.ready()) return;
      const state = store.journalState();
      const deviceId = store.identity.deviceId();
      const pending = await store.db.pendingKeys();
      const now = Date.now();
      const safety: JournalStoreState['safety'] = {};
      for (const { key: journalKey } of journalsOf(state)) {
        const published = publishedPhotoFiles(footprintsOf(state, journalKey), imagesOf(state, journalKey), state);
        let rows = await photoRowsOf(journalKey);
        const unknown = published.filter((file) => !rows[file]); // a row with present = 0 is known: the sync round updates it
        if (unknown.length > 0) {
          await store.db.notePhotoFiles(journalKey, unknown, false);
          for (const chunk of pagesOf(unknown, PRINT_CHUNK)) {
            await store.db.notePhotoFiles(journalKey, (await JournalPhotos.presentFiles({ journalKey, files: chunk })).files, true);
          }
          rows = await photoRowsOf(journalKey);
        }
        const data: JournalSafetyData = {
          pending: pending.filter((p) => p.journalKey === journalKey),
          peerHeldSeq: await store.db.peerHeldSeq(journalKey),
          peerPhotos: [...await store.db.peerPhotos(journalKey)],
          photoRows: rows,
        };
        const stored = Number(await store.db.getMeta(META_LOCAL_SINCE + journalKey)) || undefined;
        let localSince = stored;
        if (safetyOfKeys(undefined, published, data, deviceId) === 'local') localSince ??= now;
        else localSince = undefined;
        if (localSince !== stored) await store.db.setMeta(META_LOCAL_SINCE + journalKey, localSince ? String(localSince) : '');
        safety[journalKey] = { ...data, localSince };
      }
      patchState(store, { safety, safetyAt: now });
    }

    async function photoRowsOf(journalKey: string): Promise<PhotoRows> {
      const rows: PhotoRows = {};
      for (const r of await store.db.photoFiles(journalKey)) rows[r.file] = { uploaded: r.uploaded, present: r.present };
      return rows;
    }

    async function loadHourSpeed(): Promise<void> {
      const speed = Number(await store.db.getMeta(META_UPLOAD_SPEED).catch(() => undefined));
      patchState(store, { hourSpeed: Number.isFinite(speed) && speed > 0 ? speed : undefined });
    }

    function syncContext(photoMode: JournalPhotoMode): JournalSyncContext | undefined {
      const author = store.author();
      const tenantId = store.appStore.tenantId();
      if (!store.native() || !store.ready() || !author || !tenantId) return undefined;
      return {
        tenantId,
        personKey: author.personKey,
        photoMode,
        photoFiles: (journalKey) => {
          const images = imagesOf(store.journalState(), journalKey);
          return { published: publishedPhotoFiles(footprintsOf(store.journalState(), journalKey), images, store.journalState()), all: allPhotoFiles(images) };
        },
        onRecordsStored: async () => {
          await reload();
          void refreshPresentFiles();
        },
        onPhotosStored: () => {
          store.fileUrl.refresh();
          void refreshPresentFiles();
        },
      };
    }

    async function syncNow(): Promise<void> {
      if (store.hour()) return; // the hour loop owns the rounds
      const ctx = syncContext(store.photoMode());
      if (!ctx) return;
      if (!(await Network.getStatus()).connected) return;
      await store.syncService.sync(ctx);
      // the peer secret arrives with the first sync of a journal: P2P can start now
      if (store.peerService.status().state === 'noSecret') void startPeers();
      void fillWeather();
    }

    /**
     * Weather for footprints that have a date and a position but no weather yet (spec §6.4, plan 8): at most
     * ten per round, never for a future day. A failure only means «next round».
     */
    let fillingWeather = false;
    async function fillWeather(): Promise<void> {
      if (fillingWeather || !store.author()) return;
      fillingWeather = true;
      try {
        const today = getTodayStr(DateFormat.StoreDate);
        const todo = journalsOf(store.journalState()).flatMap((j) => footprintsOf(store.journalState(), j.key))
          .filter((f) => /^\d{8}$/.test(f.date) && f.date <= today && f.latitude !== undefined && f.longitude !== undefined && !f.weather)
          .slice(0, 10);
        for (const fp of todo) {
          const weather = await store.syncService.fetchWeather(fp.date, fp.latitude as number, fp.longitude as number).catch(() => null);
          if (weather) await write([{ journalKey: fp.journalKey, entity: 'footprint', entityKey: fp.key, op: 'set', fields: { weather } }]);
        }
      } finally {
        fillingWeather = false;
      }
    }

    // Edit locks (spec 1.126 §6.2): memory + P2P + Firestore when online, all best effort.
    function receiveLock(lock: JournalLock): void {
      if (lock.journalKey !== store.activeJournalKey()) return;
      patchState(store, { locks: mergeLocks(store.locks(), [lock]) });
    }
    const heartbeats = new Map<string, ReturnType<typeof setInterval>>();
    let lockWatch: Subscription | undefined;
    let lockClock: ReturnType<typeof setInterval> | undefined;
    let watched = new Set<string>(); // entities the last Firestore snapshot held
    let lockJournalKey = ''; // the journal the lock state belongs to

    function publishLock(lock: JournalLock): void {
      patchState(store, { locks: mergeLocks(store.locks(), [lock]) });
      store.peerService.pushLock(lock);
      const tenantId = store.appStore.tenantId();
      // fire and forget: on Wi-Fi without internet a Firestore write never settles, and editing must not wait for it
      if (lock.until > 0 && tenantId) void Network.getStatus().then((n) => n.connected && void store.lockService.put(lock, tenantId));
    }

    function stopLockWatch(): void {
      lockWatch?.unsubscribe();
      lockWatch = undefined;
      lockJournalKey = '';
      watched = new Set();
      for (const timer of heartbeats.values()) clearInterval(timer);
      heartbeats.clear();
      patchState(store, { locks: {} });
    }

    /** Idempotent: starts the clock and, when online and not yet running for this journal, the Firestore watch. */
    async function startLockWatch(journalKey: string): Promise<void> {
      if (lockJournalKey !== journalKey) {
        stopLockWatch();
        lockJournalKey = journalKey;
      }
      patchState(store, { lockClock: Date.now() });
      lockClock ??= setInterval(() => patchState(store, { lockClock: Date.now() }), LOCK_CLOCK_MS);
      if (lockWatch || !(await Network.getStatus()).connected || lockWatch) return; // second check: another call may have won meanwhile
      lockWatch = store.lockService.watch(journalKey).subscribe((incoming) => {
        const now = new Set(incoming.map((l) => l.entityKey));
        // a lock document that vanished was released (deleted) by its holder
        const gone = [...watched].filter((k) => !now.has(k)).flatMap((k) => {
          const held = store.locks()[k];
          return held ? [{ ...held, until: 0 }] : [];
        });
        watched = now;
        patchState(store, { locks: mergeLocks(store.locks(), [...gone, ...incoming]) });
      });
    }

    /** P2P for the active journal while the app is in the foreground (spec §5.4). */
    async function startPeers(): Promise<void> {
      const journalKey = store.activeJournalKey();
      if (!store.native() || !store.ready() || !journalKey) return;
      await store.peerService.start({
        journalKey,
        displayName: store.author()?.name || 'iPad',
        changes: () => store.changes(),
        photoFiles: () => allPhotoFiles(imagesOf(store.journalState(), journalKey)),
        onRecordsStored: async () => {
          await reload();
          void refreshPresentFiles();
        },
        onPhotosStored: () => {
          store.fileUrl.refresh();
          void refreshPresentFiles();
        },
        onLock: receiveLock,
        authorKeys: () => journalAuthorKeys(store.journalState(), journalKey, store.changes()),
      }).catch(() => undefined);
    }

    let autoSync = false;
    function startAutoSync(): void {
      if (autoSync) return;
      autoSync = true;
      void Network.addListener('networkStatusChange', (status) => { if (status.connected) {
          void syncNow();
          const key = store.activeJournalKey();
          if (key) void startLockWatch(key); // a journal opened offline gets its watch now
        }
      });
      // iOS runs the peer link only in the foreground: stop it in the background, start it again on return
      void App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          void startPeers();
          void syncNow();
        } else void store.peerService.stop();
      });
      void startPeers();
      setInterval(() => void syncNow(), SYNC_INTERVAL_MS);
      void syncNow();
    }

    function areasOf(journalKey: string): MapArea[] {
      return parseMapAreas(viewOf(store.journalState()[entityStateKey('journal', journalKey)])?.['mapAreas']);
    }

    function positionsOf(journalKey: string): { lat: number; lng: number }[] {
      return footprintsOf(store.journalState(), journalKey)
        .filter((f) => f.latitude !== undefined && f.longitude !== undefined)
        .map((f) => ({ lat: f.latitude as number, lng: f.longitude as number }));
    }

    /** `${areaId}:${kind}` of the journal's layers usable on this iPad (ready, or partial with ≤ 10 % failed). */
    function usableLayers(journalKey: string): Set<string> {
      const prefix = `${journalKey}:`;
      const usable = new Set<string>();
      for (const [key, status] of Object.entries(store.offlineLayers())) {
        if (key.startsWith(prefix) && isUsable(status)) usable.add(key.slice(prefix.length));
      }
      return usable;
    }

    let worldBackground: TileJob[] | undefined;
    /**
     * Tiles of one area layer: its own plan plus the shared world background (GIBS z0–4), which every offline option
     * draws underneath — so one downloaded layer is enough for a working offline map. Freeing keeps the background while
     * any other plan needs it.
     */
    function layerPlan(journalKey: string, area: MapArea, layer: AreaLayer): TileJob[] {
      worldBackground ??= journalTilePlan([], []);
      return uniqueJobs([...worldBackground, ...areaLayerTilePlan(area, layer, positionsOf(journalKey))]);
    }

    /** Every (journal, area, layer) plan on this iPad except the excluded keys: the tiles a removal must keep. */
    function otherPlans(excluded: Set<string>): TileJob[] {
      return journalsOf(store.journalState()).flatMap((j) => areasOf(j.key).flatMap((area) => area.layers
        .filter((layer) => !excluded.has(layerKey(j.key, area.id, layer.kind)))
        .flatMap((layer) => layerPlan(j.key, area, layer))));
    }

    /** Older plugins have no tileStats: `undefined` = unknown size (never throws). */
    async function tileStats(paths: string[]): Promise<{ present: number; bytes: number } | undefined> {
      try {
        let present = 0;
        let bytes = 0;
        for (let i = 0; i < paths.length; i += STATS_CHUNK) {
          const r = await JournalPhotos.tileStats({ paths: paths.slice(i, i + STATS_CHUNK) });
          present += r.present;
          bytes += r.bytes;
        }
        return { present, bytes };
      } catch {
        return undefined;
      }
    }

    function setLayer(key: string, status: OfflineLayerStatus): void {
      patchState(store, { offlineLayers: { ...store.offlineLayers(), [key]: status } });
    }

    /**
     * The book's and the flyover's map layers (phase 3 `mapLayers`, by `source`): an area counts as downloaded when the
     * layer of its source is usable here — a satellite-only area outside Antarctica (source 'osm') never advertises
     * OpenStreetMap tiles it does not have. Areas written before phase 4 with every layer usable give the same output.
     */
    function mapLayersFor(journalKey: string): JournalTileSource[] {
      const usable = usableLayers(journalKey);
      const downloaded = new Set<string>();
      const areas = areasOf(journalKey).map((area) => {
        const layer = area.layers.find((l) => l.kind === KIND_OF_SOURCE[area.source]);
        if (!layer || !usable.has(`${area.id}:${layer.kind}`)) return area;
        downloaded.add(area.id);
        return { ...area, maxZoom: layer.maxZoom };
      });
      return mapLayers(areas, downloaded, store.native() ? store.fileUrl.dirUrl('tiles') : '');
    }

    /** The base layers offered for a journal's map in a view (phase 4 design §2); reactive in a computed. */
    function baseLayerOptionsFor(journalKey: string, view: Bbox | undefined): BaseLayerOption[] {
      return baseLayerOptions({
        online: store.online(), google: store.google(), areas: areasOf(journalKey), usable: usableLayers(journalKey), view,
        tilesBaseUrl: store.native() ? store.fileUrl.dirUrl('tiles') : '',
      });
    }

    // Google Map Tiles sessions (phase 4 design §1): requested in the background online, dropped offline, offered only after
    // one successful Google request (JournalGoogleSessions: a Wi-Fi without internet reports «connected»).
    const GOOGLE_CHECK_MS = 60 * 60 * 1000; // hourly while online: renews a session before it expires, re-proves after a drop
    const googleSessions = new JournalGoogleSessions(
      store.googleTiles, () => store.i18nService.getActiveLang() || 'de', () => store.online(), (google) => patchState(store, { google }),
    );

    /** A Google layer's tiles were refused (expired session): a new session, at most every 5 min; never awaited. */
    function renewGoogle(mapType: GoogleMapType): void {
      googleSessions.renew(mapType);
    }

    /** `checked`: start or resume, so the Google types are proven (again) even when the online state did not change. */
    function setOnline(connected: boolean, checked = false): void {
      const was = store.online();
      patchState(store, { online: connected });
      if (!connected) googleSessions.drop();
      else if (!was || checked) googleSessions.refresh(checked); // offline → online, start or resume; not on every event
    }

    /**
     * Start and resume: the network status first (iOS does not reliably report it on resume), then the Google proof.
     * Never awaited: an offline start must not wait for the network.
     */
    function checkNetwork(): void {
      void Network.getStatus().then((status) => setOnline(status.connected, true), () => setOnline(!isOffline(), true));
    }

    let networkWatch = false;
    /**
     * Online state and Google sessions for every platform: the network status, a refresh when the app returns to the
     * foreground (native appStateChange, browser visibilitychange — iOS resume does not reliably report the network) and
     * an hourly check. Nothing here is awaited: an offline start must not wait for the network.
     */
    function startNetworkWatch(): void {
      if (networkWatch) return;
      networkWatch = true;
      void Network.addListener('networkStatusChange', (status) => setOnline(status.connected)).catch(() => undefined);
      checkNetwork();
      if (store.native()) {
        void App.addListener('appStateChange', ({ isActive }) => { if (isActive) checkNetwork(); }).catch(() => undefined);
      } else if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkNetwork(); });
      }
      setInterval(() => googleSessions.refresh(), GOOGLE_CHECK_MS);
    }

    // One offline download at a time (design §4); «Pause» stops it, «Fortsetzen» resumes through the present-tile skip.
    let running: { key: string; done: Promise<void> } | undefined;

    async function runLayerDownload(journalKey: string, area: MapArea, layer: AreaLayer): Promise<void> {
      const key = layerKey(journalKey, area.id, layer.kind);
      const prev = store.offlineLayers()[key] ?? NO_OFFLINE_LAYER;
      const jobs = layerPlan(journalKey, area, layer);
      const total = jobs.length;
      let done = 0; // present, written or marked empty
      let failed = 0;
      let empty = 0;
      const written: string[] = [];
      const progress = () => setLayer(key, { ...prev, state: 'loading', total, done, failed, empty });
      progress();
      try {
        // tiles already on the iPad (markers included) count as done without a request
        const todo: TileJob[] = [];
        for (let i = 0; i < jobs.length && !cancelMap; i += PRESENT_CHUNK) {
          const chunk = jobs.slice(i, i + PRESENT_CHUNK);
          const present = new Set((await JournalPhotos.presentTiles({ paths: chunk.map((j) => j.path) })).paths);
          for (const job of chunk) if (present.has(job.path)) done += 1; else todo.push(job);
          progress();
        }

        let osm: Promise<OsmExtract> | undefined;
        let next = 0;
        const worker = async (): Promise<void> => {
          while (!cancelMap && next < todo.length) {
            const job = todo[next++];
            try {
              if (job.source === 'osm') {
                osm ??= OsmExtract.open();
                const tile = await (await osm).tile(job.z, job.x, job.y);
                if (tile) {
                  await JournalPhotos.writeTile({ path: job.path, data: toBase64(tile) });
                  written.push(job.path);
                } else {
                  // no tile in the build (open sea): a zero-byte marker, so «Fortsetzen» skips it. An older plugin
                  // refuses the empty write for this path: that counts as failed, as before phase 4.
                  await JournalPhotos.writeTile({ path: job.path, data: '' });
                  empty += 1;
                }
              } else {
                const result = await JournalPhotos.downloadTile({ url: job.url, path: job.path });
                if (result.empty) empty += 1;
                else if (!result.skipped) written.push(job.path);
              }
              done += 1;
            } catch {
              failed += 1; // a timeout, a server error: retried on «Fortsetzen» / «Aktualisieren»
            }
            progress();
          }
        };
        await Promise.all(Array.from({ length: MAP_WORKERS }, () => worker()));
      } catch (error) {
        console.error('journal: offline layer download stopped', key, error);
      }
      failed = total - done; // tiles not reached (pause, error) are missing too
      const added = await tileStats(written);
      const all = await tileStats(jobs.map((j) => j.path));
      const result = finishRun(prev, { total, done, failed, empty, added: added?.bytes ?? prev.added, bytes: all?.bytes }, new Date().toISOString());
      setLayer(key, result);
      await store.db.setMeta(offlineAreaKey(journalKey, area.id, layer.kind), JSON.stringify(result));
    }

    /** Frees the tiles of the given layers that no other plan needs and forgets their state. */
    async function freeLayers(journalKey: string, area: MapArea, layers: AreaLayer[]): Promise<number> {
      if (!store.native() || layers.length === 0) return 0;
      const keys = layers.map((l) => layerKey(journalKey, area.id, l.kind));
      if (running && keys.includes(running.key)) {
        cancelMap = true;
        await running.done.catch(() => undefined); // its state is replaced below either way
      }
      const own = uniqueJobs(layers.flatMap((l) => layerPlan(journalKey, area, l)));
      const paths = layerTilesToFree(own, otherPlans(new Set(keys)));
      let deleted = 0;
      for (let i = 0; i < paths.length; i += STATS_CHUNK) {
        deleted += (await JournalPhotos.deleteTiles({ paths: paths.slice(i, i + STATS_CHUNK) })).deleted;
      }
      for (const layer of layers) {
        setLayer(layerKey(journalKey, area.id, layer.kind), NO_OFFLINE_LAYER);
        await store.db.setMeta(offlineAreaKey(journalKey, area.id, layer.kind), JSON.stringify(NO_OFFLINE_LAYER));
      }
      return deleted;
    }

    /** Tile count and size on disk of the journal's downloaded layers (native tileStats; unknown on older plugins). */
    async function refreshTileStats(journalKey: string): Promise<void> {
      if (!store.native()) return;
      for (const area of areasOf(journalKey)) {
        for (const layer of area.layers) {
          const key = layerKey(journalKey, area.id, layer.kind);
          const status = store.offlineLayers()[key];
          if (!status || status.state === 'none' || status.state === 'loading') continue;
          const stats = await tileStats(layerPlan(journalKey, area, layer).map((j) => j.path));
          if (!stats) return; // no tileStats in this plugin: sizes stay unknown
          const current = store.offlineLayers()[key];
          if (!current || current.state === 'none' || current.state === 'loading') continue; // changed meanwhile
          const updated = { ...current, tiles: stats.present, bytes: stats.bytes };
          setLayer(key, updated);
          await store.db.setMeta(offlineAreaKey(journalKey, area.id, layer.kind), JSON.stringify(updated));
        }
      }
    }

    /**
     * Native init: this iPad's per-layer download state from SQLite, migrating the phase 3 per-journal record once.
     * Returns the journals that were migrated (their tile counts are filled by a background tileStats run) and the layers
     * without any record (`recoverOfflineLayers` looks for their tiles on disk).
     */
    async function loadOfflineLayers(): Promise<{ migrated: string[]; unrecorded: { journalKey: string; area: MapArea; layer: AreaLayer }[] }> {
      const offlineLayers: Record<string, OfflineLayerStatus> = {};
      const migrated: string[] = [];
      const unrecorded: { journalKey: string; area: MapArea; layer: AreaLayer }[] = [];
      for (const journal of journalsOf(store.journalState())) {
        const areas = areasOf(journal.key);
        let found = false;
        for (const area of areas) {
          for (const layer of area.layers) {
            const raw = await store.db.getMeta(offlineAreaKey(journal.key, area.id, layer.kind));
            if (raw === undefined) continue;
            found = true;
            const status = parseOfflineLayer(raw);
            // a run the app was closed during resumes as incomplete
            offlineLayers[layerKey(journal.key, area.id, layer.kind)] = status.state === 'loading' ? { ...status, state: 'partial' } : status;
          }
        }
        if (found) continue;
        const legacy = parseLegacyOfflineMap(await store.db.getMeta(META_OFFLINE_MAP + journal.key));
        if (!legacy) {
          for (const area of areas) for (const layer of area.layers) unrecorded.push({ journalKey: journal.key, area, layer });
          continue;
        }
        for (const [areaLayer, status] of Object.entries(migrateOfflineMap(legacy, areas))) {
          const [areaId, kind] = [areaLayer.slice(0, areaLayer.lastIndexOf(':')), areaLayer.slice(areaLayer.lastIndexOf(':') + 1) as MapLayerKind];
          offlineLayers[layerKey(journal.key, areaId, kind)] = status;
          await store.db.setMeta(offlineAreaKey(journal.key, areaId, kind), JSON.stringify(status));
        }
        await store.db.setMeta(META_OFFLINE_MAP + journal.key, JSON.stringify({ state: 'none', migrated: true }));
        migrated.push(journal.key);
      }
      patchState(store, { offlineLayers });
      return { migrated, unrecorded };
    }

    /**
     * Layers of a journal with no download record at all, whose tiles may still be on the iPad: after an app update the
     * records were gone while the files in Documents stayed, and the map showed nothing offline. A sample of the area's
     * own tiles decides cheaply; only a layer with tiles there is counted in full (`recoveredLayer`). The answer is
     * stored either way («none» too), so each layer is looked at once. Background, never throws.
     */
    async function recoverOfflineLayers(unrecorded: { journalKey: string; area: MapArea; layer: AreaLayer }[]): Promise<void> {
      for (const { journalKey, area, layer } of unrecorded) {
        const key = layerKey(journalKey, area.id, layer.kind);
        const own = areaLayerTilePlan(area, layer, positionsOf(journalKey));
        const sample = await tileStats(own.slice(0, RECOVER_SAMPLE).map((j) => j.path));
        if (!sample) return; // no tileStats in this plugin: nothing to look at
        const plan = layerPlan(journalKey, area, layer);
        const stats = sample.present > 0 ? await tileStats(plan.map((j) => j.path)) : undefined;
        const status = stats ? recoveredLayer(plan.length, stats, new Date().toISOString()) : undefined;
        const current = store.offlineLayers()[key];
        if (current && current.state !== 'none') continue; // downloaded meanwhile
        if (status) setLayer(key, status);
        await store.db.setMeta(offlineAreaKey(journalKey, area.id, layer.kind), JSON.stringify(status ?? NO_OFFLINE_LAYER));
      }
    }

    /** Landing sites of the journal's map presets, as named points on the map. */
    function mapPlacesFor(journalKey: string): MapPlace[] {
      return mapPlaces(areasOf(journalKey));
    }

    /** Online: reads the minimum app version for writes and caches it. Offline the cached value stays. Never throws. */
    async function refreshWriteMinVersion(): Promise<void> {
      try {
        if (!(await Network.getStatus()).connected) return;
        const snap = await getDoc(doc(store.firestore, 'app-version', 'app-version'));
        const value = (snap.data() as AppVersionConfig | undefined)?.journalWriteMinVersion;
        const minVersion = typeof value === 'string' ? value : '';
        if (store.native()) await store.db.setMeta(META_WRITE_MIN_VERSION, minVersion); // SQLite is native-only
        patchState(store, { writeMinVersion: minVersion });
      } catch (error) {
        console.error('journal: reading the minimum write version failed', error);
      }
    }

    let cancelMap = false;

    // one shared load: a second page instance must not replace state that a write already extended
    let loading: Promise<void> | undefined;

    /** The photos and clips some footprint of the journal shows (the picker's «verwendet», 1.234). */
    function usedImageKeys(journalKey: string): Set<string> {
      return new Set(footprintsOf(store.journalState(), journalKey).flatMap((f) => f.sections)
        .flatMap((s) => [...sectionImageKeys(s), ...sectionClipKeys(s)]));
    }

    function coverChoices(journalKey: string): { key: string; url: string }[] {
      const images = imagesOf(store.journalState(), journalKey);
      const seen = new Set<string>();
      // a video section lists its clips apart (`clips`): a poster is never a cover
      return footprintsOf(store.journalState(), journalKey).flatMap((f) => f.sections).flatMap((s) => sectionImageKeys(s))
        .filter((k) => images.has(k) && !seen.has(k) && seen.add(k))
        .map((key) => ({ key, url: store.fileUrl.url(images.get(key)?.path400) }));
    }

    /**
     * The printed author names of the book (ruling R13), one source for the preview and the export request: the
     * journal's author list, and the signed-in person when they are not on it (yet). Names longer than the callable
     * accepts are shortened; an author without a name maps to '' (the book prints no name line then).
     */
    function bookAuthorNames(journalKey: string): Record<string, string> {
      const view = viewOf(store.journalState()[entityStateKey('journal', journalKey)]);
      const authors = Array.isArray(view?.['authors']) ? (view['authors'] as AvatarInfo[]) : [];
      const clip = (s: string) => (s.length > BOOK_LABEL_MAX ? s.slice(0, BOOK_LABEL_MAX - 1) + '…' : s);
      const out: Record<string, string> = {};
      for (const a of authors) if (a?.key) out[a.key] = clip(`${a.name1 ?? ''} ${a.name2 ?? ''}`.trim() || (a.label ?? ''));
      const me = store.appStore.currentPerson();
      const myKey = store.appStore.currentUser()?.personKey;
      if (me && myKey && out[myKey] === undefined) out[myKey] = clip(`${me.firstName} ${me.lastName}`.trim());
      return out;
    }

    return {
      init(): Promise<void> {
        loading ??= (async () => {
          if (!store.native()) {
            patchState(store, { ready: true });
            void refreshWriteMinVersion(); // the browser has no cache: below the minimum it reads but does not write
            return;
          }
          try {
            await store.identity.init();
            patchState(store, {
              changes: await store.db.listChanges(), ready: true, error: '',
              photoMode: parsePhotoMode(await store.db.getMeta(META_PHOTO_MODE), await store.db.getMeta(META_PHOTOS_PAUSED)),
              activeJournalKey: (await store.db.getMeta(META_ACTIVE_JOURNAL)) ?? '',
              writeMinVersion: (await store.db.getMeta(META_WRITE_MIN_VERSION)) ?? '',

            });
            const { migrated, unrecorded } = await loadOfflineLayers(); // SQLite only
            for (const journalKey of migrated) void refreshTileStats(journalKey); // background: sizes of migrated layers
            void recoverOfflineLayers(unrecorded).catch(() => undefined); // background: downloads whose record was lost
            startAutoSync();
            void refreshWriteMinVersion(); // fire and forget: never blocks startup
            if (store.activeJournalKey()) void startLockWatch(store.activeJournalKey());
          } catch (error) {
            loading = undefined; // allow a retry
            patchState(store, { ready: true, error: String(error) });
          }
        })();
        return loading;
      },

      syncNow,
      scheduleSafety,

      /**
       * The web view for authors (plan 8): the journals this person writes in, loaded from Firestore and merged
       * like on the iPad. Read-only — writing stays on the iPad (spec §9.5).
       */
      /**
       * The web view for authors (plan 8): the journals this person writes in, live from Firestore — a footprint the
       * iPad publishes, or a photo it uploads later, appears without a reload. Started once per person; `stopWeb()`
       * on logout. Photo links that were missing or are about to expire are asked for again on every change and once
       * a minute (`JournalFileUrlService.refreshWeb`).
       */
      loadWeb(personKey: string): void {
        if (store.native() || (stopWeb && webPersonKey === personKey)) return;
        stopWebView();
        webPersonKey = personKey;
        stopWeb = store.syncService.watchRemoteJournals(
          personKey,
          (snapshot) => {
            // own writes not yet in the snapshot stay visible until Firestore confirms them
            const merged = mergePending(snapshot, pending);
            pending = merged.pending;
            patchState(store, { changes: merged.changes, ready: true, error: '', webLoaded: true });
            store.webWriter.receiveClocks(snapshot.map((c) => c.hlc));
            store.fileUrl.refreshWeb();
          },
          (error) => patchState(store, { ready: true, error: String(error), webLoaded: true }),
        );
        webRefresh = setInterval(() => store.fileUrl.refreshWeb(), 60_000);
      },

      /** Stops the live web view (logout, or another person signs in). */
      stopWeb(): void {
        stopWebView();
      },

      /**
       * «Druck-PDF erstellen» / «Bildschirm-PDF» on the book page (browser only): draws and uploads the book maps that
       * are not in the bucket yet, then runs the exportJournalBook function. Progress of the PDF itself is in the book
       * document (`export`); this status covers the maps and the call. Only one export at a time.
       */
      async exportBook(journalKey: string, kind: 'print' | 'screen'): Promise<BookExportStatus> {
        const tenantId = store.appStore.tenantId();
        const running = store.bookExport();
        if (store.native() || !tenantId || running.phase === 'maps' || running.phase === 'pdf') return running;
        const setStatus = (status: BookExportStatus) => { patchState(store, { bookExport: status }); return status; };
        const transport = Object.fromEntries(TRANSPORT_MODES.map((m) => [m, store.i18n[`transport_${m}`]()])) as Record<TransportMode, string>;
        const layers = mapLayersFor(journalKey);
        const labels = bookLabelsOf(store.bookI18n, transport, layers.filter((l) => l.kind !== 'vector').map((l) => l.attribution));
        const authorNames = bookAuthorNames(journalKey);
        return store.bookExporter.run({ journalKey, kind, state: store.journalState(), layers, labels, authorNames }, setStatus);
      },

      /** Comments of a footprint (plan 7), oldest first — from the log, so offline too. */
      comments(footprintKey: string): CommentView[] {
        return commentsOf(store.journalState(), footprintKey);
      },

      /** The reaction chips of a section or image (`section.<key>` / `image.<key>`), own ones marked — from the log, offline too. */
      feedbackReactions(parentKey: string): ReactionSummary[] {
        return reactionsOf(store.journalState(), parentKey, store.author()?.personKey ?? '');
      },

      /** The comments of a section or image, oldest first, own ones marked — from the log, offline too. */
      feedbackComments(parentKey: string): FeedbackComment[] {
        return commentsOfParent(store.journalState(), parentKey, store.author()?.personKey ?? '');
      },

      /**
       * Switches the author's `emoji` on a section or image on or off (spec 1.154 §7, plan decision 1): one record,
       * a `create` the first time, a `set` with the other `active` after that. A re-added reaction keeps its first
       * `createdAt`, so its chip stays where it was.
       */
      async toggleReaction(parentKey: string, footprintKey: string, emoji: string): Promise<void> {
        const fp = footprint(footprintKey);
        const me = store.author();
        const parent = parseParentKey(parentKey);
        if (!fp || !parent) throw new Error(`unknown feedback parent ${parentKey} in footprint ${footprintKey}`);
        if (!me) throw new JournalWriteRefused('noAuthor');
        const state = store.journalState();
        const key = reactionKey(parent, me.personKey, emoji);
        if (!key) throw new Error(`journal: no reaction key for ${parentKey}`);
        const previous = viewOf(state[entityStateKey('reaction', key)])?.['createdAt'];
        const createdAt = typeof previous === 'string' && previous !== '' ? previous : new Date().toISOString();
        const change = reactionWrite(state, parent, footprintKey, me.personKey, emoji, !isReactionActive(state, key), createdAt);
        if (!change) return;
        await write([{ journalKey: fp.journalKey, entity: 'reaction', entityKey: change.entityKey, op: change.op, fields: change.fields }]);
      },

      /** A comment on a section or image; it keeps the footprint, so the notifications and the book group by it. */
      async addComment(parentKey: string, footprintKey: string, text: string): Promise<void> {
        const fp = footprint(footprintKey);
        const me = store.author();
        if (!fp || !parseParentKey(parentKey)) throw new Error(`unknown feedback parent ${parentKey} in footprint ${footprintKey}`);
        if (!me) throw new JournalWriteRefused('noAuthor');
        const trimmed = text.trim().slice(0, COMMENT_MAX);
        if (trimmed === '') return;
        await write([{
          journalKey: fp.journalKey, entity: 'comment', entityKey: crypto.randomUUID(), op: 'create',
          fields: { parentKey, footprintKey, text: trimmed, authorName: me.name, createdAt: new Date().toISOString() },
        }]);
      },

      /** Deletes one's own comment (owned entity: another author's archive would not count anyway). */
      async archiveComment(commentKey: string): Promise<void> {
        const comment = viewOf(store.journalState()[entityStateKey('comment', commentKey)]);
        const fp = typeof comment?.['footprintKey'] === 'string' ? footprint(comment['footprintKey']) : undefined;
        if (!fp) return;
        if (store.journalState()[entityStateKey('comment', commentKey)]?.ownerKey !== store.author()?.personKey) {
          throw new JournalWriteRefused('notOwner');
        }
        await write([{ journalKey: fp.journalKey, entity: 'comment', entityKey: commentKey, op: 'archive', fields: {} }]);
      },

      /** The journal's guests as recorded on the journal (`guests: { person }[]`). */
      guests(journalKey: string): AvatarInfo[] {
        const view = viewOf(store.journalState()[entityStateKey('journal', journalKey)]);
        return (Array.isArray(view?.['guests']) ? (view['guests'] as { person?: AvatarInfo }[]) : [])
          .map((g) => g.person).filter((p): p is AvatarInfo => !!p && typeof p.key === 'string');
      },

      /** Adds a guest to the journal (a journal record); the link itself comes from manageJournalGuest. */
      async addGuest(journalKey: string, person: AvatarInfo): Promise<void> {
        const view = viewOf(store.journalState()[entityStateKey('journal', journalKey)]);
        const current = Array.isArray(view?.['guests']) ? (view['guests'] as { person: AvatarInfo }[]) : [];
        if (current.some((g) => g.person?.key === person.key)) return;
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'set', fields: { guests: [...current, { person }] } }]);
        void syncNow();
      },

      /** Takes a guest off the list. Not listed here (shown by their link only): nothing is written — this device's list may be out of date. */
      async removeGuest(journalKey: string, personKey: string): Promise<void> {
        const view = viewOf(store.journalState()[entityStateKey('journal', journalKey)]);
        const current = Array.isArray(view?.['guests']) ? (view['guests'] as { person: AvatarInfo }[]) : [];
        if (!current.some((g) => g.person?.key === personKey)) return;
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'set', fields: { guests: current.filter((g) => g.person?.key !== personKey) } }]);
        void syncNow();
      },

      /** The journal's map areas (plan 6b), from the journal field `mapAreas`. */
      mapAreas(journalKey: string): MapArea[] {
        return areasOf(journalKey);
      },

      /** This iPad's download state of one area layer. */
      offlineLayer(journalKey: string, areaId: string, kind: MapLayerKind): OfflineLayerStatus {
        return store.offlineLayers()[layerKey(journalKey, areaId, kind)] ?? NO_OFFLINE_LAYER;
      },

      mapLayersFor,
      mapPlacesFor,
      baseLayerOptionsFor,

      /** The effective base layer for a journal's map in a view: the stored choice when offered, else the default. */
      selectedBaseLayerFor(journalKey: string, view: Bbox | undefined): BaseLayerOption['id'] {
        return pickBaseLayer(baseLayerOptionsFor(journalKey, view), store.baseLayerId() || undefined);
      },

      /** Stores the chosen base layer on this device. */
      selectBaseLayer(id: string): void {
        patchState(store, { baseLayerId: id });
        try {
          localStorage.setItem(BASE_LAYER_KEY, id);
        } catch {
          // storage unavailable (private mode): the choice lasts for this session
        }
      },

      /** Switches the «Eisberge» overlay on this device; switching it on loads the current positions (spec 2.122). */
      toggleIcebergs(): void {
        const on = !store.icebergsOn();
        patchState(store, { icebergsOn: on });
        store.icebergService.setOn(on);
        if (on) void loadIcebergs();
      },

      loadIcebergs,

      /**
       * The viewport copyright of the Google layer (attribution, design §1): of `mapType`, else the stored Google choice.
       * '' offline or without a session. The caller debounces.
       */
      async googleAttribution(view: Bbox, zoom: number, mapType?: GoogleMapType): Promise<string> {
        const type = mapType ?? (store.baseLayerId() === 'google-satellite' && store.google().satellite ? 'satellite' : 'roadmap');
        const session = googleSessions.session(type);
        if (!store.online() || !session) return '';
        const [west, south, east, north] = view;
        return store.googleTiles.attribution(session, { west, south, east, north }, zoom);
      },

      /** Writes the whole area list in the shape both builds read (`areaForWrite`); refuses a layer outside its region. */
      async addMapArea(journalKey: string, area: MapArea): Promise<void> {
        const areas = areasOf(journalKey);
        if (areas.some((a) => a.id === area.id)) return;
        if (area.preset === undefined && area.layers.some((l) => !layerKindsFor(area.bbox).includes(l.kind))) {
          throw new Error(`journal: a layer of area ${area.id} is not offered for its region`);
        }
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'set', fields: { mapAreas: [...areas, area].map(areaForWrite) } }]);
      },

      async removeMapArea(journalKey: string, areaId: string): Promise<void> {
        const areas = areasOf(journalKey);
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'set', fields: { mapAreas: areas.filter((a) => a.id !== areaId).map(areaForWrite) } }]);
      },

      /** «Ebene hinzufügen»: a new layer on a synced area (the other iPad sees it as not downloaded). */
      async addAreaLayer(journalKey: string, areaId: string, layer: AreaLayer): Promise<void> {
        const areas = areasOf(journalKey);
        const area = areas.find((a) => a.id === areaId);
        if (!area || area.layers.some((l) => l.kind === layer.kind)) return;
        if (area.preset !== undefined || !layerDetailLevels(layer.kind, area.bbox).some((level) => level.maxZoom === layer.maxZoom)) {
          throw new Error(`journal: layer ${layer.kind}/${layer.maxZoom} is not offered for area ${areaId}`);
        }
        const updated = areas.map((a) => (a.id === areaId ? { ...a, layers: [...a.layers, { kind: layer.kind, maxZoom: layer.maxZoom }] } : a));
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'set', fields: { mapAreas: updated.map(areaForWrite) } }]);
      },

      /** «Gebiet löschen»: removes the area from the synced journal (both iPads), then frees its tiles on this iPad. */
      async deleteArea(journalKey: string, areaId: string): Promise<void> {
        const area = areasOf(journalKey).find((a) => a.id === areaId);
        if (!area) return;
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'set',
          fields: { mapAreas: areasOf(journalKey).filter((a) => a.id !== areaId).map(areaForWrite) } }]);
        await freeLayers(journalKey, area, area.layers);
      },

      /**
       * Downloads one area layer (design §4; «Laden», «Fortsetzen», «Aktualisieren»): raster tiles natively, OpenStreetMap
       * tiles from the Protomaps build; present tiles are skipped. One download at a time.
       */
      async downloadAreaLayer(journalKey: string, areaId: string, kind: MapLayerKind): Promise<void> {
        if (!store.native() || running) return;
        const area = areasOf(journalKey).find((a) => a.id === areaId);
        const layer = area?.layers.find((l) => l.kind === kind);
        if (!area || !layer) return;
        cancelMap = false;
        const done = runLayerDownload(journalKey, area, layer).finally(() => { running = undefined; });
        running = { key: layerKey(journalKey, areaId, kind), done };
        await done;
      },

      pauseDownload(): void {
        cancelMap = true;
      },

      /** «Entfernen»: frees this layer's tiles on this iPad only; the area and its layer stay in the journal. */
      async freeAreaLayer(journalKey: string, areaId: string, kind: MapLayerKind): Promise<number> {
        const area = areasOf(journalKey).find((a) => a.id === areaId);
        const layer = area?.layers.find((l) => l.kind === kind);
        return area && layer ? freeLayers(journalKey, area, [layer]) : 0;
      },

      refreshTileStats,
      startNetworkWatch,
      renewGoogle,

      /**
       * «Fotos fürs Buch hochladen» (book export): exports this author's photos of the book from the iPad's own Photos
       * library in print size, uploads them and records each one in `prints` (targeted write, so the other author's
       * entries are untouched). Photos already in `prints` are skipped, so a stopped run resumes where it ended.
       */
      async uploadBookPrints(journalKey: string): Promise<BookPrintStatus> {
        const author = store.author();
        const tenantId = store.appStore.tenantId();
        if (!store.native() || !author || !tenantId || store.bookPrints().state === 'running') return store.bookPrints();
        const setStatus = (status: BookPrintStatus) => { patchState(store, { bookPrints: status }); return status; };
        // 'running' is set before the first await, so a second tap cannot start a second run
        let status: BookPrintStatus = setStatus({ ...NO_BOOK_PRINTS, state: 'running', journalKey });
        let candidates: ImageView[];
        try {
          if (!(await Network.getStatus()).connected) return setStatus({ ...NO_BOOK_PRINTS, state: 'offline', journalKey });
          const book = (await firstValueFrom(store.bookService.book$(journalKey))) ?? new JournalBookModel();
          candidates = bookPrintCandidates(store.journalState(), journalKey, book, author.personKey);
        } catch (error) {
          setStatus(NO_BOOK_PRINTS); // never stay at 'running'
          throw error;
        }
        status = setStatus({ ...status, total: candidates.length });
        try {
          for (const chunk of pagesOf(candidates, PRINT_CHUNK)) {
            const exported = new Map<string, { imageKey: string; size: { width: number; height: number } }>(); // by file
            for (const image of chunk) {
              const file = printFileOf(image.key);
              const result = await JournalPhotos.exportOriginal({
                journalKey, localIdentifier: image.localIdentifier, file, fillLongPx: PRINT_FILL_LONG_PX, fillShortPx: PRINT_FILL_SHORT_PX,
              });
              if ('skipped' in result) {
                const missing = result.skipped === 'notAccessible' || result.skipped === 'notOnDevice';
                status = setStatus({ ...status, done: status.done + 1, missing: status.missing + (missing ? 1 : 0), failed: status.failed + (missing ? 0 : 1) });
              } else {
                exported.set(file, { imageKey: image.key, size: result });
              }
            }
            const stored = new Set(exported.size > 0 ? await store.syncService.uploadPrintFiles(journalKey, [...exported.keys()]) : []);
            for (const [file, { imageKey, size }] of exported) {
              let ok = stored.has(file);
              if (ok) {
                try {
                  await store.bookService.setPrint(journalKey, tenantId, imageKey, size, author.personKey);
                } catch {
                  ok = false; // the file is up, but the book does not know it yet: next run finds it and records it
                }
              }
              await JournalPhotos.deleteFile({ journalKey, file }).catch(() => undefined); // never keep print files on the iPad
              status = setStatus({ ...status, done: status.done + 1, uploaded: status.uploaded + (ok ? 1 : 0), failed: status.failed + (ok ? 0 : 1) });
            }
          }
        } catch {
          // a callable or plugin failure ends the run; what was recorded stays, the rest is counted as failed
          status = { ...status, failed: status.failed + (status.total - status.done), done: status.total };
        }
        return setStatus({ ...status, state: 'done' });
      },

      /** The journal now open becomes the active one: P2P switches to it. */
      async openJournal(journalKey: string): Promise<void> {
        await loading;
        if (!store.native()) {
          // browser: no SQLite meta, no peers — only the edit locks of this journal
          patchState(store, { activeJournalKey: journalKey });
          void refreshTracks(journalKey);
          await startLockWatch(journalKey);
          return;
        }
        void refreshTracks(journalKey);
        if (store.activeJournalKey() === journalKey) {
          void refreshPresentFiles();
          await startLockWatch(journalKey); // restored at startup, or opened offline before
          return;
        }
        patchState(store, { activeJournalKey: journalKey, presentFiles: {} });
        void refreshPresentFiles();
        await store.db.setMeta(META_ACTIVE_JOURNAL, journalKey);
        await startPeers();
        await startLockWatch(journalKey);
      },

      /**
       * Takes the edit lock on a section or footprint. Returns the other person's live lock when refused,
       * otherwise locks it for this author and keeps renewing it until `releaseLock`.
       */
      async acquireLock(journalKey: string, entityKey: string): Promise<JournalLock | undefined> {
        const me = store.author();
        if (!me) return undefined;
        const other = lockedBy(store.locks(), entityKey, me.personKey, Date.now());
        if (other) return other;
        const renew = (): void =>
          publishLock({ journalKey, entityKey, personKey: me.personKey, name: me.name, until: Date.now() + LOCK_TTL_MS });
        clearInterval(heartbeats.get(entityKey));
        heartbeats.set(entityKey, setInterval(() => renew(), LOCK_HEARTBEAT_MS));
        renew();
        return undefined;
      },

      async releaseLock(journalKey: string, entityKey: string): Promise<void> {
        const me = store.author();
        clearInterval(heartbeats.get(entityKey));
        heartbeats.delete(entityKey);
        if (!me) return;
        const held = store.locks()[entityKey];
        if (held && held.personKey !== me.personKey) return; // never clear someone else's lock
        const lock: JournalLock = { journalKey, entityKey, personKey: me.personKey, name: me.name, until: 0 };
        patchState(store, { locks: mergeLocks(store.locks(), [lock]) });
        store.peerService.pushLock(lock);
        void Network.getStatus().then((n) => n.connected && void store.lockService.release(journalKey, entityKey));
      },

      /** The live lock another person holds on this entity, else undefined (re-evaluated every 15 s). */
      lockOf(entityKey: string): JournalLock | undefined {
        store.lockClock();
        const me = store.author()?.personKey ?? '';
        return lockedBy(store.locks(), entityKey, me, Date.now());
      },

      /**
       * The Internet hour (spec 1.232 §5.3): rounds back to back — records first, then small photos of all journals,
       * large ones, videos; no photo downloads — until the hour ends, `endHour()` is called, or a round ends with
       * nothing waiting. The measured upload speed is saved by the sync service for the next estimate.
       */
      async startHour(): Promise<void> {
        if (store.hour()) return;
        const first = syncContext('uploadOnly'); // the hour uploads even when photos are paused
        if (!first) return;
        const startedAt = Date.now();
        // set before any await: a second tap during the meta read must not start a second hour
        patchState(store, { hour: { startedAt, endsAt: startedAt + JOURNAL_HOUR_MS }, hourMinutesLeft: Math.ceil(JOURNAL_HOUR_MS / 60_000) });
        const mine = () => store.hour()?.startedAt === startedAt;
        let endsAt = startedAt + JOURNAL_HOUR_MS;
        const left = () => Math.max(0, Math.ceil((endsAt - Date.now()) / 60_000));
        const refresh = async (ctx: JournalSyncContext): Promise<HourQueue> => {
          const queue = await store.syncService.queue(ctx);
          if (mine()) patchState(store, { hourQueue: queue, hourMinutesLeft: left() });
          return queue;
        };
        const tick = setInterval(() => {
          if (mine()) patchState(store, { hourMinutesLeft: left() });
        }, HOUR_TICK_MS);
        try {
          // inside the try: a failed meta read must not leave `hour` set (it would block syncNow until a restart)
          endsAt = hourEndsAt(startedAt, await store.db.getMeta(META_HOUR_MINUTES).catch(() => undefined));
          if (mine()) patchState(store, { hour: { startedAt, endsAt }, hourMinutesLeft: left() });
          let before = await refresh(first);
          let stalled = 0;
          while (mine() && Date.now() < endsAt) {
            // re-derived per round: a sign-out or person switch ends the hour
            const ctx = syncContext('uploadOnly');
            if (!ctx || ctx.personKey !== first.personKey || ctx.tenantId !== first.tenantId) break;
            if (!(await Network.getStatus()).connected) {
              await new Promise((resolve) => setTimeout(resolve, HOUR_RETRY_MS));
              continue;
            }
            await store.syncService.sync(ctx, { download: false });
            if (!mine()) break;
            const queue = await refresh(ctx);
            const idle = store.syncService.status().state === 'idle';
            if (idle && queue.records + queue.small.count + queue.large.count + queue.videos.count === 0) break;
            stalled = hourProgress(before, queue) ? 0 : stalled + 1;
            before = queue;
            if (stalled >= HOUR_MAX_STALLED) break; // nothing gets through: do not keep the device busy
            if (!idle || stalled > 0) await new Promise((resolve) => setTimeout(resolve, HOUR_RETRY_MS));
          }
        } finally {
          clearInterval(tick);
          if (mine()) patchState(store, { hour: undefined, hourMinutesLeft: undefined });
        }
        void syncNow(); // back to normal rounds: the hour is over
        void loadHourSpeed(); // the hour measured it: the next estimate uses it
      },

      /** What the Internet hour would upload now, and the last measured speed for its estimate (shown before the start). */
      async loadHourQueue(): Promise<void> {
        const ctx = syncContext('uploadOnly');
        if (!ctx || store.hour()) return;
        const queue = await store.syncService.queue(ctx);
        if (!store.hour()) patchState(store, { hourQueue: queue });
        await loadHourSpeed();
      },

      /** Stops the Internet hour; a round in flight finishes, no further one starts. */
      endHour(): void {
        patchState(store, { hour: undefined, hourMinutesLeft: undefined });
      },

      async setPhotoMode(mode: JournalPhotoMode): Promise<void> {
        await store.db.setMeta(META_PHOTO_MODE, mode);
        patchState(store, { photoMode: mode });
        if (mode !== 'paused') void syncNow();
      },

      /** The journal's co-authors as recorded on the journal (empty until someone was added). */
      authors(journalKey: string): AvatarInfo[] {
        const view = viewOf(store.journalState()[entityStateKey('journal', journalKey)]);
        return Array.isArray(view?.['authors']) ? (view['authors'] as AvatarInfo[]) : [];
      },

      /** The printed author names of the book (ruling R13), one source for the preview and the export request. */
      bookAuthorNames,

      /**
       * Adds a co-author (plan 4): a journal record with the full author list. The function derives the
       * journal's authorKeys from it; the creator always stays an author.
       */
      async addCoAuthor(journalKey: string, person: AvatarInfo): Promise<void> {
        const me = store.author();
        if (!me) throw new JournalWriteRefused('noAuthor');
        const entity = store.journalState()[entityStateKey('journal', journalKey)];
        const view = viewOf(entity);
        const current = Array.isArray(view?.['authors']) ? (view['authors'] as AvatarInfo[]) : [];
        const self: AvatarInfo = { key: me.personKey, name1: me.name, name2: '', modelType: 'person', type: '', subType: '', label: me.name };
        const byKey = new Map<string, AvatarInfo>([[self.key, self], ...current.map((a) => [a.key, a] as [string, AvatarInfo]), [person.key, person]]);
        const authors = [...byKey.values()];
        const authorKeys = [...new Set([...(entity?.ownerKey ? [entity.ownerKey] : []), ...authors.map((a) => a.key)])];
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'set', fields: { authors, authorKeys } }]);
        void syncNow();
      },

      footprints(journalKey: string): FootprintView[] {
        return footprintsOf(store.journalState(), journalKey);
      },

      footprint,

      images(journalKey: string): Map<string, ImageView> {
        return imagesOf(store.journalState(), journalKey);
      },

      /** `key`: the caller may choose it, so a slow browser write (records kept) still knows the new journal. */
      async createJournal(title: string, key: string = crypto.randomUUID()): Promise<string> {
        await write([{ journalKey: key, entity: 'journal', entityKey: key, op: 'create', fields: { title, subTitle: '', startDate: '', endDate: '' } }]);
        return key;
      },

      /** `key`: as in createJournal. A new footprint starts with a hero and an empty article (spec 1.154 §3), in the same write. */
      async addFootprint(journalKey: string, title: string, key: string = crypto.randomUUID()): Promise<string> {
        const drafts: ChangeDraft[] = [{
          journalKey, entity: 'footprint', entityKey: key, op: 'create',
          fields: { journalKey, title, placeName: '', date: '', time: '', publishState: 'draft' },
        }];
        let order: string | undefined;
        for (const { fields } of newFootprintSections('')) {
          order = orderBetween(order, undefined);
          drafts.push({ journalKey, entity: 'section', entityKey: crypto.randomUUID(), op: 'create', fields: { ...fields, footprintKey: key, order } });
        }
        await write(drafts);
        return key;
      },

      async setFootprint(footprintKey: string, fields: FootprintFields): Promise<void> {
        const fp = footprint(footprintKey);
        if (!fp) throw new Error(`unknown footprint ${footprintKey}`);
        await write([{ journalKey: fp.journalKey, entity: 'footprint', entityKey: footprintKey, op: 'set', fields: { ...fields }, bases: basesOf(fp.hlcs, fields, CONFLICT_FIELDS['footprint'] ?? []) }]);
      },

      /**
       * Saves the footprint modal's form model (title, place, date, time, publish state). `opened` is the
       * footprint as the modal showed it: only fields the user changed against it are written, based on its
       * hlcs — an edit delivered while the modal was open is neither overwritten unseen nor counted as seen.
       * Without it (a footprint just created) the current state is the baseline.
       */
      async saveFootprintForm(footprintKey: string, model: FootprintFormModel, opened?: FootprintView): Promise<void> {
        const current = footprint(footprintKey);
        if (!current) throw new Error(`unknown footprint ${footprintKey}`);
        const fp = opened ?? current;
        const fields: FootprintFields = {};
        if (model.title !== fp.title) fields.title = model.title;
        if (model.placeName !== fp.placeName) fields.placeName = model.placeName;
        if (model.date !== fp.date) fields.date = model.date;
        if (model.time !== fp.time) fields.time = model.time;
        if (model.transport !== (fp.transport ?? '')) fields.transport = model.transport;
        if (model.plannedStopKey !== fp.plannedStopKey) fields.plannedStopKey = model.plannedStopKey;
        const publishState = model.published ? 'published' : 'draft';
        if (publishState !== fp.publishState) fields.publishState = publishState;
        if (Object.keys(fields).length === 0) return;
        await write([{ journalKey: current.journalKey, entity: 'footprint', entityKey: footprintKey, op: 'set', fields: { ...fields }, bases: basesOf(fp.hlcs, fields, CONFLICT_FIELDS['footprint'] ?? []) }]);
      },

      /**
       * Puts the sections of a footprint into the order of `keys`; only the sections that must move get a new key. A hero
       * is never moved: it is always shown first (spec 1.154 §3), so its key in `keys` is ignored.
       */
      async reorderSections(footprintKey: string, keys: string[]): Promise<void> {
        const fp = footprint(footprintKey);
        if (!fp) throw new Error(`unknown footprint ${footprintKey}`);
        const changed = reorderedOrders(fp.sections.filter((s) => s.type !== 'hero'), keys);
        const drafts: ChangeDraft[] = Object.entries(changed).map(([key, order]) => ({
          journalKey: fp.journalKey, entity: 'section', entityKey: key, op: 'set', fields: { order },
        }));
        if (drafts.length > 0) await write(drafts);
      },

      /** Dismisses the reminder about a lost footprint value (identified by the hlc of the lost record). */
      async dismissFootprintConflict(footprintKey: string, hlc: string): Promise<void> {
        const fp = footprint(footprintKey);
        if (!fp) throw new Error(`unknown footprint ${footprintKey}`);
        await write([{
          journalKey: fp.journalKey, entity: 'footprint', entityKey: footprintKey, op: 'set',
          fields: { [dismissedField(hlc)]: true },
        }]);
      },

      /**
       * A new section at the end of the footprint (spec 1.154 §2): one `section` record with `type`, `title`, `htmlContent`
       * and the `p_<key>` properties that differ from the type's defaults. Returns the section key.
       */
      async addSection(footprintKey: string, type: JournalSectionType, model: SectionModel): Promise<string> {
        const fp = footprint(footprintKey);
        if (!fp) throw new Error(`unknown footprint ${footprintKey}`);
        const key = crypto.randomUUID();
        const empty: SectionView = { key, type, title: '', htmlContent: '', properties: {}, order: '', authorKey: '', hlcs: {}, conflict: false };
        const fields = stripUndefined({
          title: '', htmlContent: '', ...changedSectionFields(empty, model), type, footprintKey, order: orderBetween(lastSectionOrder(fp), undefined),
        });
        await write([{ journalKey: fp.journalKey, entity: 'section', entityKey: key, op: 'create', fields }]);
        return key;
      },

      /**
       * Saves an edited section: only the record fields the edit changed, against the section as the editor showed it
       * (`opened`, captured when the editor OPENED — a value delivered meanwhile was never seen and must stay a
       * conflict). The content keys carry their `bases`, so a concurrent edit of the same key becomes a conflict copy;
       * settings keys are last-writer-wins. Without `opened` the current section is the baseline.
       */
      async updateSection(sectionKey: string, model: SectionModel, opened?: SectionView): Promise<void> {
        const { journalKey, section } = sectionOf(sectionKey);
        const base = opened ?? section;
        const fields: Record<string, unknown> = stripUndefined(changedSectionFields(base, model));
        delete fields['type']; // a section never changes its type
        if (Object.keys(fields).length === 0) return;
        await write([{ journalKey, entity: 'section', entityKey: sectionKey, op: 'set', fields, bases: basesOf(base.hlcs, fields, CONFLICT_FIELDS['section'] ?? []) }]);
      },

      /**
       * Imports new photos (`image`) or clips (`video`) into the journal for the section editor's picker: one image record
       * per photo or clip, and the footprint's date and position from them when it has none — all in one transaction.
       * Returns the new image keys; the section that uses them is written when the editor is saved. A slow browser
       * write keeps its records (they will land), so it still returns the keys, with `slow` set.
       * `files`: the browser's pick, opened inside the user's tap; native leaves it undefined.
       */
      async importImages(footprintKey: string, kind: 'image' | 'video', files?: File[] | Promise<File[]>): Promise<{ imageKeys: string[]; skipped: (SkippedPhoto | VideoSkip)[]; slow: boolean }> {
        const fp = footprint(footprintKey);
        if (!fp) throw new Error(`unknown footprint ${footprintKey}`);
        const journalKey = fp.journalKey;
        const picked = kind === 'video'
          ? await pickVideoImages(journalKey, MAX_VIDEOS_PER_BLOCK, files).then((r) => ({ ...r, photos: r.videos }))
          : await pickImages(journalKey, files);
        if (picked.photos.length === 0) return { imageKeys: [], skipped: picked.skipped, slow: false };
        const fillDraft = footprintFillDraft(journalKey, fp, picked.photos);
        if (fillDraft) picked.drafts.push(fillDraft);
        const coverDraft = kind === 'image' ? heroCoverDraft(journalKey, fp, picked.imageKeys[0]) : undefined;
        if (coverDraft) picked.drafts.push(coverDraft);
        let slow = false;
        try {
          await writePhotos(journalKey, picked.drafts, picked.photos);
        } catch (error) {
          if (!(error instanceof JournalWriteSlow)) throw error;
          slow = true;
        }
        void refreshPresentFiles();
        return { imageKeys: picked.imageKeys, skipped: picked.skipped, slow };
      },

      /** Deletes (archives) a footprint; footprints are shared, so either author may. */
      async archiveFootprint(footprintKey: string): Promise<void> {
        const fp = footprint(footprintKey);
        if (!fp) throw new Error(`unknown footprint ${footprintKey}`);
        const me = store.author()?.personKey;
        if (!me) throw new JournalWriteRefused('noAuthor');
        if (hasOthersSections([fp], me)) throw new JournalWriteRefused('othersContent');
        await write([{ journalKey: fp.journalKey, entity: 'footprint', entityKey: footprintKey, op: 'archive', fields: {} }]);
      },

      /** «Reisetagebuch ändern» (spec 1.154): one `journal` record with the changed fields; nothing is written for an empty patch. */
      async updateJournal(journalKey: string, patch: Partial<JournalFormModel>): Promise<void> {
        if (Object.keys(patch).length === 0) return;
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'set', fields: { ...patch } }]);
        void syncNow();
      },

      /** The trip plan of a journal in travel order (1.234); [] without one. */
      plan(journalKey: string): PlannedStop[] {
        return store.journals().find((j) => j.key === journalKey)?.plan ?? [];
      },

      /**
       * «Reiseplan bearbeiten» (1.234): the whole plan as one field of one `journal` record — last writer wins, like the
       * other journal fields. Nothing is written when the plan did not change.
       */
      async savePlan(journalKey: string, plan: PlannedStop[]): Promise<void> {
        const current = store.journals().find((j) => j.key === journalKey)?.plan ?? [];
        if (JSON.stringify(current) === JSON.stringify(plan)) return;
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'set', fields: { plan } }]);
        void syncNow();
      },

      /** The authors the caller may remove: everybody but the creator and the caller (pure rule: removableAuthorKeys). */
      removableAuthorKeys(journalKey: string): string[] {
        const entity = store.journalState()[entityStateKey('journal', journalKey)];
        const view = viewOf(entity);
        const authors = Array.isArray(view?.['authors']) ? (view['authors'] as AvatarInfo[]) : [];
        return removableAuthorKeys(authors, entity?.ownerKey ?? '', store.author()?.personKey ?? '');
      },

      /**
       * Removes a co-author (spec 1.154 §9): one journal record with `authors` and `authorKeys` without them (pure rule:
       * authorsWithout — never the creator, never yourself). Their sections stay. The function renews the peer secret
       * once the shortened `authorKeys` is materialised (ruling R11), so nothing is rotated here.
       */
      async removeAuthor(journalKey: string, personKey: string): Promise<void> {
        const me = store.author();
        if (!me) throw new JournalWriteRefused('noAuthor');
        const entity = store.journalState()[entityStateKey('journal', journalKey)];
        const view = viewOf(entity);
        const authors = Array.isArray(view?.['authors']) ? (view['authors'] as AvatarInfo[]) : [];
        const authorKeys = Array.isArray(view?.['authorKeys']) ? (view['authorKeys'] as unknown[]).filter((k): k is string => typeof k === 'string') : [];
        const next = authorsWithout(authors, authorKeys, entity?.ownerKey ?? '', personKey, me.personKey);
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'set', fields: { authors: next.authors, authorKeys: next.authorKeys } }]);
        void syncNow();
      },

      /** The photos the author may pick as the cover, in book order (a video poster is no cover), each with a displayable thumbnail URL. */
      coverChoices,
      usedImageKeys,

      /** The list thumbnail: the chosen cover's, else the first photo's `path400` as a displayable URL; '' for the placeholder. */
      coverUrl(journalKey: string): string {
        const choices = coverChoices(journalKey);
        const chosen = journalsOf(store.journalState()).find((j) => j.key === journalKey)?.coverImageKey ?? '';
        return (choices.find((c) => c.key === chosen) ?? choices[0])?.url ?? '';
      },

      /** The list row's travel period: the journal's dates, else its first and last footprint date; '' when nothing is dated. */
      periodOf(journalKey: string): string {
        const journal = journalsOf(store.journalState()).find((j) => j.key === journalKey);
        return journal ? journalPeriod(journal, footprintsOf(store.journalState(), journalKey)) : '';
      },

      /** Deletes (archives) a whole journal; its footprints disappear with it from every list. */
      async archiveJournal(journalKey: string): Promise<void> {
        const me = store.author()?.personKey;
        if (!me) throw new JournalWriteRefused('noAuthor');
        if (hasOthersSections(footprintsOf(store.journalState(), journalKey), me)) throw new JournalWriteRefused('othersContent');
        await write([{ journalKey, entity: 'journal', entityKey: journalKey, op: 'archive', fields: {} }]);
      },

      /** The journal's tracks, newest first (the offline picker, decision 7). */
      tracks(journalKey: string): TrackView[] {
        return tracksOf(store.journalState(), journalKey);
      },

      refreshTracks,

      /** One track of the journal; undefined before it reached this device, or when the key is another journal's (R6). */
      track(journalKey: string, trackKey: string): TrackView | undefined {
        return trackOf(store.journalState(), journalKey, trackKey);
      },

      /**
       * Brings a recorded tracker trip into the journal (decisions 2, 7, 8): its visible photos become journal images
       * (those the journal has are reused, those this device cannot reach are skipped and counted), then the derived
       * copy is written as the `track` entity — images and track in one write. A track the journal already holds takes
       * over what was corrected in the trip since (its owner's only; another author's stays as it is). `sections`: the
       * trip's recorded points per section. Resolves once the track is in the state; a slow browser write keeps its records (they will land) and
       * resolves with `slow` set.
       */
      async attachTrack(journalKey: string, trip: TripModel, sections: TrackCopyInput[]): Promise<{ trackKey: string; skipped: number; slow: boolean }> {
        if (!store.author()) throw new JournalWriteRefused('noAuthor');
        const trackKey = trackKeyOf(journalKey, trip.okey);
        if (!trackKey) throw new Error(`journal: trip ${trip.okey} gives no valid track key`);
        const held = trackOf(store.journalState(), journalKey, trackKey);
        if (held && held.authorKey !== store.author()?.personKey) return { trackKey, skipped: 0, slow: false };
        const plan = trackPhotoPlan(trip, imagesOf(store.journalState(), journalKey).values());
        const imported = await importTrackPhotos(journalKey, plan.toImport);
        const images = [...imagesOf(store.journalState(), journalKey).values()];
        const fields = held
          ? trackCorrection(held, trip, sections, images, imported.keys)
          : trackRecordFields(journalKey, trackCopyOf(trip, sections, { ...plan.keys, ...imported.keys }));
        if (!fields) return { trackKey, skipped: imported.skipped, slow: false };
        let slow = false;
        try {
          await write([
            ...imported.drafts,
            { journalKey, entity: 'track', entityKey: trackKey, op: held ? 'set' : 'create', fields },
          ]);
        } catch (error) {
          if (!(error instanceof JournalWriteSlow)) throw error;
          slow = true;
        }
        return { trackKey, skipped: imported.skipped, slow };
      },

      /** Archives the section only: a track section's `track` entity stays (never archived — the trip stays attachable). */
      async archiveSection(sectionKey: string): Promise<void> {
        const { journalKey } = sectionOf(sectionKey);
        await write([{ journalKey, entity: 'section', entityKey: sectionKey, op: 'archive', fields: {} }]);
      },
    };
  }),
  withHooks((store) => ({
    onInit(): void {
      // Base-layer choice and online state for every platform (phase 4 design §2); nothing here waits for the network.
      patchState(store, { baseLayerId: readStoredBaseLayer() });
      // «Eisberge» (spec 2.122): the stored switch and snapshot at once, the current positions only when the layer is on
      patchState(store, { icebergsOn: store.icebergService.isOn(), icebergs: store.icebergService.stored() });
      if (store.icebergsOn()) void store.loadIcebergs();
      store.startNetworkWatch();
      // «Gesichert» (spec 1.232 §5.1): reload its SQLite inputs after a write or stored records (changes), a sync round
      // (status), a P2P receipt (lastExchange) or received records
      effect(() => {
        if (!store.native() || !store.ready()) return;
        void [store.changes(), store.syncStatus(), store.peerService.lastExchange(), store.peerStatus()?.received]; // the triggers
        untracked(() => store.scheduleSafety());
      });
      // Corrections of recorded trips: once the open journal's tracks are there and the device is online (openJournal may
      // run before either; refreshTracks itself limits how often it asks)
      effect(() => {
        const journalKey = store.activeJournalKey();
        if (!journalKey || !store.online() || !store.canWrite()) return;
        store.changes(); // the trigger: the journal's records arrive after it was opened
        untracked(() => void store.refreshTracks(journalKey));
      });
      // Bind the author whenever a signed-in user with a person is known (online). Offline the binding
      // stored in SQLite is used — AppStore has no user after an offline cold start on iOS.
      effect(() => {
        const user = store.appStore.currentUser();
        const person = store.appStore.currentPerson();
        if (!user?.personKey) {
          untracked(() => store.stopWeb());
          return;
        }
        if (!store.native()) {
          untracked(() => store.loadWeb(user.personKey));
          return;
        }
        const name = person ? `${person.firstName} ${person.lastName}`.trim() : '';
        untracked(() => void store.identity.bindAuthor({ personKey: user.personKey, name }).catch(() => undefined));
      });
    },
  })),
);
