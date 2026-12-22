import { Injectable, inject, signal } from '@angular/core';
import {
  collection, doc, DocumentSnapshot, getDocFromServer, getDocsFromServer, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc, startAfter,
  Timestamp, Unsubscribe, where, writeBatch,
} from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { FIRESTORE, ensureAppCheckToken, activeFirebaseApp } from '@okr/shared-config';
import { DiaryWeather, JournalChange, JournalChangeCollection, JournalCollection } from '@okr/shared-models';
import {
  acceptRecord, advanceCursor, remoteChangeOf, withCheckedBases, classifyUploadError, DOWNLOAD_PAGE, downloadStart, foldSpeed, HourQueue, hourOrder, hourQueue, JournalPhotoMode, isAuthoredJournal, nextPending, pagesOf, pendingVideoStats, shouldRefreshPeerSecret, uploadOrder, UPLOAD_PAGE,
} from '@okr/travel-journal-util';

import { JournalDb, RemoteChange } from './journal-db';
import { JournalIdentityService } from './journal-identity.service';
import { JournalPhotos } from './journal-photos.plugin';

/**
 * Firebase sync of the travel journal (spec 1.113 §5.3, plan 4). One round: upload this device's
 * pending records → download records newer than the per-journal cursor → peer secret → photo files.
 * SQLite stays the source of truth; nothing relies on the Firestore cache (memory-only on iOS), so
 * every read goes to the server and every call has a timeout: offline, a write would otherwise wait
 * for the network forever.
 */
export interface JournalSyncContext {
  tenantId: string;
  personKey: string;
  photoMode: JournalPhotoMode;
  /** Photo files of a journal from the merged state: published ones go up, all of them are wanted locally. */
  photoFiles: (journalKey: string) => { published: string[]; all: string[] };
  /** Called after records were downloaded, before the photo phase — the store reloads its state. */
  onRecordsStored: () => Promise<void>;
  /** Called after photo files were downloaded — the pages reload their images. */
  onPhotosStored?: () => void;
}

export type JournalSyncState = 'idle' | 'syncing' | 'offline' | 'error';

export interface JournalSyncStatus {
  state: JournalSyncState;
  pendingRecords: number;
  pendingPhotos: number;
  /** Clips (-video.mp4) waiting for upload and their known total size; 0 when sizes could not be read. */
  pendingVideos: number;
  pendingVideoBytes: number;
  lastSyncAt?: number;
  error: string;
  /** Records refused by the server in the last round (skipped, still pending). */
  skippedRecords: number;
}

const CALL_TIMEOUT_MS = 30_000;
/** A new journal is accepted once applyJournalChange has written it — about a second after its first record. */
const NEW_JOURNAL_RETRY_MS = 4_000;
const PHOTO_CHUNK = 50;
const META_CURSOR = 'cursor:';
const META_PEER = 'peerSecret:';
const META_UPLOAD_SPEED = 'uploadBytesPerSecond';

class SyncTimeout extends Error {
  public readonly code = 'deadline-exceeded';
}

function withTimeout<T>(promise: Promise<T>, ms = CALL_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SyncTimeout('timeout')), ms);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code.replace(/^(firestore|functions)\//, '') : undefined;
}

const isOffline = (error: unknown): boolean => ['unavailable', 'deadline-exceeded'].includes(errorCode(error) ?? '');

@Injectable({ providedIn: 'root' })
export class JournalSyncService {
  private readonly db = inject(JournalDb);
  /** when this device last fetched each journal's peer secret (memory only: a restart fetches again) */
  private readonly peerSecretFetchedAt = new Map<string, number>();
  private readonly identity = inject(JournalIdentityService);
  private readonly firestore = inject(FIRESTORE);
  private readonly statusSignal = signal<JournalSyncStatus>({ state: 'idle', pendingRecords: 0, pendingPhotos: 0, pendingVideos: 0, pendingVideoBytes: 0, error: '', skippedRecords: 0 });
  private running?: Promise<void>;

  public readonly status = this.statusSignal.asReadonly();

  /**
   * One round at a time: a second call while a round runs joins it (a timer round and an hour round never overlap).
   * `download: false` (the Internet hour) skips the photo download; records are still downloaded.
   */
  public sync(ctx: JournalSyncContext, opts?: { download?: boolean }): Promise<void> {
    this.running ??= this.round(ctx, opts?.download !== false).finally(() => (this.running = undefined));
    return this.running;
  }

