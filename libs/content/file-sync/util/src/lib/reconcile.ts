import { DocumentModel } from '@okr/shared-models';

import { TreeEntry } from './sync.types';

/**
 * What the last successful sync saw for one local path (folders and file copies). For a folder,
 * `remoteHash` and `localHash` are `''`. `folderKey` is the folder the item sits in (`''` at the root).
 */
export interface BaseRecord {
  relPath: string;
  okey: string;
  folderKey: string;
  /** `remoteFingerprint` of the chain head at that time. */
  remoteHash: string;
  /** SHA-256 of the local file at that time. */
  localHash: string;
  localMtimeMs: number;
}

/** One item of the local scan below `<root>/<tenantId>`. */
export interface LocalFile {
  relPath: string;
  hash: string;
  mtimeMs: number;
  size: number;
  isDir: boolean;
  /** Inode number at scan time (lets the next scan reuse an unchanged file's hash). */
  ino?: number;
}

/** An older version of a chain (not the head). */
export interface OlderVersion {
  okey: string;
  /** `remoteFingerprint` of that version. */
  hash: string;
  archived: boolean;
}

export interface ReconcileContext {
  /** First name of the signed-in person, for conflict copy names. */
  firstName: string;
  /** `yyyy-mm-dd`. */
  today: string;
  /** chain-head okey → its older versions, newest first. */
  olderVersions: Map<string, OlderVersion[]>;
  /**
   * document okey → length of its full `folderKeys` (including folders outside this person's tree).
   * A doc missing here falls back to the number of its copies in the tree.
   */
  folderCount: Map<string, number>;
}


/**
 * - `download`: write the remote item at `entry.relPath`. A file already there is overwritten only
 *   when `replace` is true; without it the engine must find the path free (and treat a file there as
 *   an error, never overwrite it).
 * - `uploadConflictCopy`: the engine renames the local file at `relPath` to `conflictName` (same
 *   directory) and uploads it as a new chain; the `download` that always accompanies it restores the
 *   remote head at `relPath`.
 * - `revertToVersion`: archive `archiveKeys` (head first), restoring `okey` first when `restoreFirst`.
 * - `trashLocal`: `relPath` is where the item is when the action runs (after this run's renames);
 *   `basePath` is its path in the base, which `applyBrake` weights by.
 * - `renameLocal`: applied in the order given; a target is always free when its rename runs (an item
 *   in the way is first moved aside by an earlier `renameLocal`).
 * - `folderKey` / `parentKey` / `moveRemote.to` may be `PENDING_FOLDER_PREFIX + relPath` for a folder
 *   created by a `createFolder` of the same run.
 */
export type SyncAction =
  | { op: 'download'; entry: TreeEntry; replace?: true }
  | { op: 'uploadNew'; relPath: string; folderKey: string }
  | { op: 'uploadVersion'; relPath: string; priorKey: string; folderKey: string }
  | { op: 'uploadConflictCopy'; relPath: string; conflictName: string; folderKey: string }
  | { op: 'revertToVersion'; okey: string; archiveKeys: string[]; restoreFirst: boolean }
  | { op: 'archiveRemote'; okey: string }
  | { op: 'removeFromFolder'; okey: string; folderKey: string }
  | { op: 'moveRemote'; okey: string; from: string; to: string }
  | { op: 'renameRemote'; okey: string; kind: 'file' | 'folder'; newName: string }
  | { op: 'createFolder'; relPath: string; parentKey: string }
  | { op: 'trashLocal'; relPath: string; basePath: string }
  | { op: 'renameLocal'; from: string; to: string };

export interface ReconcileResult {
  /** Sorted by `ACTION_ORDER`, then by path (or okey); `renameLocal` keeps its required order. */
  actions: SyncAction[];
  /** Local paths that are absolute or have an empty, `.` or `..` segment: skipped, never acted on. */
  rejected: string[];
  /** Paths that are a file on one side and a folder on the other, both without base: left alone. */
  conflicts: string[];
}

/** Marks a base path whose local item is gone and whose path a rename takes over (never a real path). */
const GONE_PREFIX = '\u0000gone/';

/** Prefix of a folder key that stands for a folder this run creates (`new:<relPath>`). */
export const PENDING_FOLDER_PREFIX = 'new:';

