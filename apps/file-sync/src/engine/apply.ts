// apps/file-sync/src/engine/apply.ts
//
// Turns the `SyncAction`s of one reconcile into adapter calls (spec 1.190 §5.5–§5.8, §5.11) and keeps
// the working base in step with what really happened. Every write is pre-checked with the
// permission mirrors of the rules; a refusal (pre-check or backend) rolls the local change back to
// the remote state, and a local file the person wrote is kept as `<name> (nicht hochgeladen).<ext>`
// so nothing is lost.
//
// Error policy: `RemoteRefusedError` is handled here (refusal flow). Every other remote error —
// `RemoteUnavailableError` above all — propagates and stops the run, so nothing is decided on an
// outage. A failed local rename stops the run too (later actions assume it happened).
import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants, createReadStream, promises as fsp } from 'node:fs';
import path from 'node:path';

import {
  buildUploadedDocument,
  canAddToFolder,
  canArchiveDocument,
  canMoveDocument,
  canRemoveFromFolder,
  canSaveNewVersion,
  contentDocumentPath,
  getDocumentIndex,
  isDocumentAuthor,
  mayUploadIntoFolder,
  planUpload,
} from '@okr/content-document-util';
import { type BaseRecord, type LocalFile, PENDING_FOLDER_PREFIX, remoteFingerprint, type SyncAction, type SyncScope, type TreeEntry } from '@okr/content-file-sync-util';
import { canWriteFolderDirectly, getFolderIndex, inheritMembersMayUpload, isAlbumFolderNameRefused, newFolderModel } from '@okr/content-folder-util';
import type { DocumentModel, FolderModel, UserModel } from '@okr/shared-models';
import { getDeletePatch, hasRole, resolveMimeType } from '@okr/shared-util-core';

import { STABLE_MS } from '../local/debounce';
import { isIgnored } from '../local/ignore';
import { hashFile, type LocalAdapter, PathOutsideRootError } from '../local/local-adapter';
import { TrashFailedError } from '../local/macos';
import { DE } from '../i18n/de';
import { RemoteRefusedError, type RemoteAdapter, type WhoAmI } from '../remote/remote-adapter';
import { ensureInsideRoot, type RefusedFile } from './state-store';

/** A local rename failed: the actions after it assume it happened, so the run stops. */
export class StopRunError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'StopRunError';
  }
}

export interface ApplyEnv {
  tenantId: string;
  remote: RemoteAdapter;
  local: LocalAdapter;
  me: WhoAmI;
  user: UserModel;
  scope: SyncScope;
  /** Live folders and documents of this run; updated with this run's own writes. */
  folders: Map<string, FolderModel>;
  docs: Map<string, DocumentModel>;
  entries: TreeEntry[];
  /** The local scan, kept current through this run's renames, downloads and uploads. */
  scan: Map<string, LocalFile>;
  /** The working base (relPath → record), updated as actions succeed. */
  base: Map<string, BaseRecord>;
  refused: RefusedFile[];
  /** The album roots of the tenant's websites: folder names below them must be valid page addresses. */
  albumRoots: string[];
  /** Paths the scan could not read (or symlinks) and everything below them: present but unknown. */
  unknown(relPath: string): boolean;
  /** Paths written by this run (a fresh file has lost its read-only mark). */
  written: Set<string>;
  /** `yyyyMMdd` for new documents. */
  today: string;
  now(): number;
  /** Notifies once per key (cause + path). */
  notify(key: string, body: string): void;
  /** Whether the watcher reported a change at or below `dir` ('' = root) less than STABLE_MS ago. */
  recentlyTouched(dir: string): boolean;
  /** Called after each change of the base, so a long first run can be resumed. */
  checkpoint(): Promise<void>;
}

type Outcome = 'done' | 'skipped' | 'deferred' | { refused: 'right' | 'exists' | 'tooLarge' };

/** Longest version chain walked back when a file is deleted. */
const MAX_CHAIN = 50;

/** Storage takes files up to 100 MB (storage.rules `sizeOk()`); keep in sync with storage.rules. */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** `link` is not possible on this volume (no hard links, e.g. exFAT or some network shares). */
const NO_HARD_LINK = new Set(['EPERM', 'ENOTSUP', 'EXDEV', 'EOPNOTSUPP']);

/** A local error that concerns only the one item (its name, its place): skip it, the run goes on. */
const ITEM_ERRORS = new Set(['ENAMETOOLONG', 'ENOTDIR', 'EPERM', 'EACCES']);

function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

const REMOVALS = new Set<SyncAction['op']>(['archiveRemote', 'removeFromFolder', 'trashLocal', 'revertToVersion']);

/** Whether an action removes something (held back while the safety brake is on). */
export function isRemoval(a: SyncAction): boolean {
  return REMOVALS.has(a.op);
}

export class Applier {
  /** Folders created by this run: relPath → okey, and their models. */
  private readonly created = new Map<string, string>();
  private readonly createdModels = new Map<string, FolderModel>();
  private readonly groupAdmin = new Map<string, boolean>();
  private readonly movesDone = new Set<string>();
  /** Files still being written: their actions wait for a later run. */
  private readonly deferredPaths = new Set<string>();

  /** True when an action waited for a file that is still being written. */
  public get deferred(): boolean {
    return this.deferredPaths.size > 0;
  }

  public constructor(private readonly env: ApplyEnv) {}

  /** Applies `actions` in order (move + rename of one item together). */
  public async applyAll(actions: SyncAction[]): Promise<void> {
    for (const action of actions) {
      if (action.op === 'moveRemote' || action.op === 'renameRemote') {
        if (this.movesDone.has(action.okey)) continue;
        this.movesDone.add(action.okey);
        const move = actions.find((a): a is Extract<SyncAction, { op: 'moveRemote' }> => a.op === 'moveRemote' && a.okey === action.okey);
        const rename = actions.find((a): a is Extract<SyncAction, { op: 'renameRemote' }> => a.op === 'renameRemote' && a.okey === action.okey);
        await this.guarded(() => this.moveRename(action.okey, move, rename));
      } else {
        await this.guarded(() => this.apply(action));
      }
      await this.env.checkpoint();
    }
  }