  /** What is waiting for upload now: records and the published photo files this device holds, by kind. Never throws. */
  public async queue(ctx: JournalSyncContext): Promise<HourQueue> {
    let records = 0;
    try {
      records = await this.db.countPendingUploads();
    } catch {
      // status only
    }
    const files: { file: string; bytes?: number }[] = [];
    try {
      const journalKeys = await this.journalKeys(ctx).then((k) => k.all).catch(async () => [...new Set((await this.db.listChanges()).filter((c) => c.entity === 'journal').map((c) => c.journalKey))]);
      for (const journalKey of journalKeys) {
        const published = new Set(ctx.photoFiles(journalKey).published);
        const names = (await this.db.photoFiles(journalKey)).filter((r) => published.has(r.file) && r.present && !r.uploaded).map((r) => r.file);
        if (names.length === 0) continue;
        const sizes = await this.sizesOf(journalKey, names);
        for (const file of names) files.push({ file, bytes: sizes[file] });
      }
    } catch {
      // status only
    }
    return hourQueue(records, files);
  }

  /** Native file sizes; {} with an older plugin or on failure (sizes then count as assumed). */
  private async sizesOf(journalKey: string, files: string[]): Promise<Record<string, number>> {
    const sizes: Record<string, number> = {};
    for (const chunk of pagesOf(files, PHOTO_CHUNK)) {
      try {
        Object.assign(sizes, (await JournalPhotos.fileSizes({ journalKey, files: chunk })).sizes);
      } catch {
        // older plugin: sizes unknown
      }
    }
    return sizes;
  }

  private patch(p: Partial<JournalSyncStatus>): void {
    this.statusSignal.update((s) => ({ ...s, ...p }));
  }

  private async round(ctx: JournalSyncContext, download: boolean): Promise<void> {
    this.patch({ state: 'syncing', error: '', skippedRecords: 0 });
    try {
      await ensureAppCheckToken();
      await this.uploadRecords(ctx);
      const { all, authored } = await this.journalKeys(ctx);
      let stored = 0;
      for (const journalKey of all) stored += await this.downloadRecords(journalKey);
      if (stored > 0) await ctx.onRecordsStored();
      // the callables serve authors in this tenant only: a key only this device knows waits until the server lists it
      for (const journalKey of authored) await this.ensurePeerSecret(journalKey);
      const pendingPhotos = await this.photoPhase(ctx, authored, download);
      this.patch({ state: 'idle', lastSyncAt: Date.now(), pendingRecords: await this.db.countPendingUploads(), pendingPhotos, ...await this.pendingVideos(ctx, authored) });
    } catch (error) {
      this.patch({
        state: isOffline(error) ? 'offline' : 'error',
        error: isOffline(error) ? '' : String((error as Error)?.message ?? error),
        pendingRecords: await this.db.countPendingUploads().catch(() => this.statusSignal().pendingRecords),
      });
    }
  }

  // ---------------------------------------------------------------- records up --------------

  private async uploadRecords(ctx: JournalSyncContext): Promise<void> {
    const stopped = new Set<string>(); // journals not (yet) accepted this round
    const skipped = new Set<string>(); // records the server refused this round; they stay pending
    let retried = false;
    for (;;) {
      const pending = nextPending(await this.db.pendingUploads(UPLOAD_PAGE * 5), stopped, skipped);
      if (pending.length === 0) {
        // a new journal stops after its own create record: give the function a moment, then try once more
        if (stopped.size === 0 || retried) { this.patch({ skippedRecords: skipped.size }); return; }
        retried = true;
        stopped.clear();
        await new Promise((resolve) => setTimeout(resolve, NEW_JOURNAL_RETRY_MS));
        continue;
      }
      const byJournal = new Map<string, JournalChange[]>();
      for (const c of pending) byJournal.set(c.journalKey, [...(byJournal.get(c.journalKey) ?? []), c]);
      for (const [journalKey, changes] of byJournal) {
        for (const page of pagesOf(changes, UPLOAD_PAGE)) {
          if (!(await this.uploadPage(page, ctx, skipped))) { stopped.add(journalKey); break; }
        }
      }
    }
  }

