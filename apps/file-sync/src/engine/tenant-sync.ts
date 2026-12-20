// apps/file-sync/src/engine/tenant-sync.ts
//
// The sync loop of ONE tenant folder `<root>/<tenantId>` (spec 1.190 §5.4): live listeners on
// folders, documents and (for members) the person's groups; a recursive watcher plus the
// stable-file queue on the Mac; a full three-way reconcile on start, on wake, every 15 minutes and
// 2 s after any change — one at a time.
//
// Priorities, in order: never lose data, never act on an outage, never act outside the tenant root.
// So: a missing root pauses (never «everything deleted»), a corrupt state file pauses (never «no
// base»), any remote error other than a refusal stops the run without deciding anything, entries
// the scan could not read are present-but-unknown, and the safety brake holds back mass removals.
import { rm, stat } from 'node:fs/promises';

import {
  type BaseRecord,
  buildTree,
  type LocalFile,
  type OlderVersion,
  reconcile,
  applyBrake,
  remoteFingerprint,
  type SyncAction,
  type SyncScope,
  type TreeEntry,
  ACTION_ORDER,
} from '@okr/content-file-sync-util';
import { canSaveNewVersion } from '@okr/content-document-util';
import { type DocumentModel, type FolderModel, UserModel } from '@okr/shared-models';
import { DateFormat, getTodayStr, hasRole } from '@okr/shared-util-core';

import { DE } from '../i18n/de';
import { STABLE_MS, StableFileQueue } from '../local/debounce';
import type { LocalAdapter } from '../local/local-adapter';
import type { GroupRef, RemoteAdapter, WhoAmI } from '../remote/remote-adapter';
import { Applier, type ApplyEnv, isRemoval } from './apply';
import { emptyState, type PersistedPause, RootMissingError, StateCorruptError, StateStore, type SyncState } from './state-store';

export type SyncPause = PersistedPause | 'disk-full' | 'state-corrupt';

export interface TenantSyncStatus {
  paused?: SyncPause;
  /** The last run's error (e.g. Kring not reachable); cleared by the next clean run. */
  error?: string;
  lastReconcileAt?: number;
  /** Paths that are a file on one side and a folder on the other (left alone), of the last run. */
  conflicts: string[];
  /** Local paths with a name the sync cannot use, of the last run. */
  rejected: string[];
  /** Local files and folders Kring refused; they stay on the Mac only. */
  refused: string[];
}

export interface TenantSyncOptions {
  tenantId: string;
  remote: RemoteAdapter;
  local: LocalAdapter;
  now?: () => number;
  /** Full reconcile every … (spec: 15 min). */
  intervalMs?: number;
  /** Quiet time after a change before reconciling (2 s). */
  debounceMs?: number;
  /** How often the stable-file queue is polled (≤ 1 s). */
  pollMs?: number;
  /** One line per action and per notable event; never file contents. */
  log?: (line: string) => void;
}

export const RECONCILE_INTERVAL_MS = 15 * 60_000;
export const DEBOUNCE_MS = 2000;
export const POLL_MS = 1000;
/** A poll tick this late means the Mac slept: reconcile on wake. */
const WAKE_GAP_MS = 60_000;
/** A long run saves its progress at most this often. */
const CHECKPOINT_MS = 2000;
/** After a failed sign-in or a dead listener, try again after … */
const RECONNECT_MS = 60_000;
/** Longest version chain walked back for revert detection. */
const MAX_CHAIN = 50;

export class TenantSync {
  private readonly tenantId: string;
  private readonly remote: RemoteAdapter;
  private readonly local: LocalAdapter;
  private readonly now: () => number;
  private readonly store: StateStore;
  private readonly queue: StableFileQueue;