/** The order the engine applies the actions in (a conflict copy is taken before the download overwrites it). */
export const ACTION_ORDER: SyncAction['op'][] = [
  'createFolder', 'renameLocal', 'uploadConflictCopy', 'uploadNew', 'uploadVersion', 'revertToVersion', 'download',
  'moveRemote', 'renameRemote', 'removeFromFolder', 'archiveRemote', 'trashLocal',
];

/** A sync never removes more than this many tracked items in one run without asking … */
export const BRAKE_MAX_REMOVALS = 20;
/** … nor more than this share (in %) of the tracked items. */
export const BRAKE_MAX_PERCENT = 10;

/**
 * What a document's content is compared by: its `hash`, or for a legacy document without one,
 * okey + size + last update.
 */
export function remoteFingerprint(doc: Pick<DocumentModel, 'okey' | 'hash' | 'size' | 'dateOfDocLastUpdate'>): string {
  return doc.hash || `legacy:${doc.okey}:${doc.size}:${doc.dateOfDocLastUpdate}`;
}

/**
 * `Budget.xlsx` → `Budget (Konflikt Anna 2026-12-01).xlsx` (spec §5.11); when that name is in
 * `taken` (compared case-insensitively, as on macOS), ` (2)`, ` (3)` … goes before the extension.
 */
export function conflictName(name: string, firstName: string, today: string, taken: ReadonlySet<string> = new Set()): string {
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.substring(0, dot), name.substring(dot)] : [name, ''];
  const base = `${stem} (Konflikt ${firstName} ${today})`;
  const lower = new Set([...taken].map(t => t.toLowerCase()));
  let candidate = base + ext;
  for (let n = 2; lower.has(candidate.toLowerCase()); n++) candidate = `${base} (${n})${ext}`;
  return candidate;
}

/**
 * Three-way reconcile of the remote tree, the local scan and the base of the last sync (spec §5.6–5.8,
 * §5.11). Pure: returns what to do, applies nothing.
 *
 * Steps: (1) folders, top-down — a folder renamed or moved on either side rewrites the paths below it,
 * so its files compare in place; a folder replaced remotely by a new one of the same name is adopted;
 * (2) file copies with a base, matched to the remote copy in the same folder by chain (head or older
 * version), or adopting a new remote file at the same path; (3) local items without a base (new, or
 * the target of a move/rename); (4) remote items nobody matched (download); (5) a deleted folder that
 * still has something to keep is recreated instead, and nothing kept is trashed.
 *
 * Local renames go through `moveLocal`: an item in the way is first moved aside to a free conflict
 * name (it is then uploaded as new, or renamed on by its own rule — this also breaks swaps and cycles).
 * Actions refer to the local items, so their paths are read only at the end, after every rename.
 * @param remoteHashes document okey → `remoteFingerprint`
 */
