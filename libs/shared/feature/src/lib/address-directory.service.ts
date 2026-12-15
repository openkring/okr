import { inject, Injectable, signal } from '@angular/core';

import { FirestoreService } from '@okr/shared-data-access';
import { AddressDirectoryCollection, AddressDirectoryModel, DbQuery } from '@okr/shared-models';
import { getSystemQuery } from '@okr/shared-util-core';

/** 15 keys × the 2 tenant values of getSystemQuery stay within Firestore's 30 disjunctions per query. */
const KEYS_PER_QUERY = 15;
/** Beyond this many single entries the whole directory is loaded instead: one query for a list, export or mailing. */
export const MAX_SINGLE_ENTRIES = 60;

/**
 * The tenant's `address-directory` projection (spec 1.19 Phase 4), read on demand. Use it through
 * `AppStore` (`getDirectoryEntry`, `loadDirectory`, `readDirectoryEntry`, `watchDirectoryEntry`).
 *
 * Nothing is read at startup. A few entries (a contact section, one person's ActionSheet) are read by
 * key; more than {@link MAX_SINGLE_ENTRIES} load the whole directory once. Not live: see `patch`.
 */
@Injectable({ providedIn: 'root' })
export class AddressDirectoryService {
  private readonly firestoreService = inject(FirestoreService);

  /** parentKey ('person.<okey>' | 'org.<okey>') -> its directory doc */
  private readonly entries = signal<ReadonlyMap<string, AddressDirectoryModel>>(new Map());

  private tenantId = '';
  private owner = '';
  /** the keys already read, found or not: a missing entry is not asked for again */
  private settled = new Set<string>();
  private isComplete = false;
  /** the keys read synchronously since the last microtask */
  private wanted = new Set<string>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private fullLoad: Promise<void> | undefined;
  /** the keys patched while the full load runs: newer than what it brings */
  private patchedDuringLoad = new Set<string>();
  private waitsForNetwork = false;

  /**
   * Whose directory this is. Both empty = signed out. A change drops everything that was loaded; templates and
   * computeds that show an entry then ask for it again.
   */
  public setOwner(userKey: string, tenantId: string): void {
    const owner = userKey && tenantId ? `${tenantId}/${userKey}` : '';
    if (owner === this.owner) return;
    this.owner = owner;
    this.tenantId = tenantId;
    this.settled = new Set();
    this.isComplete = false;
    this.wanted = new Set();
    this.inFlight.clear();
    this.fullLoad = undefined;
    this.patchedDuringLoad = new Set();
    this.entries.set(new Map());
  }

  /**
   * The loaded entry. One that was not read yet is requested and returns undefined for now: a template or
   * computed fills in by itself. Code that runs ONCE (a click, an export) must await {@link load} first.
   */
  public get(parentKey: string): AddressDirectoryModel | undefined {
    if (!parentKey) return undefined;
    const entry = this.entries().get(parentKey);
    if (!entry && this.isMissing(parentKey)) this.request(parentKey);
    return entry;
  }

  /**
   * Resolves once the given entries (default: the whole directory) are loaded. Never rejects: a failed read is
   * logged and tried again by the next call.
   * @param parentKeys 'person.<okey>' or 'org.<okey>'
   */
  public async load(parentKeys?: string[]): Promise<void> {
    if (!this.owner || this.isComplete) return;
    if (!parentKeys) return this.loadAll();
    const missing = [...new Set(parentKeys)].filter(key => !!key && this.isMissing(key));
    if (missing.length === 0) return;
    if (this.fullLoad || this.settled.size + missing.length > MAX_SINGLE_ENTRIES) return this.loadAll();

    const fresh = missing.filter(key => !this.inFlight.has(key));
    for (let i = 0; i < fresh.length; i += KEYS_PER_QUERY) {
      const chunk = fresh.slice(i, i + KEYS_PER_QUERY);
      const loading = this.loadKeys(chunk);
      chunk.forEach(key => this.inFlight.set(key, loading));
    }
    await Promise.all(missing.map(key => this.inFlight.get(key)));
  }

  /** Puts one entry that was read elsewhere (after an address write) into the directory. */
  public patch(entry: AddressDirectoryModel): void {
    this.settled.add(entry.parentKey);
    if (this.fullLoad) this.patchedDuringLoad.add(entry.parentKey);
    this.entries.update(entries => new Map(entries).set(entry.parentKey, entry));
  }

  private isMissing(parentKey: string): boolean {
    return !this.isComplete && !this.settled.has(parentKey);
  }

  /** Collects the keys of one render pass. No signal is written here: this runs inside computeds. */
  private request(parentKey: string): void {
    if (!this.owner) return;   // setOwner() re-runs the readers
    if (this.wanted.size === 0) {
      queueMicrotask(() => {
        const keys = [...this.wanted];
        this.wanted.clear();
        void this.load(keys);
      });
    }
    this.wanted.add(parentKey);
  }

  private async loadKeys(parentKeys: string[]): Promise<void> {
    const owner = this.owner;
    try {
      const found = await this.read([{ key: 'parentKey', operator: 'in', value: parentKeys }]);
      if (owner !== this.owner) return;
      const entries = new Map(this.entries());
      // an entry patched meanwhile is newer than this read
      found.filter(entry => !this.settled.has(entry.parentKey)).forEach(entry => entries.set(entry.parentKey, entry));
      parentKeys.forEach(key => this.settled.add(key));
      this.entries.set(entries);
    } catch (ex) {
      console.warn('AddressDirectoryService.loadKeys failed:', ex);
    } finally {
      if (owner === this.owner) parentKeys.forEach(key => this.inFlight.delete(key));
    }
  }

  private loadAll(): Promise<void> {
    return this.fullLoad ??= this.readAll();
  }

  private async readAll(): Promise<void> {
    const owner = this.owner;
    try {
      const found = await this.read([]);
      if (owner !== this.owner) return;
      const entries = new Map(found.map(entry => [entry.parentKey, entry]));
      for (const key of this.patchedDuringLoad) {
        const patched = this.entries().get(key);
        if (patched) entries.set(key, patched);
      }
      this.isComplete = true;
      this.entries.set(entries);
    } catch (ex) {
      console.warn('AddressDirectoryService.readAll failed:', ex);
    } finally {
      if (owner === this.owner) {
        this.fullLoad = undefined;
        this.patchedDuringLoad.clear();
      }
    }
  }

  /** Rejects on a failed read, so that it is not taken for «no entries». */
  private async read(query: DbQuery[]): Promise<AddressDirectoryModel[]> {
    const entries = await this.firestoreService.getDataOnceStrict<AddressDirectoryModel>(
      AddressDirectoryCollection, [...getSystemQuery(this.tenantId), ...query]);
    if (globalThis.navigator?.onLine === false) this.askAgainWhenOnline();
    return entries;
  }

  /**
   * An offline read answers from the local cache, which may hold a part or nothing. Back online, what is
   * still missing is asked for again.
   */
  private askAgainWhenOnline(): void {
    if (this.waitsForNetwork) return;
    this.waitsForNetwork = true;
    globalThis.addEventListener('online', () => {
      this.waitsForNetwork = false;
      this.settled = new Set();
      this.isComplete = false;
      this.entries.update(entries => new Map(entries));   // re-runs the readers
    }, { once: true });
  }
}