  /** False when the journal does not accept records yet (stop it for this round). A refused record of an existing journal goes into `skipped`. */
  private async uploadPage(page: JournalChange[], ctx: JournalSyncContext, skipped: Set<string>): Promise<boolean> {
    const docOf = (c: JournalChange) => ({ ...c, tenants: [ctx.tenantId], uploadedAt: serverTimestamp() });
    try {
      const batch = writeBatch(this.firestore);
      for (const c of page) batch.set(doc(this.firestore, JournalChangeCollection, c.id), docOf(c));
      await withTimeout(batch.commit());
      await this.db.markUploaded(page.map((c) => c.id), Date.now());
      return true;
    } catch (error) {
      if (isOffline(error)) throw error;
      // one record already there (a lost response) or not yet allowed: decide record by record
      let journalOnServer: boolean | undefined; // read once per page, only after a refusal
      for (const c of page) {
        try {
          await withTimeout(setDoc(doc(this.firestore, JournalChangeCollection, c.id), docOf(c)));
          await this.db.markUploaded([c.id], Date.now());
        } catch (recordError) {
          if (isOffline(recordError)) throw recordError;
          const exists = await withTimeout(getDocFromServer(doc(this.firestore, JournalChangeCollection, c.id)))
            .then((snap) => snap.exists(), () => false);
          if (!exists && errorCode(recordError) === 'permission-denied') {
            journalOnServer ??= await withTimeout(getDocFromServer(doc(this.firestore, JournalCollection, c.journalKey)))
              .then((snap) => snap.exists(), (e) => { if (isOffline(e)) throw e; return false; });
          }
          const outcome = classifyUploadError(errorCode(recordError), exists, journalOnServer ?? false);
          if (outcome === 'uploaded') await this.db.markUploaded([c.id], Date.now());
          else if (outcome === 'skip') skipped.add(c.id);
          else if (outcome === 'stop') return false;
          else throw recordError;
        }
      }
      return true;
    }
  }

  // ---------------------------------------------------------------- records down ------------

  /**
   * `authored`: the journals this person writes in from this app (server, this tenant); `all`: those plus the ones on
   * this device. A device key can belong to another login (dev servers share one origin) or to a journal not on the
   * server yet: its records still sync, but the journal callables are called for `authored` only.
   */
  private async journalKeys(ctx: JournalSyncContext): Promise<{ all: string[]; authored: string[] }> {
    const snaps = await withTimeout(getDocsFromServer(query(collection(this.firestore, JournalCollection), where('authorKeys', 'array-contains', ctx.personKey))));
    const authored = snaps.docs.filter((d) => isAuthoredJournal(d.data(), ctx.personKey, ctx.tenantId)).map((d) => d.id);
    const keys = new Set(authored);
    for (const c of await this.db.listChanges()) if (c.entity === 'journal') keys.add(c.journalKey);
    return { all: [...keys], authored };
  }

  /** Pages of DOWNLOAD_PAGE, the cursor stored after each page. Returns the number of records received. */
  private async downloadRecords(journalKey: string): Promise<number> {
    let cursor = Number(await this.db.getMeta(META_CURSOR + journalKey)) || undefined;
    const from = Timestamp.fromMillis(downloadStart(cursor));
    let last: DocumentSnapshot | undefined;
    let received = 0;
    for (;;) {
      const constraints = [where('journalKey', '==', journalKey), where('uploadedAt', '>=', from), orderBy('uploadedAt'), limit(DOWNLOAD_PAGE)];
      const q = last ? query(collection(this.firestore, JournalChangeCollection), ...constraints, startAfter(last))
        : query(collection(this.firestore, JournalChangeCollection), ...constraints);
      let snaps;
      try {
        snaps = await withTimeout(getDocsFromServer(q));
      } catch (error) {
        if (errorCode(error) === 'permission-denied') return received; // not (yet) an author of this journal
        throw error;
      }
      if (snaps.empty) return received;
      const remote: RemoteChange[] = snaps.docs.map((d) => {
        const data = d.data() as JournalChange & { uploadedAt?: Timestamp };
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { uploadedAt, tenants, ...change } = data;
        // a malformed `bases` is dropped: the record then counts as legacy (latest wins)
        return { change: withCheckedBases(change) as JournalChange, uploadedAtMs: uploadedAt?.toMillis() ?? Date.now() };
      });
      // the same filter as the server (applyJournalChange): a record it ignores must not count here either
      const accepted = remote.filter((r) => acceptRecord(r.change, r.uploadedAtMs));
      await this.db.appendRemoteChanges(accepted);
      await this.identity.receiveClocks(accepted.map((r) => r.change.hlc));
      cursor = advanceCursor(cursor, remote.map((r) => r.uploadedAtMs));
      if (cursor !== undefined) await this.db.setMeta(META_CURSOR + journalKey, String(cursor));
      received += accepted.length;
      if (snaps.docs.length < DOWNLOAD_PAGE) return received;
      last = snaps.docs[snaps.docs.length - 1];
    }
  }