export function reconcile(remoteIn: TreeEntry[], remoteHashes: Map<string, string>, localIn: LocalFile[], baseIn: BaseRecord[], ctx: ReconcileContext): ReconcileResult {
  const rejected = localIn.map(l => l.relPath).filter(p => !isSafeRelPath(p)).sort(byString);
  // working copies: renames rewrite relPath in place
  const remote = remoteIn.map(e => ({ ...e })).sort((a, b) => byString(a.relPath, b.relPath));
  const local = localIn.filter(l => isSafeRelPath(l.relPath)).map(l => ({ ...l })).sort((a, b) => byString(a.relPath, b.relPath));
  const base = baseIn.map(b => ({ ...b }));
  const basePath = new Map(base.map(b => [b, b.relPath])); // working copy → path in the base (before any rewrite)
  base.sort((a, b) => byString(a.relPath, b.relPath));

  const out: (() => SyncAction)[] = []; // resolved at the end, when every local path is final
  const emit = (a: SyncAction) => out.push(() => a);
  const matchedRemote = new Set<TreeEntry>();
  const matchedLocal = new Set<LocalFile>();
  const claimed = new Set<string>(); // paths this run gives to an item (aside and conflict names)
  const hashOf = (r: TreeEntry) => remoteHashes.get(r.okey) ?? '';

  let localIndex: Map<string, LocalFile> | undefined;
  const localAt = (path: string) => (localIndex ??= new Map(local.map(l => [l.relPath, l]))).get(path);
  const remoteAt = (path: string) => remote.find(e => e.relPath === path);
  const folderKeyOfDir = (dir: string): string => {
    if (!dir) return '';
    const folder = remote.find(e => e.kind === 'folder' && e.relPath === dir);
    return folder ? folder.okey : PENDING_FOLDER_PREFIX + dir;
  };
  const freeConflictPath = (path: string): string => {
    const dir = parentOf(path);
    const taken = new Set([...local.map(l => l.relPath), ...remote.map(e => e.relPath), ...claimed].filter(p => parentOf(p) === dir).map(nameOf));
    const free = joinPath(dir, conflictName(nameOf(path), ctx.firstName, ctx.today, taken));
    claimed.add(free);
    return free;
  };
  /** Moves a local item at `path` (if any) aside to a free conflict name, so `path` is free. */
  const clearPath = (path: string): void => {
    if (!localAt(path)) return;
    const aside = freeConflictPath(path);
    emit({ op: 'renameLocal', from: path, to: aside });
    rewritePrefix([...local, ...base], path, aside);
    localIndex = undefined;
  };
  /** Renames a local item (and what is below it); an item in the way moves aside first. */
  const moveLocal = (from: string, to: string): void => {
    clearPath(to);
    // base records still at the target belong to items already gone locally: keep them from matching
    for (const x of base) if (x.relPath === to || isInside(x.relPath, to)) x.relPath = GONE_PREFIX + x.relPath;
    emit({ op: 'renameLocal', from, to });
    rewritePrefix([...local, ...base], from, to);
    localIndex = undefined;
  };
  const conflict = (l: LocalFile, r: TreeEntry, folderKey: string): void => {
    const name = nameOf(freeConflictPath(l.relPath));
    out.push(() => ({ op: 'uploadConflictCopy', relPath: l.relPath, conflictName: name, folderKey }));
    emit({ op: 'download', entry: r });
  };

  // (1) folders, parents first
  const isFolder = (b: BaseRecord) => remote.some(e => e.kind === 'folder' && e.okey === b.okey) || localAt(b.relPath)?.isDir === true;
  const folderBases = base.filter(isFolder).sort((a, b) => depth(a.relPath) - depth(b.relPath) || byString(a.relPath, b.relPath));
  const fileBases = base.filter(b => !isFolder(b));
  const baseOkeys = new Set(base.map(b => b.okey));
  const alias = new Map<string, string>(); // folder replaced remotely → the adopted new folder
  const archivedFolders: { paths: string[]; okey: string; entry: TreeEntry }[] = [];
  const trashedDirs: { l: LocalFile; b: BaseRecord }[] = [];

  for (const b of folderBases) {
    const r = remote.find(e => e.kind === 'folder' && e.okey === b.okey);
    const l = localAt(b.relPath);
    const localDir = l?.isDir ? l : undefined;
    if (localDir) matchedLocal.add(localDir);
    if (r) matchedRemote.add(r);

    if (r && localDir) {
      if (r.relPath !== localDir.relPath) moveLocal(localDir.relPath, r.relPath);
    } else if (r) {
      const moved = findMovedFolder(b, local, base, remote, matchedLocal);
      if (moved) {
        matchedLocal.add(moved);
        const oldRemotePath = r.relPath;
        rewritePrefix(base, b.relPath, moved.relPath);
        rewritePrefix(remote, oldRemotePath, moved.relPath);
        const to = folderKeyOfDir(parentOf(moved.relPath));
        if (parentOf(oldRemotePath) !== parentOf(moved.relPath)) emit({ op: 'moveRemote', okey: b.okey, from: b.folderKey, to });
        if (nameOf(oldRemotePath) !== nameOf(moved.relPath)) emit({ op: 'renameRemote', okey: b.okey, kind: 'folder', newName: nameOf(moved.relPath) });
      } else {
        archivedFolders.push({ paths: [b.relPath, r.relPath], okey: b.okey, entry: r });
      }
    } else if (localDir) {
      const successor = remote.find(e => e.kind === 'folder' && e.relPath === localDir.relPath && !matchedRemote.has(e) && !baseOkeys.has(e.okey));
      if (successor) {
        matchedRemote.add(successor);
        alias.set(b.okey, successor.okey);
      } else {
        trashedDirs.push({ l: localDir, b });
      }
    }
  }

  // (2) file copies with a base
  const folderOf = (b: BaseRecord) => alias.get(b.folderKey) ?? b.folderKey;
  const chain = new Map<string, TreeEntry>(); // `${folderKey}|${okey of any version}` → remote copy
  for (const e of remote.filter(x => x.kind === 'file')) {
    for (const key of [e.okey, ...(ctx.olderVersions.get(e.okey) ?? []).map(v => v.okey)]) chain.set(`${e.folderKey}|${key}`, e);
  }
  const basedRemote = new Set(fileBases.map(b => chain.get(`${folderOf(b)}|${b.okey}`)).filter((e): e is TreeEntry => !!e));
  const trashedFiles: { l: LocalFile; b: BaseRecord }[] = [];
  const missing: { b: BaseRecord; r: TreeEntry; remoteChanged: boolean }[] = [];
  const newVersionOf = new Set<string>(); // heads that already get a new version (or revert) this run

  for (const b of fileBases) {
    const folderKey = folderOf(b);
    const r = chain.get(`${folderKey}|${b.okey}`);
    const found = localAt(b.relPath);
    const l = found && !found.isDir ? found : undefined;
    if (r) matchedRemote.add(r);
    if (l) matchedLocal.add(l);

    if (!r) {
      if (!l) continue;
      // the doc is gone here; a different remote file without base at the same path takes its place
      const successor = remoteAt(l.relPath);
      if (successor?.kind === 'file' && !matchedRemote.has(successor) && !basedRemote.has(successor)) {
        matchedRemote.add(successor);
        if (l.hash === b.localHash) emit({ op: 'download', entry: successor, replace: true });
        else if (l.hash !== hashOf(successor)) conflict(l, successor, successor.folderKey);
      } else if (l.hash === b.localHash) {
        trashedFiles.push({ l, b });
      } else {
        out.push(() => ({ op: 'uploadNew', relPath: l.relPath, folderKey: folderKeyOfDir(parentOf(l.relPath)) }));
      }
      continue;
    }
    const remoteHash = hashOf(r);
    const remoteChanged = r.okey !== b.okey || remoteHash !== b.remoteHash;
    if (!l) {
      missing.push({ b, r, remoteChanged });
      continue;
    }
    if (r.relPath !== l.relPath) moveLocal(l.relPath, r.relPath);
    if (l.hash === b.localHash) {
      if (remoteChanged) emit({ op: 'download', entry: r, replace: true });
      continue;
    }
    if (l.hash === remoteHash) continue; // both sides already hold the same content
    if (remoteChanged || newVersionOf.has(r.okey)) {
      conflict(l, r, r.folderKey);
      continue;
    }
    newVersionOf.add(r.okey);
    const older = ctx.olderVersions.get(r.okey) ?? [];
    const at = older.findIndex(v => v.hash === l.hash);
    if (at >= 0) {
      emit({ op: 'revertToVersion', okey: older[at].okey, archiveKeys: [r.okey, ...older.slice(0, at).map(v => v.okey)], restoreFirst: older[at].archived });
    } else {
      out.push(() => ({ op: 'uploadVersion', relPath: l.relPath, priorKey: r.okey, folderKey: r.folderKey }));
    }
  }

  // (2b) copies gone locally: moved/renamed (the one new non-empty file with that content), else removed
  const freshByHash = new Map<string, LocalFile[]>();
  for (const l of local.filter(x => !x.isDir && !matchedLocal.has(x))) freshByHash.set(l.hash, [...(freshByHash.get(l.hash) ?? []), l]);
  const removedFrom = new Map<string, string[]>(); // head okey → folder keys of the removed copies
  for (const { b, r, remoteChanged } of missing) {
    if (remoteChanged) {
      clearPath(r.relPath); // a new local item where the edited doc lands moves aside (and is uploaded from there)
      emit({ op: 'download', entry: r });
      continue;
    }
    const candidates = freshByHash.get(b.localHash) ?? [];
    const target = candidates.length === 1 && candidates[0].size > 0 && !matchedLocal.has(candidates[0]) ? candidates[0] : undefined;
    if (target) {
      matchedLocal.add(target);
      const to = folderKeyOfDir(parentOf(target.relPath));
      if (to !== r.folderKey) emit({ op: 'moveRemote', okey: r.okey, from: r.folderKey, to });
      if (nameOf(target.relPath) !== nameOf(r.relPath)) emit({ op: 'renameRemote', okey: r.okey, kind: 'file', newName: nameOf(target.relPath) });
      continue;
    }
    removedFrom.set(r.okey, [...(removedFrom.get(r.okey) ?? []), r.folderKey]);
  }
  for (const [okey, folderKeys] of removedFrom) {
    const folders = ctx.folderCount.get(okey) ?? remote.filter(e => e.kind === 'file' && e.okey === okey).length;
    if (folderKeys.length >= folders) emit({ op: 'archiveRemote', okey });
    else for (const folderKey of folderKeys) emit({ op: 'removeFromFolder', okey, folderKey });
  }

  // (3) local items without a base
  const conflicts: string[] = [];
  const inConflict = (path: string) => conflicts.some(c => path === c || isInside(path, c));
  for (const l of local.filter(x => !matchedLocal.has(x)).sort((a, b) => byString(a.relPath, b.relPath))) {
    if (inConflict(l.relPath)) continue;
    const r = remoteAt(l.relPath);
    const free = r && !matchedRemote.has(r) ? r : undefined;
    if (free) matchedRemote.add(free);
    if (free && (free.kind === 'folder') !== l.isDir) {
      conflicts.push(l.relPath);
    } else if (l.isDir) {
      if (!free) out.push(() => ({ op: 'createFolder', relPath: l.relPath, parentKey: folderKeyOfDir(parentOf(l.relPath)) }));
    } else if (!free) {
      out.push(() => ({ op: 'uploadNew', relPath: l.relPath, folderKey: folderKeyOfDir(parentOf(l.relPath)) }));
    } else if (l.hash !== hashOf(free)) {
      conflict(l, free, free.folderKey);
    }
  }

  // (4) remote items nobody matched
  for (const r of remote.filter(e => !matchedRemote.has(e) && !inConflict(e.relPath))) emit({ op: 'download', entry: r });

  // (5) a deleted folder keeps living while anything inside it is kept, downloaded or uploaded; nothing kept is trashed
  const actions = out.map(resolve => resolve());
  const kept = new Set(actions.flatMap(keptPath));
  const holdsKept = (dir: string) => [...kept].some(p => isInside(p, dir));
  for (const f of archivedFolders) {
    actions.push(f.paths.some(holdsKept) ? { op: 'download', entry: f.entry } : { op: 'archiveRemote', okey: f.okey });
  }
  const trashed: string[] = [];
  for (const { l, b } of [...trashedDirs].sort((x, y) => byString(x.l.relPath, y.l.relPath))) {
    const dir = l.relPath;
    if (holdsKept(dir)) {
      actions.push({ op: 'createFolder', relPath: dir, parentKey: folderKeyOfDir(parentOf(dir)) });
    } else if (!kept.has(dir) && !trashed.some(t => isInside(dir, t))) {
      trashed.push(dir);
      actions.push({ op: 'trashLocal', relPath: dir, basePath: basePath.get(b) ?? dir });
    }
  }
  for (const { l, b } of trashedFiles) {
    const file = l.relPath;
    if (!kept.has(file) && !trashed.some(t => isInside(file, t))) actions.push({ op: 'trashLocal', relPath: file, basePath: basePath.get(b) ?? file });
  }

  const position = new Map(actions.map((a, i) => [a, i]));
  const byOrder = (a: SyncAction, b: SyncAction) =>
    ACTION_ORDER.indexOf(a.op) - ACTION_ORDER.indexOf(b.op)
    || (a.op === 'renameLocal' ? (position.get(a) ?? 0) - (position.get(b) ?? 0) : 0)
    || byString(sortKey(a), sortKey(b)) || byString(JSON.stringify(a), JSON.stringify(b));
  return { actions: actions.sort(byOrder), rejected, conflicts: conflicts.sort(byString) };
}

