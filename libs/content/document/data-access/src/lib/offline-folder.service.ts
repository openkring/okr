import { Injectable, Signal, computed, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Auth, User } from 'firebase/auth';
import { authState } from 'rxfire/auth';
import { Observable } from 'rxjs';

import { AUTH, ENV, STORAGE } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { DocumentCollection, DocumentModel, FolderCollection, FolderModel } from '@okr/shared-models';
import { getSystemQuery, offlineAreaPath } from '@okr/shared-util-core';

import {
  OfflineDocumentEntry, OfflineDocumentModel, OfflineExtraFile, OfflineFolderEntry, OfflineFormat, OfflineIndex, OfflineQuotaVerdict,
  OfflineSubfolder, OfflineSyncPlan, OfflineTarget, checkOfflineQuota, emptyOfflineIndex, estimateOfflineSize, isOfflineFolderApp,
  offlineEntryFile, offlineEntryFiles, offlineExtraFileName, offlineTargetBytes, parseOfflineIndex, planOfflineSync, removeOfflineFolder,
  serializeOfflineIndex, unstoredDocuments,
} from '@okr/content-document-util';
import { descendantFolderKeys } from '@okr/content-folder-util';

import { OFFLINE_FILE_STORE, OfflineConnection } from './offline-file.store';

const INDEX_FILE = 'index.json';
const FILES_DIR = 'files';
/** How long a sync waits for a server answer before it works with the cache answer. */
const SERVER_ANSWER_TIMEOUT_MS = 10_000;

export interface OfflineProgress {
  done: number;
  total: number;
  waitingForWifi: boolean;
}

interface ReadAnswer<T> {
  items: T[];
  /** a complete answer of the server (not from the cache, not a failed read) */
  fromServer: boolean;
}

const SAFE_DOC_KEY = /^[A-Za-z0-9_-]+$/;
const SAFE_EXT = /^[a-z0-9]{1,10}$/;

/** Whether a target's docKey and extensions make safe file names (no path traversal). */
function isSafeTarget(target: OfflineTarget): boolean {
  return SAFE_DOC_KEY.test(target.docKey) && [target, ...(target.extra ?? [])].every(t => !t.ext || SAFE_EXT.test(t.ext));
}

export interface OfflineLostFolder {
  folderKey: string;
  name: string;
}

/** File name of a stored document within the offline area. */
function offlineFileName(target: OfflineTarget): string {
  return `${FILES_DIR}/${target.docKey}` + (target.ext ? `.${target.ext}` : '');
}

/** One file to download for a target: its storage path and its file name within the offline area. */
interface OfflineDownload {
  format: OfflineFormat;
  path: string;
  file: string;
}

/** The files of a target, main file first. */
function targetDownloads(target: OfflineTarget): OfflineDownload[] {
  return [
    { format: target.format, path: target.path, file: offlineFileName(target) },
    ...(target.extra ?? []).map(e => ({ format: e.format, path: e.path, file: offlineExtraFileName(target.docKey, e.format, e.ext) })),
  ];
}

/**
 * Keeps pinned document folders available offline on the native apps (spec 1.237): pins folders, downloads
 * their files into the per-user area `offline/<tenantId>/<uid>/` and keeps them in sync. A member's copy is
 * deleted only on a server-confirmed answer; a cache answer or a failed read only adds and updates.
 */