  /** A path that would leave the tenant root is never acted on: skip that action, report it once. */
  private async guarded(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      if (!(error instanceof PathOutsideRootError)) throw error;
      this.env.notify(`unsafe|${error.relPath}`, DE.sync.unsafeName(error.relPath));
    }
  }

  public async apply(action: SyncAction): Promise<void> {
    switch (action.op) {
      case 'renameLocal': return this.renameLocal(action.from, action.to);
      case 'createFolder': return this.createFolder(action.relPath, action.parentKey);
      case 'download': return void (await this.download(action.entry, action.replace === true));
      case 'uploadNew': return this.uploadNew(action.relPath, action.folderKey);
      case 'uploadVersion': return this.uploadVersion(action.relPath, action.priorKey, action.folderKey);
      case 'uploadConflictCopy': return this.uploadConflictCopy(action.relPath, action.conflictName, action.folderKey);
      case 'revertToVersion': return this.revert(action.okey, action.archiveKeys, action.restoreFirst);
      case 'archiveRemote': return this.archive(action.okey);
      case 'removeFromFolder': return this.removeFromFolder(action.okey, action.folderKey);
      case 'trashLocal': return this.trashLocal(action.relPath, action.basePath);
      case 'moveRemote': return this.moveRename(action.okey, action, undefined);
      case 'renameRemote': return this.moveRename(action.okey, undefined, action);
    }
  }

  // ─── local helpers ──────────────────────────────────────────────────────────────────────

  private abs(relPath: string): string {
    return this.env.local.resolve(relPath);
  }

  private async exists(relPath: string): Promise<boolean> {
    try {
      await fsp.lstat(this.abs(relPath));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  private async tempFile(): Promise<string> {
    const temp = this.env.local.statePath(`tmp/${randomUUID()}`);
    // never recreates a vanished tenant root (RootMissingError stops the run)
    await ensureInsideRoot(this.rootAbs(), path.dirname(temp));
    return temp;
  }

  /** The absolute tenant root (the parent of `.file-sync/`). */
  private rootAbs(): string {
    return path.dirname(path.dirname(this.env.local.statePath('tmp')));
  }

  /**
   * Safe-save guard (Word, Excel …: the original is renamed away for a moment). The person's change
   * around `paths` is not settled yet when their directory (or, if gone, its nearest existing
   * ancestor) changed less than STABLE_MS ago, or the watcher reported a change below it.
   */
  private async unsettled(paths: string[]): Promise<boolean> {
    for (const dir of new Set(paths.map(parentOf))) {
      if (this.env.recentlyTouched(dir)) return true;
      for (let at = dir; ; at = parentOf(at)) {
        const st = await lstatOrUndefined(at ? this.abs(at) : this.rootAbs());
        if (st) {
          if (this.env.now() - st.mtimeMs < STABLE_MS) return true;
          break;
        }
        if (!at) break;
      }
    }
    return false;
  }

  /**
   * Right before a remote removal: the local copies at `paths` must still be absent and the change
   * settled. Unsettled → the action waits for a later run (deferred); a copy that is back → skipped.
   * Either way nothing is written and the base stays.
   */
  private async mayRemove(paths: string[]): Promise<boolean> {
    if (await this.unsettled(paths)) {
      for (const p of paths) this.deferredPaths.add(p);
      return false;
    }
    for (const p of paths) if (await this.exists(p)) return false;
    return true;
  }

  /** Moves the base records and scan entries at or below `from` to `to`. */
  private movePaths(from: string, to: string): void {
    const move = <T extends { relPath: string }>(map: Map<string, T>) => {
      for (const [key, value] of [...map]) {
        if (key !== from && !key.startsWith(from + '/')) continue;
        map.delete(key);
        const relPath = to + key.substring(from.length);
        map.set(relPath, { ...value, relPath });
      }
    };
    move(this.env.base);
    move(this.env.scan);
  }

  private dropPaths(at: string): void {
    for (const map of [this.env.base, this.env.scan] as Map<string, unknown>[]) {
      for (const key of [...map.keys()]) if (key === at || key.startsWith(at + '/')) map.delete(key);
    }
  }

  /** A rename that never replaces another item (a case-only rename on APFS is the same item). */
  private async renameNoClobber(from: string, to: string): Promise<void> {
    const absFrom = this.abs(from);
    const absTo = this.abs(to);
    await fsp.mkdir(path.dirname(absTo), { recursive: true });
    try {
      const [a, b] = await Promise.all([fsp.lstat(absFrom), fsp.lstat(absTo)]);
      if (a.ino !== b.ino || a.dev !== b.dev) throw new StopRunError(`rename target exists: ${to}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await fsp.rename(absFrom, absTo);
  }

  private async renameLocal(from: string, to: string): Promise<void> {
    try {
      await this.renameNoClobber(from, to);
    } catch (error) {
      throw error instanceof StopRunError ? error : new StopRunError(`rename ${from} → ${to} failed: ${(error as Error).message}`);
    }
    this.movePaths(from, to);
  }

  /** `<stem> (nicht hochgeladen)<ext>`, with ` (2)` … when that is taken. */
  private async asideName(relPath: string): Promise<string> {
    const dir = parentOf(relPath);
    const name = nameOf(relPath);
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.substring(0, dot), name.substring(dot)] : [name, ''];
    for (let n = 1; ; n++) {
      const candidate = joinPath(dir, `${stem} (nicht hochgeladen)${n > 1 ? ` (${n})` : ''}${ext}`);
      if (!(await this.exists(candidate))) return candidate;
    }
  }

  /**
   * The refusal flow: the local file moves aside as `(nicht hochgeladen)` (never uploaded again
   * while its content stays), the remote `restore` document comes back at `relPath`, one notice.
   */
  private async refuseLocal(relPath: string, body: string, restore?: { doc: DocumentModel; folderKey: string }): Promise<void> {
    const aside = await this.asideName(relPath);
    const hash = await hashFile(this.abs(relPath));
    await this.renameNoClobber(relPath, aside);
    this.env.refused.push({ relPath: aside, hash });
    this.env.base.delete(relPath);
    this.env.scan.delete(relPath);
    this.env.notify(`refused|${relPath}`, body);
    if (restore) await this.download({ relPath, okey: restore.doc.okey, folderKey: restore.folderKey, kind: 'file' }, false);
  }

  // ─── permissions ────────────────────────────────────────────────────────────────────────

  private canManageDocuments(): boolean {
    return hasRole('contentAdmin', this.env.user) || hasRole('privileged', this.env.user);
  }

  /**
   * May the person change a document's title (plain client write)? Mirrors the metadata branches of
   * `allow update` on `docs` in firestore.rules: content manager, the author, or the owner of its
   * first folder — never in a learning room. Keep in sync with firestore.rules.
   */
  private mayRenameDocument(doc: DocumentModel): boolean {
    if (this.canManageDocuments()) return true;
    const first = this.folder(doc.folderKeys?.[0] ?? '');
    if (!first || first.learningRoom === true) return false;
    return isDocumentAuthor(doc, this.env.user) || ((first.ownerKey ?? '') !== '' && first.ownerKey === this.env.me.personKey);
  }

  private folder(key: string): FolderModel | undefined {
    return key ? (this.env.folders.get(key) ?? this.createdModels.get(key)) : undefined;
  }

  /** A folder key of an action: `''` (root), a real key, or one this run created; undefined = not created. */
  private resolveKey(key: string): string | undefined {
    return key.startsWith(PENDING_FOLDER_PREFIX) ? this.created.get(key.substring(PENDING_FOLDER_PREFIX.length)) : key;
  }

  /** The local directory of a folder key ('' = root). */
  private dirOf(key: string): string | undefined {
    if (!key) return '';
    for (const [relPath, okey] of this.created) if (okey === key) return relPath;
    return this.env.entries.find((e) => e.kind === 'folder' && e.okey === key)?.relPath;
  }

  /** The member's group whose tree holds the item (its top-level folder), for group-admin routing. */
  private groupOf(okey: string, folderKey?: string): string | undefined {
    if (this.env.scope.kind !== 'member') return undefined;
    const entry = this.env.entries.find((e) => e.okey === okey && (folderKey === undefined || e.folderKey === folderKey))
      ?? this.env.entries.find((e) => e.okey === okey);
    if (!entry) return undefined;
    const top = entry.relPath.split('/')[0];
    const group = this.env.entries.find((e) => e.kind === 'folder' && e.relPath === top)?.okey;
    return group && this.env.scope.groupKeys.includes(group) ? group : undefined;
  }

  private async isGroupAdmin(groupKey: string | undefined): Promise<boolean> {
    if (!groupKey) return false;
    let known = this.groupAdmin.get(groupKey);
    if (known === undefined) {
      known = (await this.env.remote.readGroupAdmins(groupKey)).includes(this.env.me.personKey) && this.env.me.personKey !== '';
      this.groupAdmin.set(groupKey, known);
    }
    return known;
  }

  private outsideGroups(folderKey: string): boolean {
    return this.env.scope.kind === 'member' && folderKey === '';
  }

  // ─── downloads ──────────────────────────────────────────────────────────────────────────

  /**
   * Downloads to a temp file, verifies the hash, then renames into place. 'done' or 'skipped'. A
   * local error that concerns only this item (name too long, no permission, a file where a folder
   * should be) skips it with one notice; the run goes on.
   */
  private async download(entry: TreeEntry, replace: boolean): Promise<'done' | 'skipped'> {
    try {
      return await this.downloadItem(entry, replace);
    } catch (error) {
      if (!ITEM_ERRORS.has(codeOf(error) ?? '')) throw error;
      this.env.notify(`local|${entry.relPath}`, DE.sync.localWriteFailed(entry.relPath));
      return 'skipped';
    }
  }

  private async downloadItem(entry: TreeEntry, replace: boolean): Promise<'done' | 'skipped'> {
    const { relPath } = entry;
    if (entry.kind === 'folder') {
      const target = this.abs(relPath);
      const st = await fsp.lstat(target).catch(() => undefined);
      if (st && !st.isDirectory()) {
        this.env.notify(`blocked|${relPath}`, DE.sync.downloadBlocked(relPath));
        return 'skipped';
      }
      await fsp.mkdir(target, { recursive: true });
      const mtimeMs = (await fsp.stat(target)).mtimeMs;
      this.env.base.set(relPath, { relPath, okey: entry.okey, folderKey: entry.folderKey, remoteHash: '', localHash: '', localMtimeMs: mtimeMs });
      this.env.scan.set(relPath, { relPath, hash: '', mtimeMs, size: 0, isDir: true });
      return 'done';
    }
    const doc = this.env.docs.get(entry.okey);
    if (!doc) return 'skipped';
    const target = this.abs(relPath);
    const scanned = this.env.scan.get(relPath);
    const before = await lstatOrUndefined(target);
    if (before) {
      // never overwrite without `replace`, and never a file that changed since the scan
      if (!replace || !scanned || scanned.isDir || !before.isFile() || (await hashFile(target)) !== scanned.hash) {
        // (a conflict copy that waits for its file leaves the file in place: no notice for that)
        if (!replace && !this.deferredPaths.has(relPath)) this.env.notify(`blocked|${relPath}`, DE.sync.downloadBlocked(relPath));
        return 'skipped';
      }
    }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const temp = await this.tempFile();
    try {
      try {
        await this.env.remote.download(doc.fullPath, temp);
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        // one file Storage refuses (a stray fullPath) must not stop the round; during an App Check
        // outage the adapter throws RemoteUnavailableError instead, which still ends the round
        if (code === 'storage/unauthorized') {
          this.env.notify(`download|${relPath}`, DE.sync.downloadRefused(relPath));
          return 'skipped';
        }
        if (code !== 'storage/object-not-found') throw error;
        this.env.notify(`download|${relPath}`, DE.sync.downloadFailed(relPath));
        return 'skipped';
      }
      const hash = await hashFile(temp);
      if (doc.hash && hash !== doc.hash && !(LEGACY_MD5.test(doc.hash) && (await md5Base64(temp)) === doc.hash)) {
        this.env.notify(`download|${relPath}`, DE.sync.downloadFailed(relPath));
        return 'skipped';
      }
      if (before && scanned) {
        // a save during the transfer wins: look again right before the swap
        const now = await lstatOrUndefined(target);
        if (!now || !now.isFile() || now.mtimeMs !== before.mtimeMs || now.size !== before.size || (await hashFile(target)) !== scanned.hash) return 'skipped';
        await fsp.rename(temp, target);
      } else {
        // the path must still be free: placed exclusively, never over a file that appeared meanwhile
        try {
          await fsp.link(temp, target);
        } catch (error) {
          if (codeOf(error) === 'EEXIST') return 'skipped';
          if (!NO_HARD_LINK.has(codeOf(error) ?? '')) throw error;
          // a volume without hard links: an exclusive copy, never over a file that appeared meanwhile
          try {
            await fsp.copyFile(temp, target, fsConstants.COPYFILE_EXCL);
          } catch (copyError) {
            if (codeOf(copyError) === 'EEXIST') return 'skipped';
            throw copyError;
          }
        }
      }
      const st = await fsp.stat(target);
      this.env.base.set(relPath, { relPath, okey: entry.okey, folderKey: entry.folderKey, remoteHash: remoteFingerprint(doc), localHash: hash, localMtimeMs: st.mtimeMs });
      this.env.scan.set(relPath, { relPath, hash, mtimeMs: st.mtimeMs, size: st.size, isDir: false });
      this.env.written.add(relPath);
      return 'done';
    } finally {
      await fsp.rm(temp, { force: true });
    }
  }

  // ─── uploads ────────────────────────────────────────────────────────────────────────────

  /** Whether the scanned file has been left alone long enough to count as finished. */
  private isStable(relPath: string): boolean {
    const scanned = this.env.scan.get(relPath);
    if (scanned && this.env.now() - scanned.mtimeMs >= STABLE_MS) return true;
    this.deferredPaths.add(relPath);
    return false;
  }

  /**
   * Uploads the local file at `relPath` into `folderKey` (resolved), as a new version of `prior`
   * or as new content. Copies it to a temp file first and uploads exactly the bytes it hashed.
   */
  private async uploadFile(relPath: string, folderKey: string, prior?: DocumentModel): Promise<Outcome> {
    const scanned = this.env.scan.get(relPath);
    if (!scanned || scanned.isDir) return 'skipped';
    if (!this.isStable(relPath)) return 'deferred';
    // refused before a single byte is read: Storage would refuse it after the whole upload
    if (scanned.size > MAX_UPLOAD_BYTES) return { refused: 'tooLarge' };
    const folder = this.folder(folderKey);
    const temp = await this.tempFile();
    try {
      await fsp.copyFile(this.abs(relPath), temp);
      const hash = await hashFile(temp);
      if (hash !== scanned.hash) {
        this.deferredPaths.add(relPath);
        return 'deferred';
      }
      const existing = await this.env.remote.readDocument(hash);
      const record = (okey: string, remoteHash = okey) => this.env.base.set(relPath, { relPath, okey, folderKey, remoteHash, localHash: hash, localMtimeMs: scanned.mtimeMs });
      try {
        if (prior) {
          if (existing !== undefined) return { refused: 'exists' };
          if (!canSaveNewVersion(prior, folder, this.env.user)) return { refused: 'right' };
          await this.create(temp, relPath, hash, scanned.size, folderKey, prior);
          record(hash);
          return 'done';
        }
        const plan = planUpload(hash, existing, folderKey, this.env.tenantId);
        const doc = existing === 'unreadable' ? undefined : existing;
        switch (plan.op) {
          case 'refused':
            return { refused: 'right' };
          case 'none':
            // a synced path is refused like any other, so its base record goes with it: a kept base would
            // read as a local delete on every run once its document is back (phantom removal, brake)
            if (this.env.base.has(relPath)) return { refused: 'exists' };
            // kept like a refused file: not looked up again while its content stays
            this.env.refused.push({ relPath, hash });
            this.env.notify(`exists|${relPath}`, DE.sync.alreadyInFolder(relPath));
            return 'skipped';
          case 'addFolder': {
            if (!doc || !canAddToFolder(doc, folder, this.env.user)) return { refused: 'right' };
            const folderKeys = [...doc.folderKeys, folderKey];
            await this.patchDoc(doc, { folderKeys, index: getDocumentIndex({ ...doc, folderKeys }) });
            record(doc.okey, remoteFingerprint(doc));
            return 'done';
          }
          case 'restore': {
            const archivedFolders = (doc?.folderKeys ?? []).map((k) => this.folder(k)).filter((f): f is FolderModel => !!f);
            if (!doc || !canAddToFolder(doc, folder, this.env.user, archivedFolders)) return { refused: 'right' };
            const folderKeys = folderKey ? [folderKey] : [];
            await this.patchDoc(doc, { isArchived: false, folderKeys, index: getDocumentIndex({ ...doc, folderKeys }) });
            record(doc.okey, remoteFingerprint(doc));
            return 'done';
          }
          case 'create':
            if (!this.canManageDocuments() && !mayUploadIntoFolder(folder, this.env.user)) return { refused: 'right' };
            await this.create(temp, relPath, hash, scanned.size, folderKey);
            record(hash);
            return 'done';
        }
      } catch (error) {
        if (error instanceof RemoteRefusedError) return { refused: 'right' };
        throw error;
      }
    } finally {
      await fsp.rm(temp, { force: true });
    }
  }

  private async create(temp: string, relPath: string, hash: string, size: number, folderKey: string, prior?: DocumentModel): Promise<void> {
    const fileName = nameOf(relPath);
    const fullPath = contentDocumentPath(this.env.tenantId, hash, fileName);
    const mimeType = resolveMimeType(fileName, '');
    const { url } = await this.env.remote.upload(temp, fullPath, mimeType);
    // the rules let a member's version name exactly one folder; the others are added one by one after
    const manager = this.canManageDocuments();
    const folderKeys = prior ? (manager ? [...prior.folderKeys] : [folderKey]) : folderKey ? [folderKey] : [];
    const doc = buildUploadedDocument({
      tenantId: this.env.tenantId, fullPath, fileName, mimeType, size, hash, url, folderKeys,
      author: { personKey: this.env.me.personKey, firstName: this.env.me.firstName, lastName: this.env.me.lastName },
      prior, today: this.env.today,
    });
    doc.index = getDocumentIndex(doc);
    await this.env.remote.createDocument(doc);
    this.env.docs.set(doc.okey, doc);
    if (prior && !manager) {
      for (const key of prior.folderKeys.filter((k) => !doc.folderKeys.includes(k))) {
        const current = this.env.docs.get(doc.okey) ?? doc;
        if (!canAddToFolder(current, this.folder(key), this.env.user)) continue;
        const keys = [...current.folderKeys, key];
        try {
          await this.patchDoc(current, { folderKeys: keys, index: getDocumentIndex({ ...current, folderKeys: keys }) });
        } catch (error) {
          if (!(error instanceof RemoteRefusedError)) throw error;
        }
      }
    }
  }

  private async patchDoc(doc: DocumentModel, patch: Partial<DocumentModel>): Promise<void> {
    await this.env.remote.patchDocument(doc.okey, patch);
    this.env.docs.set(doc.okey, { ...doc, ...patch });
  }

  private async uploadNew(relPath: string, folderKey: string): Promise<void> {
    const key = this.resolveKey(folderKey);
    if (key === undefined) return;
    if (this.outsideGroups(key)) {
      this.env.notify(`outside|${relPath}`, DE.sync.outsideGroups(relPath));
      return;
    }
    const outcome = await this.uploadFile(relPath, key);
    if (typeof outcome === 'object') await this.refuseLocal(relPath, refusalText(outcome.refused, relPath));
  }

  private async uploadVersion(relPath: string, priorKey: string, folderKey: string): Promise<void> {
    const prior = this.env.docs.get(priorKey);
    if (!prior) return;
    const outcome = await this.uploadFile(relPath, folderKey, prior);
    if (typeof outcome === 'object') await this.refuseLocal(relPath, refusalText(outcome.refused, relPath), { doc: prior, folderKey });
  }

  private async uploadConflictCopy(relPath: string, conflictName: string, folderKey: string): Promise<void> {
    if (!this.isStable(relPath)) return;
    const copy = joinPath(parentOf(relPath), conflictName);
    if (await this.exists(copy)) return;
    await this.renameNoClobber(relPath, copy);
    this.movePaths(relPath, copy);
    this.env.base.delete(copy);
    const key = this.resolveKey(folderKey);
    if (key === undefined || this.outsideGroups(key)) return;
    const outcome = await this.uploadFile(copy, key);
    if (typeof outcome === 'object') await this.refuseLocal(copy, refusalText(outcome.refused, copy));
  }

  // ─── revert ─────────────────────────────────────────────────────────────────────────────

  private async revert(okey: string, archiveKeys: string[], restoreFirst: boolean): Promise<void> {
    const target = this.env.docs.get(okey) ?? (await this.readDoc(okey));
    const newer = archiveKeys.map((k) => this.env.docs.get(k));
    if (!target || newer.some((d) => !d)) return;
    const heads = newer as DocumentModel[];
    const fingerprint = remoteFingerprint(target);
    // the local copies that hold the older content (base still on the head)
    const records = [...this.env.base.values()].filter((b) => b.okey === heads[0].okey && this.env.scan.get(b.relPath)?.hash === fingerprint);
    if (records.length === 0 || !records.every((r) => this.isStable(r.relPath))) return;
    const foldersOf = (d: DocumentModel) => (d.folderKeys ?? []).map((k) => this.folder(k)).filter((f): f is FolderModel => !!f);
    const mayArchive = (d: DocumentModel) => canArchiveDocument(d, foldersOf(d), this.env.user) && Object.keys(getDeletePatch(d.tenants, this.env.tenantId)).length > 0;
    const refuseAll = async (head: DocumentModel) => {
      for (const r of records) await this.refuseLocal(r.relPath, DE.sync.notUploaded(r.relPath), { doc: head, folderKey: r.folderKey });
    };
    if (!heads.every(mayArchive) || (restoreFirst && !mayArchive({ ...target, isArchived: false }))) {
      await refuseAll(heads[0]);
      return;
    }
    try {
      if (restoreFirst) await this.patchDoc(target, { isArchived: false });
    } catch (error) {
      if (!(error instanceof RemoteRefusedError)) throw error;
      await refuseAll(heads[0]);
      return;
    }
    for (const head of heads) {
      try {
        await this.patchDoc(head, getDeletePatch(head.tenants, this.env.tenantId));
      } catch (error) {
        if (!(error instanceof RemoteRefusedError)) throw error;
        // stop here: `head` is the chain's head now; the next reconcile finds it as it is
        await refuseAll(head);
        return;
      }
    }
    for (const r of records) {
      const scanned = this.env.scan.get(r.relPath);
      this.env.base.set(r.relPath, { ...r, okey, remoteHash: fingerprint, localHash: scanned?.hash ?? r.localHash, localMtimeMs: scanned?.mtimeMs ?? r.localMtimeMs });
    }
  }

  private async readDoc(okey: string): Promise<DocumentModel | undefined> {
    const doc = await this.env.remote.readDocument(okey);
    return doc === 'unreadable' ? undefined : doc;
  }

  // ─── deletes ────────────────────────────────────────────────────────────────────────────

  /** Base records of `okey` (optionally in `folderKey`) whose local item is gone. */
  private goneRecords(okey: string, folderKey?: string): BaseRecord[] {
    return [...this.env.base.values()].filter((b) => b.okey === okey && (folderKey === undefined || b.folderKey === folderKey) && !this.env.scan.has(b.relPath));
  }

  /** A delete the person may not make: the deleted copies come back. */
  private async rollbackDelete(records: BaseRecord[], isFolder: boolean): Promise<void> {
    for (const r of records) {
      if (isFolder) {
        await this.download({ relPath: r.relPath, okey: r.okey, folderKey: r.folderKey, kind: 'folder' }, false);
      } else {
        await this.download({ relPath: r.relPath, okey: r.okey, folderKey: r.folderKey, kind: 'file' }, false);
      }
      this.env.notify(`delete|${r.relPath}`, DE.sync.deleteRolledBack(r.relPath));
    }
  }

  private async archive(okey: string): Promise<void> {
    const folder = this.env.folders.get(okey);
    if (folder) return this.archiveFolder(folder);
    const doc = this.env.docs.get(okey);
    if (!doc) return;
    const records = this.goneRecords(okey);
    if (!(await this.mayRemove(records.map((r) => r.relPath)))) return;
    // the whole chain goes (head first), or an older version would become the head and come back
    const { versions, keptElsewhere } = await this.olderLiveVersions(doc);
    const chain = [doc, ...versions];
    const ways: ('direct' | 'group')[] = [];
    for (const version of chain) {
      const patch = getDeletePatch(version.tenants, this.env.tenantId);
      if (Object.keys(patch).length === 0) return this.rollbackDelete(records, false);
      const foldersOf = (version.folderKeys ?? []).map((k) => this.folder(k)).filter((f): f is FolderModel => !!f);
      if (canArchiveDocument(version, foldersOf, this.env.user)) ways.push('direct');
      else if (await this.isGroupAdmin(this.groupOfFolder(version.folderKeys?.[0] ?? ''))) ways.push('group');
      else return this.rollbackDelete(records, false);
    }
    for (const [i, version] of chain.entries()) {
      try {
        if (ways[i] === 'direct') await this.patchDoc(version, getDeletePatch(version.tenants, this.env.tenantId));
        else await this.env.remote.groupAdminDelete(this.groupOfFolder(version.folderKeys?.[0] ?? '') as string, version.okey, 'document');
      } catch (error) {
        if (i > 0 && !(error instanceof RemoteRefusedError)) {
          // an outage part-way: the older versions stay, and one of them may come back
          const name = records[0]?.relPath ?? doc.title;
          this.env.notify(`partial|${okey}`, DE.sync.deletePartial(name));
        }
        if (!(error instanceof RemoteRefusedError)) throw error;
        if (i === 0) return this.rollbackDelete(records, false);
        // stopped mid-chain: `version` is the head now and comes back where the file was
        for (const r of records) {
          this.env.base.delete(r.relPath);
          await this.download({ relPath: r.relPath, okey: version.okey, folderKey: r.folderKey, kind: 'file' }, false);
          this.env.notify(`delete|${r.relPath}`, DE.sync.deleteRolledBack(r.relPath));
        }
        return;
      }
    }
    for (const r of records) this.env.base.delete(r.relPath);
    // an older version still shown in another folder stays, and is the version here again
    if (keptElsewhere) this.env.notify(`kept|${okey}`, DE.sync.olderVersionKept(records[0]?.relPath ?? doc.title));
  }

  /**
   * The not-archived older versions of `head`, newest first (archived links are walked through).
   * `priorVersionKey` is only a link anyone could set: the walk stops at the first version of
   * another tenant or another group (tree) than the head's, so a delete never reaches beyond it.
   * It also stops at a version that is still in a folder the head is not in: that folder still
   * shows it (a member's new version names only its own folder), so it is not archived for them;
   * `keptElsewhere` = it shares a folder with the head and becomes the version there again.
   */
  private async olderLiveVersions(head: DocumentModel): Promise<{ versions: DocumentModel[]; keptElsewhere: boolean }> {
    const headFolders = head.folderKeys ?? [];
    const versions: DocumentModel[] = [];
    const seen = new Set([head.okey]);
    const headGroup = this.groupOfFolder(head.folderKeys?.[0] ?? '');
    for (let key = head.priorVersionKey; key && !seen.has(key) && seen.size <= MAX_CHAIN;) {
      seen.add(key);
      const version = this.env.docs.get(key) ?? (await this.readDoc(key));
      if (!version || !(version.tenants ?? []).includes(this.env.tenantId)) break;
      if (version.isArchived !== true) {
        if (this.groupOfFolder(version.folderKeys?.[0] ?? '') !== headGroup) break;
        const folders = version.folderKeys ?? [];
        if (folders.some((k) => !headFolders.includes(k))) {
          return { versions, keptElsewhere: folders.some((k) => headFolders.includes(k)) };
        }
        versions.push(version);
      }
      key = version.priorVersionKey;
    }
    return { versions, keptElsewhere: false };
  }

  /**
   * The tree a folder belongs to: for a member the group whose top folder is an ancestor (by
   * `parents[0]`), for an admin the top-most ancestor. '' at the root; undefined if unknown.
   */
  private groupOfFolder(folderKey: string): string | undefined {
    if (!folderKey) return '';
    const groups = this.env.scope.kind === 'member' ? this.env.scope.groupKeys : undefined;
    let key = folderKey;
    for (let i = 0; i < MAX_CHAIN; i++) {
      if (groups?.includes(key)) return key;
      const folder = this.folder(key);
      if (!folder) return undefined;
      const parent = folder.parents?.[0];
      if (!parent || parent === key || !this.folder(parent)) return groups ? undefined : key;
      key = parent;
    }
    return undefined;
  }

  private async archiveFolder(folder: FolderModel): Promise<void> {
    const records = this.goneRecords(folder.okey);
    if (!(await this.mayRemove(records.map((r) => r.relPath)))) return;
    if (this.env.scope.kind === 'member' && this.env.scope.groupKeys.includes(folder.okey)) return this.rollbackDelete(records, true);
    const patch = getDeletePatch(folder.tenants, this.env.tenantId);
    const direct = Object.keys(patch).length > 0 && canWriteFolderDirectly(folder, this.env.user);
    const group = direct ? undefined : this.groupOf(folder.okey);
    try {
      if (direct) await this.env.remote.patchFolder(folder.okey, patch);
      else if (Object.keys(patch).length > 0 && (await this.isGroupAdmin(group))) await this.env.remote.groupAdminDelete(group as string, folder.okey, 'folder');
      else return this.rollbackDelete(records, true);
    } catch (error) {
      if (!(error instanceof RemoteRefusedError)) throw error;
      return this.rollbackDelete(records, true);
    }
    for (const r of records) this.env.base.delete(r.relPath);
  }

  private async removeFromFolder(okey: string, folderKey: string): Promise<void> {
    const doc = this.env.docs.get(okey);
    if (!doc) return;
    const records = this.goneRecords(okey, folderKey);
    if (!(await this.mayRemove(records.map((r) => r.relPath)))) return;
    const keys = doc.folderKeys ?? [];
    const nextFirst = keys[0] === folderKey ? this.folder(keys[1] ?? '') : undefined;
    if (!canRemoveFromFolder(doc, this.folder(folderKey), this.env.user, nextFirst)) return this.rollbackDelete(records, false);
    const folderKeys = keys.filter((k) => k !== folderKey);
    try {
      await this.patchDoc(doc, { folderKeys, index: getDocumentIndex({ ...doc, folderKeys }) });
    } catch (error) {
      if (!(error instanceof RemoteRefusedError)) throw error;
      return this.rollbackDelete(records, false);
    }
    for (const r of records) this.env.base.delete(r.relPath);
  }

  private async trashLocal(relPath: string, basePath: string): Promise<void> {
    const scanned = this.env.scan.get(relPath);
    if (!scanned) return;
    // a file edited since the scan is not trashed (the next reconcile sees the edit)
    if (!scanned.isDir && (await hashFile(this.abs(relPath)).catch(() => '')) !== scanned.hash) return;
    // a folder goes only when it holds exactly what the scan saw: nothing unknown, nothing new or changed
    if (scanned.isDir && !(await this.holdsOnlyScanned(relPath))) {
      this.env.notify(`trash|${relPath}`, DE.sync.trashKept(relPath));
      return;
    }
    try {
      await this.env.local.moveToTrash(relPath);
    } catch (error) {
      if (!(error instanceof TrashFailedError)) throw error;
      this.env.notify(`trash|${relPath}`, DE.sync.trashFailed(relPath));
      return;
    }
    this.dropPaths(relPath);
    this.dropPaths(basePath);
  }

  /** Re-reads the directory right before it goes to the Trash (never follows a symlink). */
  private async holdsOnlyScanned(dir: string): Promise<boolean> {
    if (this.env.unknown(dir)) return false;
    let names: string[];
    try {
      names = await fsp.readdir(this.abs(dir));
    } catch {
      return false;
    }
    for (const name of names) {
      const relPath = joinPath(dir, name);
      if (isIgnored(relPath)) continue;
      const scanned = this.env.scan.get(relPath);
      if (!scanned || this.env.unknown(relPath)) return false;
      let st;
      try {
        st = await fsp.lstat(this.abs(relPath));
      } catch {
        return false;
      }
      if (st.isSymbolicLink() || st.isDirectory() !== scanned.isDir) return false;
      if (st.isDirectory()) {
        if (!(await this.holdsOnlyScanned(relPath))) return false;
      } else if ((await hashFile(this.abs(relPath)).catch(() => '')) !== scanned.hash) {
        return false;
      }
    }
    return true;
  }

  // ─── folders, moves and renames ─────────────────────────────────────────────────────────

  private async createFolder(relPath: string, parentKey: string): Promise<void> {
    const parent = this.resolveKey(parentKey);
    if (parent === undefined) return;
    if (this.outsideGroups(parent)) {
      this.env.notify(`outside|${relPath}`, DE.sync.outsideGroups(relPath));
      return;
    }
    if (this.albumNameRefused(nameOf(relPath), parent ? [parent] : [])) {
      this.env.refused.push({ relPath, hash: '' });
      this.env.notify(`album|${relPath}`, DE.sync.albumName(relPath));
      return;
    }
    const parentFolder = this.folder(parent);
    const model = newFolderModel(this.env.tenantId, nameOf(relPath), parent ? [parent] : [], this.env.me.personKey, inheritMembersMayUpload(parentFolder));
    model.okey = '';
    model.index = getFolderIndex(model);
    let okey: string;
    try {
      okey = await this.env.remote.createFolder(model);
    } catch (error) {
      if (!(error instanceof RemoteRefusedError)) throw error;
      this.env.refused.push({ relPath, hash: '' });
      this.env.notify(`folder|${relPath}`, DE.sync.folderRefused(relPath));
      return;
    }
    this.created.set(relPath, okey);
    this.createdModels.set(okey, { ...model, okey });
    const mtimeMs = this.env.scan.get(relPath)?.mtimeMs ?? 0;
    this.env.base.set(relPath, { relPath, okey, folderKey: parent, remoteHash: '', localHash: '', localMtimeMs: mtimeMs });
  }

  /**
   * A local move and/or rename of one item. The new local path follows from the target folder and
   * the new name; on a refusal the item goes back to where the remote still has it.
   */
  private async moveRename(okey: string, move?: Extract<SyncAction, { op: 'moveRemote' }>, rename?: Extract<SyncAction, { op: 'renameRemote' }>): Promise<void> {
    const isFolder = this.env.folders.has(okey);
    const record = isFolder
      ? [...this.env.base.values()].find((b) => b.okey === okey)
      : this.goneRecords(okey, move?.from)[0];
    if (!record) return;
    const toKey = move ? this.resolveKey(move.to) : record.folderKey;
    if (toKey === undefined) return;
    const dir = this.dirOf(toKey);
    if (dir === undefined) return;
    const newPath = joinPath(dir, rename?.newName ?? nameOf(record.relPath));
    const found = this.env.scan.get(newPath);
    if (!found || found.isDir !== isFolder || (!isFolder && found.hash !== record.localHash)) return;
    // safe-save guard: the source must still be gone and the target still there with that content
    if (await this.unsettled([record.relPath, newPath])) {
      this.deferredPaths.add(newPath);
      return;
    }
    if (await this.exists(record.relPath)) return;
    const now = await lstatOrUndefined(this.abs(newPath));
    if (!now || now.isSymbolicLink() || now.isDirectory() !== isFolder) return;
    if (!isFolder && (await hashFile(this.abs(newPath)).catch(() => '')) !== record.localHash) return;

    let placed = record.relPath; // where the remote has the item after the writes that succeeded
    let placedKey = record.folderKey;
    const refuse = async (message = DE.sync.moveRolledBack(newPath)): Promise<void> => {
      this.env.notify(`move|${newPath}`, message);
      if (placed === newPath) return;
      if (!(await this.exists(placed))) {
        await this.renameNoClobber(newPath, placed);
        this.movePaths(newPath, placed);
      } else if (!isFolder) {
        // the original place is taken: keep the moved file aside, the remote copy belongs where it was
        await this.refuseLocal(newPath, DE.sync.moveRolledBack(newPath));
        await this.download({ relPath: placed, okey, folderKey: placedKey, kind: 'file' }, false);
      }
    };
    if (isFolder) {
      const folder = this.env.folders.get(okey);
      const parents = move ? (toKey ? [toKey] : []) : folder?.parents;
      if (folder && this.albumNameRefused(rename?.newName ?? folder.name, parents)) return refuse(DE.sync.albumName(newPath));
    }
    try {
      if (move) {
        if (this.outsideGroups(toKey) || !(await this.moveRemote(okey, isFolder, move.from, toKey))) return refuse();
        placed = joinPath(dir, nameOf(record.relPath));
        placedKey = toKey;
        this.rebase(record.relPath, placed, toKey);
      }
      if (rename) {
        if (!(await this.renameRemote(okey, isFolder, rename.newName))) return refuse();
        this.rebase(placed, newPath, toKey);
        placed = newPath;
      }
    } catch (error) {
      if (!(error instanceof RemoteRefusedError)) throw error;
      return refuse();
    }
  }

  /** A folder with this name and these parents would lie in a website album with a name that is no page address. */
  private albumNameRefused(name: string, parents: readonly string[] | undefined): boolean {
    return isAlbumFolderNameRefused(name, parents, this.env.albumRoots, (key) => this.folder(key));
  }

  /** The base follows a successful remote move/rename (records below a folder too). */
  private rebase(from: string, to: string, folderKey: string): void {
    const base = this.env.base;
    for (const [key, value] of [...base]) {
      if (key !== from && !key.startsWith(from + '/')) continue;
      base.delete(key);
      const relPath = to + key.substring(from.length);
      base.set(relPath, key === from ? { ...value, relPath, folderKey } : { ...value, relPath });
    }
  }

  /** false = the pre-check refuses it (nothing written). */
  private async moveRemote(okey: string, isFolder: boolean, from: string, to: string): Promise<boolean> {
    if (isFolder) {
      const folder = this.env.folders.get(okey);
      if (!folder || !canWriteFolderDirectly(folder, this.env.user)) return false;
      // a folder sits under `parents[0]` only: the new parent takes that place, also when the first one
      // is a leftover key of a folder that is gone (the folder showed at the root, `from` is '')
      const others = (folder.parents ?? []).slice(1).filter((p) => p !== from && p !== to);
      const parents = to ? [to, ...others] : [];
      await this.env.remote.patchFolder(okey, { parents });
      this.env.folders.set(okey, { ...folder, parents });
      return true;
    }
    const doc = this.env.docs.get(okey);
    if (!doc) return false;
    const keys = doc.folderKeys ?? [];
    const nextFirst = keys[0] === from ? this.folder(keys[1] ?? '') : undefined;
    if (!canMoveDocument(doc, this.folder(from), this.folder(to), this.env.user, nextFirst)) return false;
    const folderKeys = [...keys.filter((k) => k !== from), ...(to ? [to] : [])];
    await this.patchDoc(doc, { folderKeys, index: getDocumentIndex({ ...doc, folderKeys }) });
    return true;
  }

  private async renameRemote(okey: string, isFolder: boolean, newName: string): Promise<boolean> {
    if (isFolder) {
      const folder = this.env.folders.get(okey);
      if (!folder) return false;
      if (canWriteFolderDirectly(folder, this.env.user)) {
        const patch: Partial<FolderModel> = { name: newName, ...((folder.title ?? '').trim() ? { title: newName } : {}) };
        patch.index = getFolderIndex({ ...folder, ...patch } as FolderModel);
        await this.env.remote.patchFolder(okey, patch);
        this.env.folders.set(okey, { ...folder, ...patch });
        return true;
      }
      const group = this.groupOf(okey);
      if (!(await this.isGroupAdmin(group))) return false;
      await this.env.remote.groupAdminRenameFolder(group as string, okey, newName);
      return true;
    }
    const doc = this.env.docs.get(okey);
    if (!doc || !this.mayRenameDocument(doc)) return false;
    const original = nameOf(doc.fullPath ?? '');
    const dot = original.lastIndexOf('.');
    const ext = dot > 0 ? original.substring(dot) : '';
    const title = ext && newName.toLowerCase().endsWith(ext.toLowerCase()) ? newName.substring(0, newName.length - ext.length) : newName;
    await this.patchDoc(doc, { title, index: getDocumentIndex({ ...doc, title }) });
    return true;
  }
}

/**
 * Storage's MD5 in base64 (22 characters + `==`): older documents keep it as `hash`, current ones a
 * SHA-256 (hex) — first real run against scs, 2026-12-02. A download matches either.
 */
const LEGACY_MD5 = /^[A-Za-z0-9+/]{22}==$/;

async function md5Base64(file: string): Promise<string> {
  const md5 = createHash('md5');
  for await (const chunk of createReadStream(file)) md5.update(chunk as Buffer);
  return md5.digest('base64');
}

// ─── path helpers ─────────────────────────────────────────────────────────────────────────

/** The notice for a refused upload. */
function refusalText(reason: 'right' | 'exists' | 'tooLarge', relPath: string): string {
  if (reason === 'exists') return DE.sync.alreadyExists(relPath);
  if (reason === 'tooLarge') return DE.sync.tooLarge(relPath);
  return DE.sync.notUploaded(relPath);
}

async function lstatOrUndefined(abs: string) {
  try {
    return await fsp.lstat(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export function parentOf(relPath: string): string {
  const i = relPath.lastIndexOf('/');
  return i < 0 ? '' : relPath.substring(0, i);
}

export function nameOf(relPath: string): string {
  return relPath.substring(relPath.lastIndexOf('/') + 1);
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}