/**
 * Holds back every removal (`archiveRemote`, `removeFromFolder`, `trashLocal`, `revertToVersion`)
 * when one run would remove more than `BRAKE_MAX_REMOVALS` tracked items or more than
 * `BRAKE_MAX_PERCENT` % of `trackedCount` (spec §5.7: an emptied local folder or a remote
 * mass-archive); everything else still runs.
 *
 * Counted are the tracked items an action removes: with `base`, a folder trash or archive counts
 * every base item below it (each item once, however many actions touch it); a revert counts its
 * `archiveKeys`; an action that matches no base item counts 1.
 */
export function applyBrake(actions: SyncAction[], trackedCount: number, base: BaseRecord[] = []): { allowed: SyncAction[]; paused: boolean } {
  const removed = new Set<string>();
  actions.forEach((a, i) => removalKeys(a, base, i).forEach(k => removed.add(k)));
  const paused = removed.size > BRAKE_MAX_REMOVALS || (trackedCount > 0 && removed.size * 100 > trackedCount * BRAKE_MAX_PERCENT);
  return { allowed: paused ? actions.filter(a => removalKeys(a, [], 0).length === 0) : actions, paused };
}

// ---- helpers ---------------------------------------------------------------------------------

/** The tracked items an action removes (`[]` for an action that removes nothing). */
function removalKeys(a: SyncAction, base: BaseRecord[], i: number): string[] {
  const below = (path: string) => base.filter(b => b.relPath === path || isInside(b.relPath, path)).map(b => b.relPath);
  let keys: string[];
  switch (a.op) {
    case 'archiveRemote': keys = base.filter(b => b.okey === a.okey).flatMap(b => below(b.relPath)); break;
    case 'removeFromFolder': keys = base.filter(b => b.okey === a.okey && b.folderKey === a.folderKey).map(b => b.relPath); break;
    case 'trashLocal': keys = below(a.basePath); break;
    case 'revertToVersion': return a.archiveKeys.map(k => `revert:${k}`);
    default: return [];
  }
  return keys.length ? keys : [`action:${i}`];
}

