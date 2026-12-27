import { Injectable, Signal, inject, signal } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Auth, User } from 'firebase/auth';
import { authState } from 'rxfire/auth';
import { Observable } from 'rxjs';

import { AUTH, ENV, setOfflineImages } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import {
  MenuItemCollection, MenuItemModel, OkrModel, PageCollection, PageModel, SectionCollection, SectionModel,
} from '@okr/shared-models';
import { SYSTEM_TENANT, forkKeyFor, getSystemQuery, offlineAreaPath, setOfflineDocs } from '@okr/shared-util-core';

import {
  OFFLINE_PAGES_DIR, OFFLINE_PAGE_IMAGE_BYTES, OfflinePageDocs, OfflinePagesIndex, OfflineQuotaVerdict, checkOfflineQuota, emptyOfflinePagesIndex,
  isOfflinePagesStale, menuPageKeys, nestedSectionKeys, offlineImageFile, offlineImagePaths, offlineImageSource, pageSectionKeys,
  parseOfflinePageDocs, parseOfflinePagesIndex, pendingOfflineImages, pruneOfflineImages, serializeOfflinePageDocs,
} from '@okr/content-document-util';

import { OFFLINE_FILE_STORE } from './offline-file.store';
import { OfflineFolderService, OfflineProgress } from './offline-folder.service';

const INDEX_FILE = 'pages-index.json';
const DOCS_FILE = 'pages-docs.json';
/** Pages read at the same time. */
const READ_BATCH = 10;

/** What saving a menu would store; read from the server by {@link OfflinePagesService.estimate}. */
export interface OfflinePagesEstimate {
  menuName: string;
  pages: string[];
  images: string[];
  /** the documents of the pages, `collection/key` -> data */
  docs: OfflinePageDocs[string];
  /** estimated size of the images not stored yet */
  bytes: number;
  verdict: OfflineQuotaVerdict;
}

interface MenuContent {
  pages: string[];
  images: string[];
  docs: OfflinePageDocs[string];
}

/** Reads documents once per pass, also when several menus or pages share them; adds what it read to `docs`. */
type DocReader = <T extends OkrModel>(collection: string, key: string, docs: OfflinePageDocs[string]) => Promise<T | undefined>;

/**
 * Keeps the CMS pages below a menu, with their images, available offline on the native apps (spec 1.247).
 * Texts go into Firestore's persistent cache by reading the documents the page view reads, and into `pages-docs.json`:
 * the cache drops documents above 40 MB, the file (registered with `setOfflineDocs`) then stands in for them. Images are
 * stored in `offline/<tenantId>/<uid>/pages/` and registered with `setOfflineImages`, so every renderer shows the saved file.
 * All reads are strict server reads: one failed read leaves the index as it is, nothing is deleted.
 */