  private me?: WhoAmI;
  private folders?: FolderModel[];
  private docs?: DocumentModel[];
  private groups?: GroupRef[];
  /** The local watcher. */
  private unwatch?: () => void;
  /** The remote listeners of the current connection. */
  private listeners: (() => void)[] = [];
  private lastConnectAttempt = 0;
  private state?: SyncState;
  private pause?: SyncPause;
  private error?: string;
  private lastReconcileAt?: number;
  private conflicts: string[] = [];
  private rejected: string[] = [];
  private readonly notified = new Set<string>();
  /** Archived older versions read by key (an archived document does not change while archived; misses are not kept). */
  private readonly archived = new Map<string, DocumentModel>();
  /** The last scan: unchanged files (size, mtime, inode) keep their hash and are not read again. */
  private lastScan: LocalFile[] = [];
  /** A retry after actions waited for a change to settle. */
  private retry?: ReturnType<typeof setTimeout>;

  private chain: Promise<void> = Promise.resolve();
  private queued?: Promise<void>;
  private debounce?: ReturnType<typeof setTimeout>;
  private poller?: ReturnType<typeof setInterval>;
  private interval?: ReturnType<typeof setInterval>;
  private lastTick = 0;
  private running = false;
  private started = false;

  public constructor(private readonly options: TenantSyncOptions) {
    this.tenantId = options.tenantId;
    this.remote = options.remote;
    this.local = options.local;
    this.now = options.now ?? Date.now;
    this.store = new StateStore(options.local);
    this.queue = new StableFileQueue(STABLE_MS, (relPath) => this.statFile(relPath), this.now);
  }

  public status(): TenantSyncStatus {
    return {
      paused: this.pause ?? this.state?.paused,
      error: this.error,
      lastReconcileAt: this.lastReconcileAt,
      conflicts: this.conflicts,
      rejected: this.rejected,
      refused: (this.state?.refused ?? []).map((r) => r.relPath),
    };
  }