  // ---------------------------------------------------------------- peer secret -------------

  /**
   * Fetches the secret at most once per 10 minutes per journal, and always when none is cached: the server renews
   * it when an author is removed (spec 1.154 §9, in applyJournalChange). A cached secret is overwritten only when the server's differs.
   * With a cached secret, a failed call (offline included) keeps it and never fails the round — as before, when
   * no call was made at all. A running P2P session keeps its old secret until it restarts.
   */
  private async ensurePeerSecret(journalKey: string): Promise<void> {
    const cached = await this.db.getMeta(META_PEER + journalKey);
    if (!shouldRefreshPeerSecret(cached, this.peerSecretFetchedAt.get(journalKey), Date.now())) return;
    try {
      const { secret } = await this.call<{ secret: string }>('ensureJournalPeerSecret', { journalKey });
      if (secret && secret !== cached) await this.db.setMeta(META_PEER + journalKey, secret);
      this.peerSecretFetchedAt.set(journalKey, Date.now());
    } catch (error) {
      if (!cached && isOffline(error)) throw error;
      // failed-precondition: the journal is not materialised yet — next round; with a cached secret: keep it
    }
  }

  // ---------------------------------------------------------------- photos ------------------

  /**
   * Photos never fail the round: the records are through by now, and a refused photo call (offline aside —
   * e.g. the region's Cloud Run quota) only leaves photos waiting for the next round.
   */
  private async photoPhase(ctx: JournalSyncContext, journalKeys: string[], download: boolean): Promise<number> {
    if (ctx.photoMode === 'paused') return this.countPendingPhotos(ctx, journalKeys);
    try {
      return await this.syncPhotos(ctx, journalKeys, download && ctx.photoMode === 'all');
    } catch (error) {
      if (isOffline(error)) throw error;
      return this.countPendingPhotos(ctx, journalKeys);
    }
  }

  private async countPendingPhotos(ctx: JournalSyncContext, journalKeys: string[]): Promise<number> {
    let n = 0;
    for (const journalKey of journalKeys) {
      const published = new Set(ctx.photoFiles(journalKey).published);
      n += (await this.db.photoFiles(journalKey)).filter((f) => published.has(f.file) && f.present && !f.uploaded).length;
    }
    return n;
  }

  /** The clips still to upload and their size (native file sizes; unknown sizes count 0). Never throws. */
  private async pendingVideos(ctx: JournalSyncContext, journalKeys: string[]): Promise<{ pendingVideos: number; pendingVideoBytes: number }> {
    let pendingVideos = 0;
    let pendingVideoBytes = 0;
    try {
      for (const journalKey of journalKeys) {
        const published = new Set(ctx.photoFiles(journalKey).published);
        const rows = await this.db.photoFiles(journalKey);
        const count = pendingVideoStats(rows, published, {});
        if (count.count === 0) continue;
        const files = rows.filter((r) => published.has(r.file) && r.present && !r.uploaded && /-video\.mp4$/.test(r.file)).map((r) => r.file);
        let sizes: Record<string, number> = {};
        try {
          sizes = (await JournalPhotos.fileSizes({ journalKey, files })).sizes;
        } catch {
          // older plugin: sizes unknown
        }
        const stats = pendingVideoStats(rows, published, sizes);
        pendingVideos += stats.count;
        pendingVideoBytes += stats.bytes;
      }
    } catch {
      // status only
    }
    return { pendingVideos, pendingVideoBytes };
  }