@Injectable({ providedIn: 'root' })
export class OfflinePagesService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly auth = inject(AUTH);
  private readonly fileStore = inject(OFFLINE_FILE_STORE);
  /** shares its gate and the mobile-data switch */
  private readonly folders = inject(OfflineFolderService);
  private readonly tenantId = this.env.tenantId;

  private readonly _index = signal<OfflinePagesIndex>(emptyOfflinePagesIndex());
  private readonly _progress = signal<OfflineProgress | undefined>(undefined);

  public readonly enabled: Signal<boolean> = this.folders.enabled;
  public readonly index: Signal<OfflinePagesIndex> = this._index.asReadonly();
  public readonly progress: Signal<OfflineProgress | undefined> = this._progress.asReadonly();

  private docs: OfflinePageDocs = {};

  private starting: Promise<void> | undefined;
  private uid: string | undefined;
  private area: string | undefined;
  /** bumped on every area switch; work of an older generation stops writing */
  private generation = 0;
  private areaReady: Promise<void> = Promise.resolve();
  /** web address of the image directory of the current area */
  private directoryUrl = '';
  private running: Promise<boolean> | undefined;
  private rerun: 'no' | 'pending' | 'check' = 'no';
  private writeChain: Promise<void> = Promise.resolve();

  /*-------------------------- lifecycle --------------------------------*/
  public start(): Promise<void> {
    this.starting ??= this.doStart();
    return this.starting;
  }

  private async doStart(): Promise<void> {
    await this.folders.start();
    if (!this.enabled()) return;
    (authState(this.auth as Auth) as Observable<User | null>).subscribe(user => {
      this.switchArea(user?.uid).catch(err => console.warn('OfflinePagesService: loading the saved pages failed', err));
    });
    this.fileStore.onResume(() => this.syncInBackground());
    this.fileStore.onConnectionChange(c => {
      if (c !== 'none') this.syncInBackground();
    });
  }

  private async switchArea(uid: string | undefined): Promise<void> {
    if (uid === this.uid) return this.areaReady;
    const gen = ++this.generation;
    this.uid = uid;
    const area = this.area = uid ? offlineAreaPath(this.tenantId, uid) : undefined;
    this.running = undefined;
    this.rerun = 'no';
    this._progress.set(undefined);
    this.setIndex(emptyOfflinePagesIndex());
    this.setDocs({});
    this.areaReady = area ? this.loadArea(area, gen) : Promise.resolve();
    await this.areaReady;
    if (area && gen === this.generation) this.syncInBackground();
  }

  private async loadArea(area: string, gen: number): Promise<void> {
    const index = parseOfflinePagesIndex(await this.fileStore.readText(area, INDEX_FILE));
    const docs = parseOfflinePageDocs(await this.fileStore.readText(area, DOCS_FILE));
    const directory = Capacitor.convertFileSrc(await this.fileStore.uri(area, OFFLINE_PAGES_DIR)).replace(/\/$/, '');
    // an image whose file is gone would show broken, also online: forget it, the next sync loads it again
    const files = new Set(await this.fileStore.list(area, OFFLINE_PAGES_DIR));
    const images = Object.fromEntries(Object.entries(index.images).filter(([, i]) => files.has(i.file)));
    if (gen !== this.generation) return;
    this.directoryUrl = directory;
    this.setIndex({ ...index, images });
    this.setDocs(docs);
  }

  /** The one place that changes the saved documents: the reads of pages and sections fall back to them. */
  private setDocs(docs: OfflinePageDocs): void {
    this.docs = docs;
    setOfflineDocs(new Map(Object.values(docs).flatMap(d => Object.entries(d))));
  }

  /** The one place that changes the index: the renderers' map follows it. */
  private setIndex(index: OfflinePagesIndex): void {
    this._index.set(index);
    setOfflineImages(new Map(Object.entries(index.images).map(([path, i]) => [path, `${this.directoryUrl}/${i.file}`])));
  }

  /*-------------------------- pin / unpin --------------------------------*/
  /** Reads the pages below a menu from the server and sizes their images. Rejects without a connection. */
  public async estimate(menuName: string): Promise<OfflinePagesEstimate> {
    const content = await this.readMenu(await this.readMenuItems(), menuName, this.docReader());
    const stored = this._index().images;
    const bytes = content.images.filter(p => !stored[p]).length * OFFLINE_PAGE_IMAGE_BYTES;
    const free = await this.fileStore.freeBytes();
    // 0 = free space unknown: skip the floor
    return { menuName, ...content, bytes, verdict: checkOfflineQuota(bytes, free > 0 ? free : Number.POSITIVE_INFINITY) };
  }

  /** Saves the menu an estimate was made for, with the texts the estimate has read. */
  public async pin(estimate: OfflinePagesEstimate, label: string): Promise<void> {
    if (!this.enabled()) return;
    const gen = this.generation;
    await this.areaReady;
    if (!this.area || gen !== this.generation || estimate.verdict === 'refuse') return;
    const now = new Date().toISOString();
    const index = this._index();
    this.setIndex({
      ...index,
      menus: { ...index.menus, [estimate.menuName]: { label, pinnedAt: now, syncedAt: now, pages: estimate.pages, images: estimate.images } },
    });
    this.setDocs({ ...this.docs, [estimate.menuName]: estimate.docs });
    await this.writeDocs();
    await this.writeIndex();
    await this.sync('pending');
  }

  /** Removes a saved menu; images another saved menu still uses are kept. */
  public async unpin(menuName: string): Promise<void> {
    const menus = { ...this._index().menus };
    delete menus[menuName];
    await this.replaceMenus(menus);
  }

  public async unpinAll(): Promise<void> {
    await this.replaceMenus({});
  }

  /** @param docs documents read again, by menu; a menu without new ones keeps its copy */
  private async replaceMenus(menus: OfflinePagesIndex['menus'], docs: OfflinePageDocs = {}): Promise<void> {
    const area = this.area;
    if (!area) return;
    const { index, remove } = pruneOfflineImages({ ...this._index(), menus });
    this.setIndex(index);
    const kept = Object.fromEntries(Object.entries({ ...this.docs, ...docs }).filter(([name]) => !!menus[name]));
    if (JSON.stringify(kept) !== JSON.stringify(this.docs)) {
      this.setDocs(kept);
      await this.writeDocs();
    }
    await this.writeIndex();
    for (const file of remove) await this.fileStore.remove(area, `${OFFLINE_PAGES_DIR}/${file}`);
  }

  /*-------------------------- sync --------------------------------*/
  /** «Jetzt aktualisieren»: reads the pages again and loads what is missing. False when the server could not be read. */
  public refresh(): Promise<boolean> {
    return this.sync('check');
  }

  /** Continues pending downloads, e.g. after mobile data was allowed. */
  public async resume(): Promise<void> {
    await this.sync('pending');
  }

  private syncInBackground(): void {
    const index = this._index();
    // a menu saved before the texts were stored as a file has none yet
    const incomplete = Object.keys(index.menus).some(name => !this.docs[name]);
    const mode = incomplete || isOfflinePagesStale(index, Date.now()) ? 'check' : 'pending';
    this.sync(mode).catch(err => console.warn('OfflinePagesService: background sync failed', err));
  }

  /** One sync at a time: a call during a running sync joins it and runs it once more. */
  private sync(mode: 'pending' | 'check'): Promise<boolean> {
    if (!this.enabled() || !this.area || Object.keys(this._index().menus).length === 0) return Promise.resolve(true);
    if (this.running) {
      if (this.rerun !== 'check') this.rerun = mode;
      return this.running;
    }
    const run = this.runPasses(mode, this.area, this.generation).finally(() => {
      if (this.running === run) this.running = undefined;
    });
    this.running = run;
    return run;
  }

  private async runPasses(first: 'pending' | 'check', area: string, gen: number): Promise<boolean> {
    let mode: 'pending' | 'check' | 'no' = first;
    let read = true;
    while (mode !== 'no' && gen === this.generation) {
      this.rerun = 'no';
      if (mode === 'check') read = await this.checkPages(area, gen);
      if (gen === this.generation) await this.download(area, gen);
      if (gen !== this.generation) break;
      mode = this.rerun;
    }
    return read;
  }

  /** Reads every saved menu again. On any failed read nothing changes. */
  private async checkPages(area: string, gen: number): Promise<boolean> {
    const contents = new Map<string, MenuContent>();
    try {
      if ((await this.fileStore.connection()) === 'none') return false;
      const items = await this.readMenuItems();
      const read = this.docReader();
      for (const name of Object.keys(this._index().menus)) contents.set(name, await this.readMenu(items, name, read));
    } catch (err) {
      console.warn('OfflinePagesService: reading the pages failed', err);
      return false;
    }
    if (gen !== this.generation) return false;
    const syncedAt = new Date().toISOString();
    // from the current index: a menu may have been removed or added while the pages were read
    const current = this._index();
    const docs: OfflinePageDocs = {};
    const menus = Object.fromEntries(Object.entries(current.menus).map(([name, menu]) => {
      const content = contents.get(name);
      // a menu that lost all its pages (renamed, deleted) keeps its copy until the user removes it
      if (!content?.pages.length) return [name, menu];
      docs[name] = content.docs;
      return [name, { ...menu, pages: content.pages, images: content.images, syncedAt }];
    }));
    await this.replaceMenus(menus, docs);
    if (gen !== this.generation) return false;
    // files nothing refers to, e.g. a `.part` left by a crash
    const used = new Set(Object.values(this._index().images).map(i => i.file));
    for (const file of await this.fileStore.list(area, OFFLINE_PAGES_DIR)) {
      if (!used.has(file)) await this.fileStore.remove(area, `${OFFLINE_PAGES_DIR}/${file}`);
    }
    return true;
  }

  private async download(area: string, gen: number): Promise<void> {
    const queue = pendingOfflineImages(this._index());
    const total = queue.length;
    let done = 0;
    for (const path of queue) {
      const connection = await this.fileStore.connection();
      if (gen !== this.generation) return;
      const blocked = connection !== 'wifi' && !this.folders.index().allowMobileData;
      this._progress.set({ done, total, waitingForWifi: blocked && connection !== 'none' });
      if (connection === 'none' || blocked) return;
      if (this.isWanted(path)) await this.downloadImage(path, area, gen);
      if (gen !== this.generation) return;
      done++;
    }
    this._progress.set(undefined);
  }

  /** A failed image stays pending until the next sync. */
  private async downloadImage(path: string, area: string, gen: number): Promise<void> {
    const file = offlineImageFile(path);
    let bytes: number;
    try {
      bytes = await this.fileStore.download(offlineImageSource(path, this.env.services.imgixBaseUrl), area, `${OFFLINE_PAGES_DIR}/${file}`);
    } catch (err) {
      console.warn(`OfflinePagesService: ${path} not stored`, err);
      return;
    }
    // the user logged out or removed the menu while the file was loading
    if (gen !== this.generation || !this.isWanted(path)) {
      await this.fileStore.remove(area, `${OFFLINE_PAGES_DIR}/${file}`);
      return;
    }
    const index = this._index();
    this.setIndex({ ...index, images: { ...index.images, [path]: { file, bytes } } });
    await this.writeIndex();
  }

  private isWanted(path: string): boolean {
    return Object.values(this._index().menus).some(m => m.images.includes(path));
  }

  private writeIndex(): Promise<void> {
    return this.write(INDEX_FILE, () => JSON.stringify(this._index()));
  }

  private writeDocs(): Promise<void> {
    return this.write(DOCS_FILE, () => serializeOfflinePageDocs(this.docs));
  }

  /** Writes the current state into the current area; writes are queued so they land in order. */
  private write(file: string, text: () => string): Promise<void> {
    const area = this.area;
    const gen = this.generation;
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        if (!area || gen !== this.generation) return;
        await this.fileStore.writeText(area, file, text());
      });
    return this.writeChain;
  }

  /*-------------------------- Firestore reads --------------------------------*/
  private readMenuItems(): Promise<MenuItemModel[]> {
    return this.firestoreService.getDataFromServerStrict<MenuItemModel>(MenuItemCollection, getSystemQuery(this.tenantId));
  }

  /**
   * Reads like `PageService.read` and `SectionService.read`: the tenant's own copy, else the shared document. Both are
   * always read, so offline the page view finds the answer for both in the cache.
   */
  private docReader(): DocReader {
    const cache = new Map<string, Promise<OkrModel | undefined>>();
    const readOne = (collection: string, key: string): Promise<OkrModel | undefined> => {
      const path = `${collection}/${key}`;
      let doc = cache.get(path);
      if (!doc) {
        doc = this.firestoreService.readObjectStrict<OkrModel>(path).then(data =>
          data && !data.isArchived && (data.tenants ?? []).some(t => t === this.tenantId || t === SYSTEM_TENANT) ? data : undefined);
        cache.set(path, doc);
      }
      return doc;
    };
    return async <T extends OkrModel>(collection: string, key: string, docs: OfflinePageDocs[string]): Promise<T | undefined> => {
      const keys = [forkKeyFor(key, this.tenantId), key];
      const found = await Promise.all(keys.map(k => readOne(collection, k)));
      found.forEach((doc, i) => {
        if (doc) docs[`${collection}/${keys[i]}`] = doc as unknown as Record<string, unknown>;
      });
      return (found[0] ?? found[1]) as T | undefined;
    };
  }

  private async readMenu(items: MenuItemModel[], menuName: string, read: DocReader): Promise<MenuContent> {
    const keys = menuPageKeys(items, menuName, this.tenantId);
    const pages: string[] = [];
    const images = new Set<string>();
    const docs: OfflinePageDocs[string] = {};
    for (let i = 0; i < keys.length; i += READ_BATCH) {
      const batch = keys.slice(i, i + READ_BATCH);
      const found = await Promise.all(batch.map(key => this.readPage(key, read, docs)));
      found.forEach((paths, n) => {
        if (!paths) return;
        pages.push(batch[n]);
        paths.forEach(p => images.add(p));
      });
    }
    return { pages, images: [...images], docs };
  }

  /** The image paths of a page and its sections; undefined when the page does not exist. */
  private async readPage(key: string, read: DocReader, docs: OfflinePageDocs[string]): Promise<string[] | undefined> {
    const page = await read<PageModel>(PageCollection, key, docs);
    if (!page) return undefined;
    const paths = offlineImagePaths(page);
    const visited = new Set<string>();
    let keys = pageSectionKeys(page, this.tenantId);
    while (keys.length) {
      keys.forEach(k => visited.add(k));
      const sections = (await Promise.all(keys.map(k => read<SectionModel>(SectionCollection, k, docs)))).filter(s => !!s);
      sections.forEach(s => paths.push(...offlineImagePaths(s)));
      keys = [...new Set(sections.flatMap(s => nestedSectionKeys(s, this.tenantId)))].filter(k => !visited.has(k));
    }
    return paths;
  }
}