  public async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.unwatch = this.local.watch((relPath) => {
      this.queue.touch(relPath);
      this.schedule();
    }, () => this.schedule());
    this.lastTick = this.now();
    this.poller = setInterval(() => void this.tick(), this.options.pollMs ?? POLL_MS);
    this.interval = setInterval(() => void this.reconcileNow(), this.options.intervalMs ?? RECONCILE_INTERVAL_MS);
    await this.reconcileNow();
  }

  public async stop(): Promise<void> {
    this.started = false;
    clearTimeout(this.debounce);
    clearTimeout(this.retry);
    clearInterval(this.poller);
    clearInterval(this.interval);
    this.disconnect();
    this.unwatch?.();
    this.unwatch = undefined;
    await this.chain;
  }

  /** Runs one reconcile after the current one (calls while one is queued share it). */
  public reconcileNow(): Promise<void> {
    if (this.queued) return this.queued;
    const run = this.chain.then(() => {
      this.queued = undefined;
      return this.runOnce();
    });
    this.queued = run;
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Clears the safety brake (after the person checked the folder) and reconciles. */
  public async resume(): Promise<void> {
    if (this.state?.paused === 'brake') {
      this.state.paused = undefined;
      await this.store.save(this.state);
    }
    this.notified.delete('pause|brake');
    await this.reconcileNow();
  }

  /**
   * Forgets the state held in memory and reads the file again (after `file-sync repair` replaced
   * it behind the engine's back), then reconciles.
   */
  public async reloadState(): Promise<void> {
    await this.chain;
    this.state = undefined;
    await this.reconcileNow();
  }

  // ─── driving ────────────────────────────────────────────────────────────────────────────

  private schedule(): void {
    if (!this.started) return;
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.reconcileNow(), this.options.debounceMs ?? DEBOUNCE_MS);
  }

  private retryLater(): void {
    if (!this.started) return;
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.reconcileNow(), STABLE_MS + 500);
  }

  private async tick(): Promise<void> {
    const now = this.now();
    const slept = now - this.lastTick > WAKE_GAP_MS;
    this.lastTick = now;
    if (slept || (!this.me && now - this.lastConnectAttempt >= RECONNECT_MS)) {
      void this.reconcileNow();
      return;
    }
    if ((await this.queue.takeStable()).length > 0) this.schedule();
  }

  private async statFile(relPath: string): Promise<{ size: number; mtimeMs: number } | undefined> {
    try {
      const st = await stat(this.local.resolve(relPath));
      return { size: st.size, mtimeMs: st.mtimeMs };
    } catch {
      return undefined;
    }
  }

  /** Signs in and subscribes; false while that is not possible (keychain locked, offline …). */
  private async connect(): Promise<boolean> {
    if (this.me) return true;
    this.lastConnectAttempt = this.now();
    try {
      this.me = await this.remote.whoAmI();
    } catch (error) {
      this.error = (error as Error).message;
      return false;
    }
    const broken = (error: Error) => {
      // a dead listener means stale data: decide nothing until it is back
      this.error = error.message;
      this.disconnect();
    };
    const changed = () => this.schedule();
    this.listeners.push(
      this.remote.watchFolders((f) => { this.folders = f; changed(); }, broken),
      this.remote.watchDocs((d) => { this.docs = d; changed(); }, broken),
    );
    if (this.isAdmin()) this.groups = [];
    else this.listeners.push(this.remote.watchMyGroups((g) => { this.groups = g; changed(); }, broken));
    return true;
  }

  private disconnect(): void {
    for (const off of this.listeners) off();
    this.listeners = [];
    this.me = undefined;
    // a reconnect asks who is signed in again (roles or the person may have changed meanwhile)
    this.remote.reset();
    this.folders = this.docs = this.groups = undefined;
  }

  private isAdmin(): boolean {
    return hasRole('admin', this.user());
  }

  private user(): UserModel {
    const user = new UserModel(this.tenantId);
    user.personKey = this.me?.personKey ?? '';
    user.roles = this.me?.roles ?? {};
    return user;
  }

  private notifyOnce(key: string, body: string): void {
    if (this.notified.has(key)) return;
    this.notified.add(key);
    this.local.notify(DE.sync.title(this.tenantId), body).catch(() => undefined);
  }

  private setPause(pause: SyncPause | undefined, body?: string): void {
    if (this.pause && this.pause !== pause) this.notified.delete(`pause|${this.pause}`);
    if (pause && pause !== this.pause) this.options.log?.(`pause ${pause}`);
    this.pause = pause;
    if (pause && body) this.notifyOnce(`pause|${pause}`, body);
  }

  // ─── one run ────────────────────────────────────────────────────────────────────────────

  private async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (!(await this.local.rootExists())) {
        // the state lives inside the root: forget it, reload it when the root is back
        this.state = undefined;
        this.setPause('root-missing', DE.sync.rootMissing(this.tenantId));
        return;
      }
      if (this.pause === 'root-missing') this.setPause(undefined);
      const state = await this.loadState();
      if (!state) return;
      if (!(await this.connect())) return;
      const { folders, docs, groups, me } = this;
      if (!folders || !docs || !groups || !me) return;
      await this.reconcile(state, me, [...folders], [...docs], [...groups]);
      this.error = undefined;
      this.lastReconcileAt = this.now();
    } catch (error) {
      if (error instanceof RootMissingError) {
        // the root went away during the run: nothing was saved and nothing recreated it
        this.state = undefined;
        this.setPause('root-missing', DE.sync.rootMissing(this.tenantId));
        return;
      }
      this.error = (error as Error).message;
      this.options.log?.(`error ${this.error}`);
    } finally {
      this.running = false;
    }
  }

  private async loadState(): Promise<SyncState | undefined> {
    if (this.state) return this.state;
    try {
      this.state = (await this.store.load()) ?? emptyState();
    } catch (error) {
      if (!(error instanceof StateCorruptError)) throw error;
      this.setPause('state-corrupt', DE.sync.stateCorrupt);
      return undefined;
    }
    if (this.pause === 'state-corrupt') this.setPause(undefined);
    // temp files of an interrupted download, upload or state write
    await rm(this.local.statePath('tmp'), { recursive: true, force: true });
    await this.store.removeLeftovers();
    return this.state;
  }

  private async reconcile(state: SyncState, me: WhoAmI, folders: FolderModel[], docs: DocumentModel[], groups: GroupRef[]): Promise<void> {
    const user = this.user();
    const admin = this.isAdmin();
    const scopeOf = (list: GroupRef[]): SyncScope => (admin ? { kind: 'admin' } : { kind: 'member', groupKeys: list.map((g) => g.okey) });

    // leaving a group: upload what is pending there first, then move its folder to the Trash
    // a group is left only when a server read confirms it (a single snapshot may be a glitch)
    if (!admin && state.groups) {
      const current = new Set(groups.map((g) => g.okey));
      let left = state.groups.filter((g) => !current.has(g.okey));
      if (left.length > 0) {
        const onServer = new Set((await this.remote.readMyGroups()).map((g) => g.okey));
        groups = [...groups, ...left.filter((g) => onServer.has(g.okey))];
        left = left.filter((g) => !onServer.has(g.okey));
      }
      if (left.length > 0 && !(await this.leaveGroups(state, me, user, left, folders, docs, scopeOf(state.groups), state.groups))) return;
    }
    state.groups = admin ? undefined : groups;
    const scope = scopeOf(groups);

    const prepared = await this.prepare(state, folders, docs, groups, scope);
    const { entries, local, base, unknown, scan } = prepared;
    const result = reconcile(entries, prepared.remoteHashes, local, base, prepared.ctx);
    this.rejected = result.rejected;
    this.conflicts = result.conflicts;
    for (const p of result.rejected) this.notifyOnce(`unsafe|${p}`, DE.sync.unsafeName(p));
    for (const p of result.conflicts) this.notifyOnce(`conflict|${p}`, DE.sync.conflict(p));

    // safety brake: mass removals wait for the person
    const brake = applyBrake(result.actions, base.length, base);
    if (brake.paused && state.paused !== 'brake') {
      state.paused = 'brake';
      this.notifyOnce('pause|brake', DE.sync.brake);
    }
    // after a repair the base is empty: a removal could only be a guess, so that run only adds
    const addOnly = state.paused === 'brake' || state.firstRunAfterRepair === true;
    let actions = addOnly ? result.actions.filter((a) => !isRemoval(a)) : result.actions;

    // the downloads must fit on the disk
    const docsByKey = new Map(docs.map((d) => [d.okey, d]));
    const sizeOf = (a: SyncAction) => (a.op === 'download' && a.entry.kind === 'file' ? docsByKey.get(a.entry.okey)?.size ?? 0 : 0);
    const needed = actions.reduce((sum, a) => sum + sizeOf(a), 0);
    if (needed > 0 && needed > (await this.local.freeBytes())) {
      this.setPause('disk-full', DE.sync.diskFull);
      await this.store.save(state);
      return;
    }
    if (this.pause === 'disk-full') this.setPause(undefined);
    const folderDepth = new Map(entries.filter((e) => e.kind === 'folder').map((e) => [e.okey, e.relPath.split('/').length]));
    actions = orderActions(actions, sizeOf, folderDepth);

    for (const a of actions) this.options.log?.(describeAction(a));
    const env = this.env(state, me, user, scope, folders, docs, entries, scan, unknown);
    if (actions.some((a) => a.op === 'createFolder' || a.op === 'moveRemote' || a.op === 'renameRemote')) env.albumRoots = await this.remote.readAlbumRoots();
    const applier = new Applier(env);
    try {
      await applier.applyAll(actions);
      state.firstRunAfterRepair = undefined;
    } finally {
      // something waited for a change to settle: look again once it has
      if (applier.deferred) this.retryLater();
      this.commit(state, env, entries, prepared.remoteHashes, unknown, prepared.names);
      await this.store.save(state);
    }
    await this.markReadOnly(state, env, unknown);
    await this.store.save(state);
  }

  /** Scan, tree, base and context of one reconcile. */
  private async prepare(state: SyncState, folders: FolderModel[], docs: DocumentModel[], groups: GroupRef[], scope: SyncScope) {
    const scanned = await this.local.scan(this.lastScan);
    this.lastScan = scanned;
    const packages = this.local.packages();
    for (const p of packages) this.notifyOnce(`package|${p}`, DE.sync.packageSkipped(p));
    const unknownRoots = [...this.local.unreadable(), ...this.local.skippedSymlinks(), ...packages];
    const unknown = (p: string) => unknownRoots.some((u) => p === u || p.startsWith(u + '/'));

    // refused files stay out while their content is unchanged; refused folders keep their subtree out
    const byPath = new Map(scanned.map((l) => [l.relPath, l]));
    state.refused = (state.refused ?? []).filter((r) => {
      const l = byPath.get(r.relPath);
      return !!l && (r.hash === '' ? l.isDir : l.hash === r.hash);
    });
    const refusedDirs = state.refused.filter((r) => r.hash === '').map((r) => r.relPath);
    const refusedFiles = new Set(state.refused.filter((r) => r.hash !== '').map((r) => r.relPath));
    const left = (p: string) => refusedFiles.has(p) || refusedDirs.some((d) => p === d || p.startsWith(d + '/'));
    const local = scanned.filter((l) => !unknown(l.relPath) && !left(l.relPath));

    // a member's group folder deleted on the Mac is not deleted for the group: it comes back
    if (scope.kind === 'member') {
      for (const top of state.base.filter((b) => !b.relPath.includes('/') && scope.groupKeys.includes(b.okey) && !byPath.has(b.relPath) && !unknown(b.relPath))) {
        state.base = state.base.filter((b) => b.relPath !== top.relPath && !b.relPath.startsWith(top.relPath + '/'));
        this.notifyOnce(`group|${top.relPath}`, DE.sync.groupFolderRestored(top.relPath));
      }
    }
    const base = state.base.filter((b) => !unknown(b.relPath));

    // nothing is decided below a path the scan could not read or a symlink: no download through it either
    const tree = buildTree(folders, docs, groups, scope, state.names);
    const entries = tree.entries.filter((e) => !unknown(e.relPath));
    const names = tree.names;
    const live = new Map(docs.map((d) => [d.okey, d]));
    const remoteHashes = new Map<string, string>();
    const folderCount = new Map<string, number>();
    for (const e of entries) {
      const d = e.kind === 'file' ? live.get(e.okey) : undefined;
      if (!d) continue;
      remoteHashes.set(d.okey, remoteFingerprint(d));
      folderCount.set(d.okey, (d.folderKeys ?? []).length);
    }
    const olderVersions = await this.olderVersions(entries, live, local, base);
    return {
      entries, names, local, base, remoteHashes, unknown,
      scan: new Map(local.map((l) => [l.relPath, l])),
      ctx: { firstName: this.me?.firstName ?? '', today: getTodayStr(DateFormat.IsoDate), olderVersions, folderCount },
    };
  }

  /**
   * chain head → its older versions, newest first. Live versions come from the snapshot; archived
   * ones are read only where they matter: a copy whose local content changed (a revert?) or a base
   * record that names a version no live document has.
   */
  private async olderVersions(entries: TreeEntry[], live: Map<string, DocumentModel>, local: LocalFile[], base: BaseRecord[]): Promise<Map<string, OlderVersion[]>> {
    const localAt = new Map(local.map((l) => [l.relPath, l]));
    const baseAt = new Map(base.map((b) => [b.relPath, b]));
    const result = new Map<string, OlderVersion[]>();
    for (const e of entries) {
      if (e.kind !== 'file' || result.has(e.okey)) continue;
      const head = live.get(e.okey);
      if (!head) continue;
      const copies = entries.filter((x) => x.okey === e.okey);
      const deep = copies.some((c) => {
        const b = baseAt.get(c.relPath);
        const l = localAt.get(c.relPath);
        return !!b && !!l && l.hash !== b.localHash;
      }) || base.some((b) => copies.some((c) => c.folderKey === b.folderKey) && !live.has(b.okey) && b.remoteHash !== '');
      const versions: OlderVersion[] = [];
      const seen = new Set([head.okey]);
      for (let key = head.priorVersionKey; key && !seen.has(key) && versions.length < MAX_CHAIN;) {
        seen.add(key);
        const d = live.get(key) ?? (deep ? await this.readArchived(key) : undefined);
        if (!d) break;
        versions.push({ okey: d.okey, hash: remoteFingerprint(d), archived: d.isArchived === true });
        key = d.priorVersionKey;
      }
      result.set(e.okey, versions);
    }
    return result;
  }

  private async readArchived(okey: string): Promise<DocumentModel | undefined> {
    const cached = this.archived.get(okey);
    if (cached) return cached;
    const d = await this.remote.readDocument(okey);
    if (!d || d === 'unreadable') return undefined;
    if (d.isArchived) this.archived.set(okey, d);
    return d;
  }

  private env(state: SyncState, me: WhoAmI, user: UserModel, scope: SyncScope, folders: FolderModel[], docs: DocumentModel[], entries: TreeEntry[], scan: Map<string, LocalFile>, unknown: (p: string) => boolean): ApplyEnv {
    let lastSave = this.now();
    const env: ApplyEnv = {
      tenantId: this.tenantId,
      remote: this.remote,
      local: this.local,
      me, user, scope, entries, scan, unknown,
      folders: new Map(folders.map((f) => [f.okey, f])),
      docs: new Map(docs.map((d) => [d.okey, d])),
      base: new Map(state.base.map((b) => [b.relPath, b])),
      refused: state.refused ?? [],
      albumRoots: [],
      written: new Set(),
      today: getTodayStr(),
      now: this.now,
      notify: (key, body) => this.notifyOnce(key, body),
      recentlyTouched: (dir) => this.queue.touchedRecently(dir),
      checkpoint: async () => {
        if (this.now() - lastSave < CHECKPOINT_MS) return;
        lastSave = this.now();
        state.base = [...env.base.values()];
        state.refused = env.refused;
        await this.store.save(state);
      },
    };
    return env;
  }

  /**
   * The base after a run: what the actions recorded, plus every path where both sides already
   * agree without a record (same content, or a folder on both sides), minus records of items gone
   * on both sides. Records below unknown paths stay as they were.
   */
  private commit(state: SyncState, env: ApplyEnv, entries: TreeEntry[], remoteHashes: Map<string, string>, unknown: (p: string) => boolean, names: SyncState['names']): void {
    const base = env.base;
    for (const e of entries) {
      if (base.has(e.relPath)) continue;
      const l = env.scan.get(e.relPath);
      if (!l || l.isDir !== (e.kind === 'folder')) continue;
      if (e.kind === 'file' && l.hash !== remoteHashes.get(e.okey)) continue;
      base.set(e.relPath, { relPath: e.relPath, okey: e.okey, folderKey: e.folderKey, remoteHash: e.kind === 'file' ? l.hash : '', localHash: l.hash, localMtimeMs: l.mtimeMs });
    }
    const remoteKeys = new Set([...entries.map((e) => e.okey), ...env.docs.keys(), ...env.folders.keys()]);
    for (const [relPath, b] of [...base]) {
      if (!unknown(relPath) && !env.scan.has(relPath) && !remoteKeys.has(b.okey)) base.delete(relPath);
    }
    state.base = [...base.values()];
    state.refused = env.refused;
    state.names = names;
  }

  /** Files the person may not version are read-only on the Mac (spec §5.8); the mark goes when the right comes. */
  private async markReadOnly(state: SyncState, env: ApplyEnv, unknown: (p: string) => boolean): Promise<void> {
    const before = new Set(state.readOnly ?? []);
    const wanted = new Set<string>();
    for (const b of state.base) {
      const doc = env.docs.get(b.okey);
      if (!doc || !env.scan.get(b.relPath) || env.scan.get(b.relPath)?.isDir || unknown(b.relPath)) continue;
      const folder = b.folderKey ? env.folders.get(b.folderKey) : undefined;
      if (!canSaveNewVersion(doc, folder, env.user)) wanted.add(b.relPath);
    }
    const marked = new Set<string>();
    for (const p of wanted) {
      try {
        if (!before.has(p) || env.written.has(p)) await this.local.setReadOnly(p, true);
        marked.add(p);
      } catch {
        // gone or unreadable meanwhile: tried again next run
      }
    }
    for (const p of before) {
      if (wanted.has(p) || !env.scan.has(p) || unknown(p)) continue;
      await this.local.setReadOnly(p, false).catch(() => undefined);
    }
    state.readOnly = [...marked];
  }

  /**
   * Uploads pending changes inside the folders of the groups the person left (if still allowed),
   * then moves those folders to the Trash. false = something is still being written: try later,
   * and do nothing else this run.
   */
  private async leaveGroups(state: SyncState, me: WhoAmI, user: UserModel, left: GroupRef[], folders: FolderModel[], docs: DocumentModel[], oldScope: SyncScope, oldGroups: GroupRef[]): Promise<boolean> {
    const tops = left
      .map((g) => ({ group: g, path: state.base.find((b) => b.okey === g.okey && !b.relPath.includes('/'))?.relPath }))
      .filter((t): t is { group: GroupRef; path: string } => !!t.path);
    if (tops.length > 0) {
      const inside = (p: string) => tops.some((t) => p === t.path || p.startsWith(t.path + '/'));
      const prepared = await this.prepare(state, folders, docs, oldGroups, oldScope);
      const result = reconcile(prepared.entries, prepared.remoteHashes, prepared.local, prepared.base, prepared.ctx);
      const pending = result.actions.filter((a) =>
        (a.op === 'uploadNew' || a.op === 'uploadVersion' || a.op === 'uploadConflictCopy' || a.op === 'createFolder') && inside(a.relPath));
      const env = this.env(state, me, user, oldScope, folders, docs, prepared.entries, prepared.scan, prepared.unknown);
      const applier = new Applier(env);
      try {
        await applier.applyAll(pending);
      } finally {
        state.base = [...env.base.values()];
        state.refused = env.refused;
        await this.store.save(state);
      }
      if (applier.deferred) {
        this.schedule();
        return false;
      }
      for (const { group, path } of tops) {
        await this.local.moveToTrash(path);
        state.base = state.base.filter((b) => b.relPath !== path && !b.relPath.startsWith(path + '/'));
        state.readOnly = (state.readOnly ?? []).filter((p) => !p.startsWith(path + '/'));
        await this.store.save(state);
        this.notifyOnce(`left|${group.okey}`, DE.sync.leftGroup(group.name));
      }
    }
    return true;
  }
}