  /**
   * Uploads published photos this device holds — small photos of all journals first, then large ones, then
   * videos (`hourOrder`) — and, with `download`, fetches the missing ones; returns what is still waiting
   * for upload. Uploaded bytes and time are folded into the measured upload speed.
   */
  private async syncPhotos(ctx: JournalSyncContext, journalKeys: string[], download: boolean): Promise<number> {
    let pending = 0;
    let downloaded = 0;
    const toUpload: { journalKey: string; file: string }[] = [];
    const rowsOf = new Map<string, { file: string; present: boolean }[]>();
    for (const journalKey of journalKeys) {
      const { published, all } = ctx.photoFiles(journalKey);
      await this.db.notePhotoFiles(journalKey, all, false);
      const notPresent = (await this.db.photoFiles(journalKey)).filter((f) => !f.present).map((f) => f.file);
      for (const chunk of pagesOf(notPresent, PHOTO_CHUNK)) {
        const { files } = await JournalPhotos.presentFiles({ journalKey, files: chunk });
        await this.db.notePhotoFiles(journalKey, files, true);
      }
      const rows = await this.db.photoFiles(journalKey);
      rowsOf.set(journalKey, rows);
      const publishedSet = new Set(published);
      for (const f of rows) if (publishedSet.has(f.file) && f.present && !f.uploaded) toUpload.push({ journalKey, file: f.file });
    }

    let uploadedBytes = 0;
    let uploadMs = 0;
    for (const { journalKey, files } of this.journalChunks(hourOrder(toUpload))) {
      const sizes = await this.sizesOf(journalKey, files);
      const { uploads } = await this.call<{ uploads: { file: string; done: boolean; url?: string; headers?: Record<string, string> }[] }>(
        'prepareJournalPhotoUploads', { journalKey, files });
      for (const upload of uploads) {
        try {
          if (!upload.done && upload.url) {
            const started = Date.now();
            await JournalPhotos.uploadFile({ journalKey, file: upload.file, url: upload.url, headers: upload.headers ?? {} });
            if (sizes[upload.file] !== undefined) {
              uploadedBytes += sizes[upload.file];
              uploadMs += Date.now() - started;
            }
          }
          await this.db.markPhotosUploaded([upload.file]);
        } catch {
          pending += 1; // stays pending, retried next round; records are unaffected
        }
      }
    }
    await this.recordSpeed(uploadedBytes, uploadMs);

    for (const journalKey of journalKeys) {
      const rows = rowsOf.get(journalKey) ?? [];
      const missing = download ? rows.filter((f) => !f.present).map((f) => f.file) : [];
      for (const chunk of pagesOf(missing, PHOTO_CHUNK)) {
        const { urls } = await this.call<{ urls: Record<string, string> }>('signJournalPhotos', { journalKey, files: chunk });
        for (const [file, url] of Object.entries(urls)) {
          try {
            await JournalPhotos.downloadFile({ journalKey, file, url });
            await this.db.notePhotoFiles(journalKey, [file], true);
            downloaded += 1;
          } catch {
            // next round
          }
        }
      }
    }
    if (downloaded > 0) ctx.onPhotosStored?.();
    return pending + await this.countPendingPhotos(ctx, journalKeys);
  }

  /** Consecutive files of one journal, at most PHOTO_CHUNK each — keeps the global order. */
  private journalChunks(ordered: { journalKey: string; file: string }[]): { journalKey: string; files: string[] }[] {
    const chunks: { journalKey: string; files: string[] }[] = [];
    for (const { journalKey, file } of ordered) {
      const last = chunks[chunks.length - 1];
      if (last && last.journalKey === journalKey && last.files.length < PHOTO_CHUNK) last.files.push(file);
      else chunks.push({ journalKey, files: [file] });
    }
    return chunks;
  }

  /** Folds this round's measured upload into meta `uploadBytesPerSecond` (short or small rounds are ignored). */
  private async recordSpeed(bytes: number, ms: number): Promise<void> {
    try {
      const previous = Number(await this.db.getMeta(META_UPLOAD_SPEED)) || undefined;
      const next = foldSpeed(previous, bytes, ms);
      if (next !== undefined && next !== previous) await this.db.setMeta(META_UPLOAD_SPEED, String(Math.round(next)));
    } catch {
      // status only
    }
  }

  /**
   * The web view for authors (plan 8): every record of the journals this person writes in, straight from
   * Firestore (authors may read `journal-changes`), filtered like on the iPad. Read-only — nothing is stored.
   */
  public async loadRemoteJournals(personKey: string): Promise<JournalChange[]> {
    const journals = await getDocsFromServer(query(collection(this.firestore, JournalCollection), where('authorKeys', 'array-contains', personKey)));
    const out: JournalChange[] = [];
    for (const journal of journals.docs.filter((d) => d.data()['isArchived'] !== true)) {
      const snaps = await getDocsFromServer(query(collection(this.firestore, JournalChangeCollection), where('journalKey', '==', journal.id)));
      for (const d of snaps.docs) {
        const change = remoteChangeOf(d.data(), (d.data()['uploadedAt'] as Timestamp | undefined)?.toMillis());
        if (change) out.push(change);
      }
    }
    return out;
  }