/** Relative POSIX path that cannot leave the sync root: no leading `/`, no empty, `.` or `..` segment. */
function isSafeRelPath(path: string): boolean {
  return !!path && !path.startsWith('/') && path.split('/').every(s => s !== '' && s !== '.' && s !== '..');
}

/**
 * A new local directory that has the same direct children (name + content) as the base folder `b`,
 * which is gone at its own path: the folder was renamed or moved. Same parent first, then by path.
 */
function findMovedFolder(b: BaseRecord, local: LocalFile[], base: BaseRecord[], remote: TreeEntry[], matchedLocal: Set<LocalFile>): LocalFile | undefined {
  const want = signature(base.filter(x => parentOf(x.relPath) === b.relPath).map(x => `${nameOf(x.relPath)}:${x.localHash}`));
  if (!want) return undefined;
  const taken = new Set([...base.map(x => x.relPath), ...remote.map(x => x.relPath)]);
  const candidates = local.filter(l => l.isDir && !matchedLocal.has(l) && !taken.has(l.relPath))
    .filter(l => signature(local.filter(x => parentOf(x.relPath) === l.relPath).map(x => `${nameOf(x.relPath)}:${x.isDir ? '' : x.hash}`)) === want);
  return candidates.find(l => parentOf(l.relPath) === parentOf(b.relPath)) ?? candidates[0];
}