/** `<op> <path>` for the log: a path or a document key, never contents. */
function describeAction(a: SyncAction): string {
  switch (a.op) {
    case 'download': return `${a.op} ${a.entry.relPath}`;
    case 'renameLocal': return `${a.op} ${a.from} -> ${a.to}`;
    case 'revertToVersion':
    case 'archiveRemote':
    case 'removeFromFolder':
    case 'moveRemote':
    case 'renameRemote': return `${a.op} ${a.okey}`;
    default: return `${a.op} ${a.relPath}`;
  }
}

/**
 * ACTION_ORDER, with the downloads smallest first (folders before files, parents first) and the
 * archives of documents before those of folders (deepest first: a group admin may only delete an
 * empty folder).
 */
function orderActions(actions: SyncAction[], sizeOf: (a: SyncAction) => number, folderDepth: Map<string, number>): SyncAction[] {
  // documents 0, folders by depth: deepest first
  const archiveRank = (a: SyncAction) => (a.op === 'archiveRemote' && folderDepth.has(a.okey) ? 1000 - (folderDepth.get(a.okey) ?? 0) : 0);
  return actions
    .map((a, i) => ({ a, i }))
    .sort((x, y) => {
      const op = ACTION_ORDER.indexOf(x.a.op) - ACTION_ORDER.indexOf(y.a.op);
      if (op !== 0) return op;
      if (x.a.op === 'download' && y.a.op === 'download') {
        const kind = Number(x.a.entry.kind === 'file') - Number(y.a.entry.kind === 'file');
        return kind || sizeOf(x.a) - sizeOf(y.a) || x.i - y.i;
      }
      if (x.a.op === 'archiveRemote') return archiveRank(x.a) - archiveRank(y.a) || x.i - y.i;
      return x.i - y.i;
    })
    .map(({ a }) => a);
}