  /**
   * The live web view (browser): the journals this person writes in and all their change records, handed to
   * `onChanges` as one list on every change — a footprint the iPad publishes appears without a reload. One
   * listener on the journals, one per journal on its records; journals that disappear (archived, author removed)
   * drop their listener. Returns the function that stops everything.
   */
  public watchRemoteJournals(personKey: string, onChanges: (changes: JournalChange[]) => void, onError: (error: unknown) => void): () => void {
    const perJournal = new Map<string, { stop: Unsubscribe; changes: JournalChange[] }>();
    const emit = () => onChanges([...perJournal.values()].flatMap((j) => j.changes));
    const stopJournals = onSnapshot(
      query(collection(this.firestore, JournalCollection), where('authorKeys', 'array-contains', personKey)),
      (journals) => {
        const live = new Set(journals.docs.filter((d) => d.data()['isArchived'] !== true).map((d) => d.id));
        for (const [key, entry] of perJournal) {
          if (!live.has(key)) { entry.stop(); perJournal.delete(key); }
        }
        let added = false;
        for (const key of live) {
          if (perJournal.has(key)) continue;
          added = true;
          const entry = { stop: (() => undefined) as Unsubscribe, changes: [] as JournalChange[] };
          perJournal.set(key, entry);
          entry.stop = onSnapshot(
            query(collection(this.firestore, JournalChangeCollection), where('journalKey', '==', key)),
            (snaps) => {
              entry.changes = snaps.docs
                .map((d) => remoteChangeOf(d.data(), (d.data()['uploadedAt'] as Timestamp | undefined)?.toMillis()))
                .filter((c): c is JournalChange => c !== undefined);
              emit();
            },
            onError,
          );
        }
        if (!added) emit(); // a new journal emits once its records are there, not with an empty list first
      },
      onError,
    );
    return () => {
      stopJournals();
      for (const entry of perJournal.values()) entry.stop();
      perJournal.clear();
    };
  }

  /** Signed URLs (15 min) for published photo files of a journal — the web view has no local files. */
  public async signPhotos(journalKey: string, files: string[]): Promise<Record<string, string>> {
    const urls: Record<string, string> = {};
    for (const chunk of pagesOf(files, PHOTO_CHUNK)) Object.assign(urls, (await this.call<{ urls: Record<string, string> }>('signJournalPhotos', { journalKey, files: chunk })).urls);
    return urls;
  }

  /**
   * The day's weather at a footprint (spec §6.4, plan 8) through the diary's `fetchDiaryWeather` callable —
   * only a date and a coordinate leave the device. `null` = no measurement for that day.
   */
  public fetchWeather(date: string, latitude: number, longitude: number): Promise<DiaryWeather | null> {
    return this.call<DiaryWeather | null>('fetchDiaryWeather', { date, latitude, longitude });
  }

  /**
   * Book print photos: uploads the named, already exported files of Documents/journals/<journalKey>/ (≤ 50 per call).
   * Returns the files that are in the bucket afterwards (uploaded now or before); a failed upload is left out, never thrown.
   */
  public async uploadPrintFiles(journalKey: string, files: string[]): Promise<string[]> {
    const { uploads } = await this.call<{ uploads: { file: string; done: boolean; url?: string; headers?: Record<string, string> }[] }>(
      'prepareJournalPhotoUploads', { journalKey, files });
    const stored: string[] = [];
    for (const upload of uploads) {
      try {
        if (!upload.done && upload.url) await JournalPhotos.uploadFile({ journalKey, file: upload.file, url: upload.url, headers: upload.headers ?? {} });
        stored.push(upload.file);
      } catch {
        // stays out of prints; the next run exports and uploads it again
      }
    }
    return stored;
  }

  private async call<T>(name: string, payload: unknown): Promise<T> {
    const functions = getFunctions(activeFirebaseApp(), 'europe-west6');
    return (await withTimeout(httpsCallable<unknown, T>(functions, name)(payload))).data;
  }
}