@Injectable({ providedIn: 'root' })
export class OfflineFolderService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly storage = inject(STORAGE);
  private readonly auth = inject(AUTH);
  private readonly fileStore = inject(OFFLINE_FILE_STORE);
  private readonly tenantId = this.env.tenantId;

  private readonly _enabled = signal(false);
  private readonly _index = signal<OfflineIndex>(emptyOfflineIndex());
  private readonly _progress = signal<OfflineProgress | undefined>(undefined);
  private readonly _lostFolders = signal<readonly OfflineLostFolder[]>([]);

  public readonly enabled: Signal<boolean> = this._enabled.asReadonly();
  public readonly index: Signal<OfflineIndex> = this._index.asReadonly();
  public readonly progress: Signal<OfflineProgress | undefined> = this._progress.asReadonly();
  /** Pinned folders that a server answer reported deleted or no longer readable; their copy is gone. */
  public readonly lostFolders: Signal<readonly OfflineLostFolder[]> = this._lostFolders.asReadonly();
  public readonly pinnedKeys: Signal<ReadonlySet<string>> = computed(() => new Set(Object.keys(this._index().folders)));

  private starting: Promise<void> | undefined;
  private uid: string | undefined;
  private area: string | undefined;
  /** bumped on every area switch; work of an older generation stops writing */
  private generation = 0;
  private areaReady: Promise<void> = Promise.resolve();
  /** folders asked for by pin() that the next sync pass adds to the index */
  private readonly pinRequests = new Set<string>();
  private running: Promise<void> | undefined;
  private rerun = false;
  private writeChain: Promise<void> = Promise.resolve();

  /*-------------------------- lifecycle --------------------------------*/
  /** Opens the gate, loads the user's index, listens to resume and network changes and syncs. */
  public start(): Promise<void> {
    this.starting ??= this.doStart();
    return this.starting;
  }

  private async doStart(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    if (!isOfflineFolderApp(true, await this.fileStore.appId())) return;
    this._enabled.set(true);

    let firstArea: () => void = () => undefined;
    const ready = new Promise<void>(resolve => (firstArea = resolve));
    (authState(this.auth as Auth) as Observable<User | null>).subscribe(user => {
      void this.switchArea(user?.uid).then(() => firstArea());
    });
    this.fileStore.onResume(() => this.syncInBackground());
    this.fileStore.onConnectionChange((c: OfflineConnection) => {
      if (c !== 'none') this.syncInBackground();
    });
    await ready;
  }

  private async switchArea(uid: string | undefined): Promise<void> {
    if (uid === this.uid) return this.areaReady;
    const gen = ++this.generation;
    this.uid = uid;
    this.area = uid ? offlineAreaPath(this.tenantId, uid) : undefined;
    this.pinRequests.clear();
    this.running = undefined;
    this.rerun = false;
    this._progress.set(undefined);
    this._index.set(emptyOfflineIndex());
    const area = this.area;
    this.areaReady = (async () => {
      if (!area) return;
      const index = parseOfflineIndex(await this.fileStore.readText(area, INDEX_FILE));
      if (gen !== this.generation) return;
      this._index.set(index);
    })();
    await this.areaReady;
    if (area && gen === this.generation) this.syncInBackground();
  }

  /*-------------------------- pin / unpin --------------------------------*/
  public async estimate(folderKey: string): Promise<{ files: number; bytes: number; skipped: number; verdict: OfflineQuotaVerdict }> {
    const [docs, folders] = await Promise.all([this.readDocuments(), this.readFolders()]);
    const scope = new Set([folderKey, ...descendantFolderKeys(folders.items, folderKey)]);
    const inScope = docs.items.filter(d => (d.folderKeys ?? []).some(k => scope.has(k)));
    // documents already stored at their current version (another pinned folder holds them) cost nothing
    const size = estimateOfflineSize(unstoredDocuments(this._index(), inScope));
    const free = await this.fileStore.freeBytes();
    // 0 = free space unknown: skip the floor, keep the confirmation above 200 MB
    const verdict = checkOfflineQuota(size.bytes, free > 0 ? free : Number.POSITIVE_INFINITY);
    return { ...size, verdict };
  }

  /** Pins a folder (with its sub-folders) and syncs. Does nothing when the quota check refuses. */
  public async pin(folderKey: string): Promise<void> {
    if (!this._enabled()) return;
    const gen = this.generation;
    await this.areaReady;
    if (!this.area || gen !== this.generation) return;
    if ((await this.estimate(folderKey)).verdict === 'refuse') return;
    // the user may have changed during the estimate: never carry a pin into another user's area
    if (gen !== this.generation) return;
    this.pinRequests.add(folderKey);
    await this.syncAll();
  }

  /** Removes the copy of a folder; files another pinned folder still lists are kept. */
  public async unpin(folderKey: string): Promise<void> {
    const area = this.area;
    if (!area) return;
    this.pinRequests.delete(folderKey);
    const { index, remove } = removeOfflineFolder(this._index(), folderKey);
    const files = remove.flatMap(k => {
      const entry = this._index().documents[k];
      return entry ? offlineEntryFiles(entry) : [];
    });
    this._index.set(index);
    await this.writeIndex();
    await this.removeUnreferenced(area, files);
  }

  public async unpinAll(): Promise<void> {
    const area = this.area;
    if (!area) return;
    this.pinRequests.clear();
    const files = Object.values(this._index().documents).flatMap(offlineEntryFiles);
    this._index.update(i => ({ ...emptyOfflineIndex(), allowMobileData: i.allowMobileData }));
    this._progress.set(undefined);
    await this.writeIndex();
    for (const file of files) await this.fileStore.remove(area, file);
  }

  public async setAllowMobileData(allow: boolean): Promise<void> {
    if (!this.area) return;
    this._index.update(i => ({ ...i, allowMobileData: allow }));
    await this.writeIndex();
    if (allow) await this.syncAll();
  }

  /** Clears {@link lostFolders} once the user was told. */
  public acknowledgeLostFolders(): void {
    this._lostFolders.set([]);
  }

  /*-------------------------- reading --------------------------------*/
  public entry(docKey: string): OfflineDocumentEntry | undefined {
    return this._index().documents[docKey];
  }

  /**
   * The device URI of a stored document: its main file, or with `format` the file in that format ('' = the original,
   * e.g. a drawing's native file next to its SVG). undefined = not stored (in that format).
   */
  public async localUri(docKey: string, format?: OfflineFormat): Promise<string | undefined> {
    const area = this.area;
    const entry = this.entry(docKey);
    if (!area || !entry) return undefined;
    const file = format === undefined ? entry.file : offlineEntryFile(entry, format);
    return file ? this.fileStore.uri(area, file) : undefined;
  }

  /*-------------------------- sync --------------------------------*/
  /**
   * Syncs every pinned folder. One sync at a time: a call during a running sync joins it and runs it once more.
   * With nothing pinned (no folder, no stored document, no pending pin) it reads nothing: most members never
   * pin a folder, and every start, resume and network change would otherwise read the tenant's documents.
   */
  public syncAll(): Promise<void> {
    if (!this._enabled() || !this.area) return Promise.resolve();
    if (this.isEmpty()) return Promise.resolve();
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    const gen = this.generation;
    const run = this.runPasses(gen).finally(() => {
      if (this.running === run) this.running = undefined;
    });
    this.running = run;
    return run;
  }

  /** A sync nobody awaits (start, resume, network change): a failure is logged, never an unhandled rejection. */
  private syncInBackground(): void {
    this.syncAll().catch(err => console.warn('OfflineFolderService: background sync failed', err));
  }

  private isEmpty(): boolean {
    const index = this._index();
    return this.pinRequests.size === 0 && !this.running
      && Object.keys(index.folders).length === 0 && Object.keys(index.documents).length === 0;
  }

  private async runPasses(gen: number): Promise<void> {
    do {
      this.rerun = false;
      await this.syncPass(gen);
    } while (this.rerun && gen === this.generation);
  }

  private async syncPass(gen: number): Promise<void> {
    const area = this.area;
    if (!area) return;
    const [docs, folders] = await Promise.all([this.readDocuments(), this.readFolders()]);
    if (gen !== this.generation) return;
    const fromServer = docs.fromServer && folders.fromServer;
    const now = new Date().toISOString();

    // plan every pinned folder against the same index, then merge (spec §6, ruling 3)
    const index = this._index();
    const requested = [...this.pinRequests];
    this.pinRequests.clear();
    const keys = [...new Set([...Object.keys(index.folders), ...requested])];
    const liveFolders = new Map(folders.items.map(f => [f.okey, f]));
    const plans: { key: string; plan: OfflineSyncPlan }[] = keys.map(key => ({
      key,
      plan: planOfflineSync({
        index,
        folderKey: key,
        folderKeys: [key, ...descendantFolderKeys(folders.items, key)],
        folderExists: liveFolders.has(key),
        documents: docs.items,
        fromServer,
        now,
      }),
    }));

    const nextFolders: Record<string, OfflineFolderEntry> = { ...index.folders };
    const nextDocuments: Record<string, OfflineDocumentEntry> = { ...index.documents };
    const models: Record<string, OfflineDocumentModel> = {};
    const downloads = new Map<string, OfflineTarget>();
    const lost: OfflineLostFolder[] = [];
    for (const { key, plan } of plans) {
      if (plan.folder) {
        const live = liveFolders.get(key);
        nextFolders[key] = {
          ...plan.folder,
          name: live?.name ?? plan.folder.name,
          parents: live?.parents ?? plan.folder.parents,
          subfolderNames: subfolderNames(plan.folder.subfolders, liveFolders, fromServer ? undefined : index.folders[key]?.subfolderNames),
        };
      } else {
        const previous = index.folders[key];
        if (previous) lost.push({ folderKey: key, name: previous.name });
        delete nextFolders[key];
      }
      Object.assign(models, plan.documents);
      plan.download.filter(isSafeTarget).forEach(t => downloads.set(t.docKey, t));
    }
    for (const [docKey, model] of Object.entries(models)) {
      const entry = nextDocuments[docKey];
      if (entry) nextDocuments[docKey] = { ...entry, model };
    }

    // Deletes, recomputed against the merged index (not the plans' own remove lists): a document moved
    // to another pinned folder stays. This covers every plan's remove list and also entries no folder
    // lists any more (e.g. stored while their folder was unpinned). Only on a server answer.
    const removedFiles: string[] = [];
    if (fromServer) {
      const referenced = new Set(Object.values(nextFolders).flatMap(f => f.documents));
      for (const docKey of Object.keys(nextDocuments)) {
        if (referenced.has(docKey)) continue;
        removedFiles.push(...offlineEntryFiles(nextDocuments[docKey]));
        delete nextDocuments[docKey];
      }
      for (const docKey of [...downloads.keys()]) if (!referenced.has(docKey)) downloads.delete(docKey);
    }

    this._index.set({ ...index, folders: nextFolders, documents: nextDocuments });
    if (lost.length) {
      this._lostFolders.update(l => [...l, ...lost.filter(f => !l.some(x => x.folderKey === f.folderKey))]);
    }
    await this.writeIndex();
    for (const file of removedFiles) {
      if (gen !== this.generation) return;
      if (!this.referencedFiles().has(file)) await this.fileStore.remove(area, file);
    }
    if (fromServer && gen === this.generation) await this.sweepStrayFiles(area);

    await this.download([...downloads.values()].sort((a, b) => offlineTargetBytes(a) - offlineTargetBytes(b)), models, area, gen);
  }

  /** Deletes files no index entry references, e.g. `*.part` left by a crash. Only after a server-answered sync. */
  private async sweepStrayFiles(area: string): Promise<void> {
    const used = new Set(Object.values(this._index().documents).flatMap(offlineEntryFiles));
    for (const name of await this.fileStore.list(area, FILES_DIR)) {
      const file = `${FILES_DIR}/${name}`;
      if (!used.has(file)) await this.fileStore.remove(area, file);
    }
  }

  private async download(
    queue: OfflineTarget[],
    models: Record<string, OfflineDocumentModel>,
    area: string,
    gen: number,
  ): Promise<void> {
    const total = queue.length;
    if (!total) {
      this._progress.set(undefined);
      return;
    }
    let done = 0;
    for (const target of queue) {
      if (gen !== this.generation) return;
      const connection = await this.fileStore.connection();
      if (gen !== this.generation) return;
      if (connection === 'none') {
        this._progress.set({ done, total, waitingForWifi: false });
        return;
      }
      if (connection !== 'wifi' && !this._index().allowMobileData) {
        this._progress.set({ done, total, waitingForWifi: true });
        return;
      }
      this._progress.set({ done, total, waitingForWifi: false });
      // the folder may have been unpinned while the queue ran
      if (!this.isListed(target.docKey)) {
        done++;
        continue;
      }
      const files = targetDownloads(target);
      const file = files[0].file;
      const previous = this._index().documents[target.docKey];
      const model = models[target.docKey];
      try {
        // every file of the document, main file first; one failure leaves the whole document unstored
        let bytes = 0;
        const stored: string[] = [];
        let stale = false;
        for (const f of files) {
          const url = await this.downloadUrl(f.path);
          bytes += await this.fileStore.download(url, area, f.file);
          stored.push(f.file);
          // The user changed (logout wipe, uid switch) or the folder was unpinned («Entfernen», «Alle
          // entfernen») while the file was loading: do not store it (spec §8).
          if (gen !== this.generation || !this.isListed(target.docKey)) {
            stale = true;
            break;
          }
        }
        if (gen !== this.generation) {
          for (const f of stored) await this.discardStale(area, f, previous);
          return;
        }
        if (stale) {
          // keep a file only while an index entry still points at it; the next server sync cleans that up
          await this.removeUnreferenced(area, stored);
          done++;
          continue;
        }
        const extraFiles: OfflineExtraFile[] = files.slice(1).map(f => ({ format: f.format, file: f.file, path: f.path }));
        const entry: OfflineDocumentEntry = {
          model, storedFormat: target.format, file, path: files[0].path, bytes, hash: target.hash, storedAt: new Date().toISOString(),
          ...(extraFiles.length ? { extraFiles } : {}),
        };
        this._index.update(i => ({ ...i, documents: { ...i.documents, [target.docKey]: entry } }));
        await this.writeIndex();
        if (previous) await this.removeUnreferenced(area, offlineEntryFiles(previous));
      } catch (err) {
        console.warn(`OfflineFolderService: document ${target.docKey} not stored`, err);
        // Not stored, left pending until the next sync trigger. The previous copy stays: download()
        // removes the old final file only once the .part is complete, so it is normally intact and its
        // differing hash makes the next sync retry. Only a failed rename after that delete loses it.
        if (gen !== this.generation) return;
        if (previous && previous.file === file && !(await this.fileExists(area, file))) {
          if (gen !== this.generation) return;
          this._index.update(i => {
            const documents = { ...i.documents };
            delete documents[target.docKey];
            return { ...i, documents };
          });
          await this.writeIndex();
        }
      }
      done++;
    }
    if (gen === this.generation) this._progress.set(undefined);
  }

  /** Every file an entry of the current index stores. */
  private referencedFiles(): Set<string> {
    return new Set(Object.values(this._index().documents).flatMap(offlineEntryFiles));
  }

  /** Deletes those of `files` that no entry of the current index stores (two entries may share a file). */
  private async removeUnreferenced(area: string, files: string[]): Promise<void> {
    const referenced = this.referencedFiles();
    for (const file of files) if (!referenced.has(file)) await this.fileStore.remove(area, file);
  }

  /** Whether a pinned folder of the current index lists the document. */
  private isListed(docKey: string): boolean {
    return Object.values(this._index().folders).some(f => f.documents.includes(docKey));
  }

  /**
   * Deletes a file that finished loading after its user's area was left. It is kept only when it replaces
   * a copy the area's index still lists, i.e. the area still exists (a uid switch without logout); after
   * a logout the file must not stay on the device, also when the wipe has not reached the index yet.
   */
  private async discardStale(area: string, file: string, previous: OfflineDocumentEntry | undefined): Promise<void> {
    // after a logout (no user now) the area is being wiped: never keep, even while its index is still there
    const keep = this.uid !== undefined && !!previous && offlineEntryFiles(previous).includes(file)
      && (await this.fileStore.readText(area, INDEX_FILE)) !== undefined;
    if (!keep) await this.fileStore.remove(area, file);
  }

  /** Always the Storage URL of the target path: `doc.url` is editor-written and may point at any host. */
  private async downloadUrl(path: string): Promise<string> {
    const { getDownloadURL, ref } = await import('firebase/storage');
    return getDownloadURL(ref(await this.storage(), path));
  }

  private async fileExists(area: string, file: string): Promise<boolean> {
    const name = file.slice(FILES_DIR.length + 1);
    return (await this.fileStore.list(area, FILES_DIR)).includes(name);
  }

  /** Writes the current index of the current area; writes are queued so they land in order. */
  private writeIndex(): Promise<void> {
    const area = this.area;
    const gen = this.generation;
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        if (!area || gen !== this.generation) return;
        await this.fileStore.writeText(area, INDEX_FILE, serializeOfflineIndex(this._index()));
      });
    return this.writeChain;
  }

  /*-------------------------- Firestore reads --------------------------------*/
  private readDocuments(): Promise<ReadAnswer<DocumentModel>> {
    return this.readAnswer(this.firestoreService.searchDataWithMeta<DocumentModel>(
      DocumentCollection, getSystemQuery(this.tenantId), 'dateOfDocLastUpdate', 'asc'));
  }

  private readFolders(): Promise<ReadAnswer<FolderModel>> {
    return this.readAnswer(this.firestoreService.searchDataWithMeta<FolderModel>(
      FolderCollection, getSystemQuery(this.tenantId), 'name', 'asc'));
  }

  /**
   * The first server emission, or after 10 s (or when the stream ends) the latest emission as a cache
   * answer. A failed read is never a server answer.
   */
  private readAnswer<T>(source: Observable<{ items: T[]; fromCache: boolean; failed: boolean }>): Promise<ReadAnswer<T>> {
    return new Promise(resolve => {
      let latest: { items: T[]; fromCache: boolean; failed: boolean } | undefined;
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        subscription?.unsubscribe();
        resolve({ items: latest?.items ?? [], fromServer: !!latest && !latest.fromCache && !latest.failed });
      };
      const timer = setTimeout(finish, SERVER_ANSWER_TIMEOUT_MS);
      let subscription: { unsubscribe(): void } | undefined;
      const sub = source.subscribe({
        next: r => {
          latest = r;
          if (!r.fromCache || r.failed) finish();
        },
        error: () => finish(),
        complete: () => finish(),
      });
      if (settled) sub.unsubscribe();
      else subscription = sub;
    });
  }
}

/**
 * Name and direct parent of each sub-folder. On an answer from the cache (`previous` given) the earlier names
 * stay: an incomplete read must not take sub-folders off the offline list, as it never deletes documents either.
 */
function subfolderNames(
  keys: string[],
  live: Map<string, FolderModel>,
  previous: Record<string, OfflineSubfolder> | undefined,
): Record<string, OfflineSubfolder> {
  const result: Record<string, OfflineSubfolder> = { ...previous };
  for (const key of keys) {
    const folder = live.get(key);
    const parent = folder?.parents?.[0];
    if (folder && parent) result[key] = { name: folder.name, parent };
  }
  return result;
}