function signature(parts: string[]): string {
  return [...parts].sort(byString).join('\n');
}

function rewritePrefix(items: { relPath: string }[], from: string, to: string): void {
  for (const item of items) {
    if (item.relPath === from) item.relPath = to;
    else if (item.relPath.startsWith(from + '/')) item.relPath = to + item.relPath.substring(from.length);
  }
}

/** The path an action keeps or creates locally. */
function keptPath(a: SyncAction): string[] {
  switch (a.op) {
    case 'download': return [a.entry.relPath];
    case 'uploadNew':
    case 'uploadVersion':
    case 'createFolder': return [a.relPath];
    case 'uploadConflictCopy': return [a.relPath, joinPath(parentOf(a.relPath), a.conflictName)];
    case 'renameLocal': return [a.to];
    default: return [];
  }
}

function sortKey(a: SyncAction): string {
  switch (a.op) {
    case 'download': return a.entry.relPath;
    case 'renameLocal': return a.from;
    case 'uploadNew':
    case 'uploadVersion':
    case 'uploadConflictCopy':
    case 'createFolder':
    case 'trashLocal': return a.relPath;
    default: return a.okey;
  }
}

function byString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isInside(path: string, dir: string): boolean {
  return path.startsWith(dir + '/');
}

function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

function parentOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.substring(0, i);
}

function nameOf(path: string): string {
  return path.substring(path.lastIndexOf('/') + 1);
}

function depth(path: string): number {
  return path.split('/').length;
}
