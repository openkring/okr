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
 * - `uploadConflictCopy`: the engine renames the local file at `relPath` to `conflictName` (same
 *   directory) and uploads it as a new chain; the `download` that always accompanies it restores the
 *   remote head at `relPath`.
 * - `revertToVersion`: archive `archiveKeys` (head first), restoring `okey` first when `restoreFirst`.
 * - `folderKey` / `parentKey` / `moveRemote.to` may be `PENDING_FOLDER_PREFIX + relPath` for a folder
 *   created by a `createFolder` of the same run.
 */
export type SyncAction =
  | { op: 'download'; entry: TreeEntry }
  | { op: 'uploadNew'; relPath: string; folderKey: string }
  | { op: 'uploadVersion'; relPath: string; priorKey: string; folderKey: string }
  | { op: 'uploadConflictCopy'; relPath: string; conflictName: string; folderKey: string }
  | { op: 'revertToVersion'; okey: string; archiveKeys: string[]; restoreFirst: boolean }
  | { op: 'archiveRemote'; okey: string }
  | { op: 'removeFromFolder'; okey: string; folderKey: string }
  | { op: 'moveRemote'; okey: string; from: string; to: string }
  | { op: 'renameRemote'; okey: string; kind: 'file' | 'folder'; newName: string }
  | { op: 'createFolder'; relPath: string; parentKey: string }
  | { op: 'trashLocal'; relPath: string }
  | { op: 'renameLocal'; from: string; to: string };

export interface ReconcileResult {
  /** Sorted by `ACTION_ORDER`, then by path (or okey), so the output is stable. */
  actions: SyncAction[];
  /** Local paths that are absolute or have an empty, `.` or `..` segment: skipped, never acted on. */
  rejected: string[];
}

/** Prefix of a folder key that stands for a folder this run creates (`new:<relPath>`). */
export const PENDING_FOLDER_PREFIX = 'new:';

/** The order the engine applies the actions in (a conflict copy is taken before the download overwrites it). */
export const ACTION_ORDER: SyncAction['op'][] = [
  'createFolder', 'renameLocal', 'uploadConflictCopy', 'uploadNew', 'uploadVersion', 'revertToVersion', 'download',
  'moveRemote', 'renameRemote', 'removeFromFolder', 'archiveRemote', 'trashLocal',
];

/** A sync never archives or detaches more than this many items in one run without asking … */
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
 * so its files compare in place; (2) file copies with a base, matched to the remote copy in the same
 * folder by chain (head or older version); (3) local items without a base (new, or the target of a
 * move/rename); (4) remote items nobody matched (download); (5) a deleted folder that still has
 * something to keep is recreated instead.
 * @param remoteHashes document okey → `remoteFingerprint`
 */
export function reconcile(remoteIn: TreeEntry[], remoteHashes: Map<string, string>, localIn: LocalFile[], baseIn: BaseRecord[], ctx: ReconcileContext): ReconcileResult {
  const rejected = localIn.map(l => l.relPath).filter(p => !isSafeRelPath(p)).sort(byString);
  // working copies: folder renames rewrite relPath in place
  const remote = remoteIn.map(e => ({ ...e })).sort((a, b) => byString(a.relPath, b.relPath));
  const local = localIn.filter(l => isSafeRelPath(l.relPath)).map(l => ({ ...l })).sort((a, b) => byString(a.relPath, b.relPath));
  const base = baseIn.map(b => ({ ...b })).sort((a, b) => byString(a.relPath, b.relPath));

  const out: SyncAction[] = [];
  const matchedRemote = new Set<TreeEntry>();
  const matchedLocal = new Set<LocalFile>();
  const index = <T extends { relPath: string }>(items: T[]) => new Map(items.map(i => [i.relPath, i]));
  const remoteFolderByOkey = new Map(remote.filter(e => e.kind === 'folder').map(e => [e.okey, e]));
  const folderKeyOfDir = (dir: string): string => {
    if (!dir) return '';
    const folder = remote.find(e => e.kind === 'folder' && e.relPath === dir);
    return folder ? folder.okey : PENDING_FOLDER_PREFIX + dir;
  };

  // (1) folders, parents first
  const initialLocal = index(local);
  const isFolder = (b: BaseRecord) => remoteFolderByOkey.has(b.okey) || initialLocal.get(b.relPath)?.isDir === true;
  const folderBases = base.filter(isFolder).sort((a, b) => depth(a.relPath) - depth(b.relPath) || byString(a.relPath, b.relPath));
  const fileBases = base.filter(b => !isFolder(b));
  const archivedFolders: { paths: string[]; okey: string; entry: TreeEntry }[] = [];
  const trashedDirs: string[] = [];

  for (const b of folderBases) {
    const r = remoteFolderByOkey.get(b.okey);
    const l = index(local).get(b.relPath);
    const localDir = l?.isDir ? l : undefined;
    if (localDir) matchedLocal.add(localDir);
    if (r) matchedRemote.add(r);

    if (r && localDir) {
      if (r.relPath !== b.relPath) {
        out.push({ op: 'renameLocal', from: b.relPath, to: r.relPath });
        rewritePrefix([...local, ...base], b.relPath, r.relPath);
      }
    } else if (r) {
      const moved = findMovedFolder(b, local, base, remote, matchedLocal);
      if (moved) {
        matchedLocal.add(moved);
        const oldRemotePath = r.relPath;
        rewritePrefix(base, b.relPath, moved.relPath);
        rewritePrefix(remote, oldRemotePath, moved.relPath);
        const to = folderKeyOfDir(parentOf(moved.relPath));
        if (parentOf(oldRemotePath) !== parentOf(moved.relPath)) out.push({ op: 'moveRemote', okey: b.okey, from: b.folderKey, to });
        if (nameOf(oldRemotePath) !== nameOf(moved.relPath)) out.push({ op: 'renameRemote', okey: b.okey, kind: 'folder', newName: nameOf(moved.relPath) });
      } else {
        archivedFolders.push({ paths: [b.relPath, r.relPath], okey: b.okey, entry: r });
      }
    } else if (localDir) {
      trashedDirs.push(b.relPath);
    }
  }

  // (2) file copies with a base
  const chain = new Map<string, TreeEntry>(); // `${folderKey}|${okey of any version}` → remote copy
  for (const e of remote.filter(x => x.kind === 'file')) {
    for (const key of [e.okey, ...(ctx.olderVersions.get(e.okey) ?? []).map(v => v.okey)]) chain.set(`${e.folderKey}|${key}`, e);
  }
  const localAt = index(local);
  const trashedFiles: string[] = [];
  const missing: { b: BaseRecord; r: TreeEntry; remoteChanged: boolean }[] = [];
  const newVersionOf = new Set<string>(); // heads that already get a new version (or revert) this run

  const conflictNamesTaken = new Set<string>(); // relPaths of conflict copies named this run
  const conflict = (path: string, r: TreeEntry, folderKey: string) => {
    const dir = parentOf(path);
    const taken = new Set([...remote, ...local].map(x => x.relPath).concat([...conflictNamesTaken]).filter(p => parentOf(p) === dir).map(nameOf));
    const name = conflictName(nameOf(path), ctx.firstName, ctx.today, taken);
    conflictNamesTaken.add(dir ? `${dir}/${name}` : name);
    out.push({ op: 'uploadConflictCopy', relPath: path, conflictName: name, folderKey });
    out.push({ op: 'download', entry: r });
  };

  for (const b of [...fileBases].sort((x, y) => byString(x.relPath, y.relPath))) {
    const r = chain.get(`${b.folderKey}|${b.okey}`);
    const found = localAt.get(b.relPath);
    const l = found && !found.isDir ? found : undefined;
    if (r) matchedRemote.add(r);
    if (l) matchedLocal.add(l);

    if (!r) {
      if (l && l.hash === b.localHash) trashedFiles.push(b.relPath);
      else if (l) out.push({ op: 'uploadNew', relPath: b.relPath, folderKey: folderKeyOfDir(parentOf(b.relPath)) });
      continue;
    }
    const remoteHash = remoteHashes.get(r.okey) ?? '';
    const remoteChanged = r.okey !== b.okey || remoteHash !== b.remoteHash;
    if (!l) {
      missing.push({ b, r, remoteChanged });
      continue;
    }
    let path = b.relPath;
    if (r.relPath !== b.relPath) {
      out.push({ op: 'renameLocal', from: b.relPath, to: r.relPath });
      path = r.relPath;
    }
    if (l.hash === b.localHash) {
      if (remoteChanged) out.push({ op: 'download', entry: r });
      continue;
    }
    if (l.hash === remoteHash) continue; // both sides already hold the same content
    if (remoteChanged || newVersionOf.has(r.okey)) {
      conflict(path, r, b.folderKey);
      continue;
    }
    newVersionOf.add(r.okey);
    const older = ctx.olderVersions.get(r.okey) ?? [];
    const at = older.findIndex(v => v.hash === l.hash);
    if (at >= 0) {
      out.push({ op: 'revertToVersion', okey: older[at].okey, archiveKeys: [r.okey, ...older.slice(0, at).map(v => v.okey)], restoreFirst: older[at].archived });
    } else {
      out.push({ op: 'uploadVersion', relPath: path, priorKey: r.okey, folderKey: b.folderKey });
    }
  }

  // (2b) copies gone locally: moved/renamed (same content elsewhere, new), else removed
  const freshByHash = new Map<string, LocalFile[]>();
  for (const l of local.filter(x => !x.isDir && !matchedLocal.has(x))) freshByHash.set(l.hash, [...(freshByHash.get(l.hash) ?? []), l]);
  const removedFrom = new Map<string, string[]>(); // head okey → folder keys of the removed copies
  for (const { b, r, remoteChanged } of missing) {
    if (remoteChanged) {
      out.push({ op: 'download', entry: r });
      continue;
    }
    const candidates = (freshByHash.get(b.localHash) ?? []).filter(l => !matchedLocal.has(l));
    const target = candidates.find(l => parentOf(l.relPath) === parentOf(b.relPath)) ?? candidates[0];
    if (target) {
      matchedLocal.add(target);
      const to = folderKeyOfDir(parentOf(target.relPath));
      if (to !== b.folderKey) out.push({ op: 'moveRemote', okey: r.okey, from: b.folderKey, to });
      if (nameOf(target.relPath) !== nameOf(r.relPath)) out.push({ op: 'renameRemote', okey: r.okey, kind: 'file', newName: nameOf(target.relPath) });
      continue;
    }
    removedFrom.set(r.okey, [...(removedFrom.get(r.okey) ?? []), b.folderKey]);
  }
  for (const [okey, folderKeys] of removedFrom) {
    const folders = ctx.folderCount.get(okey) ?? remote.filter(e => e.kind === 'file' && e.okey === okey).length;
    if (folderKeys.length >= folders) out.push({ op: 'archiveRemote', okey });
    else for (const folderKey of folderKeys) out.push({ op: 'removeFromFolder', okey, folderKey });
  }

  // (3) local items without a base
  const remoteAt = index(remote);
  for (const l of local.filter(x => !matchedLocal.has(x))) {
    const r = remoteAt.get(l.relPath);
    const free = r && !matchedRemote.has(r) && (r.kind === 'folder') === l.isDir ? r : undefined;
    if (free) matchedRemote.add(free);
    if (l.isDir) {
      if (!free) out.push({ op: 'createFolder', relPath: l.relPath, parentKey: folderKeyOfDir(parentOf(l.relPath)) });
    } else if (!free) {
      out.push({ op: 'uploadNew', relPath: l.relPath, folderKey: folderKeyOfDir(parentOf(l.relPath)) });
    } else if (l.hash !== (remoteHashes.get(free.okey) ?? '')) {
      conflict(l.relPath, free, free.folderKey);
    }
  }

  // (4) remote items nobody matched
  for (const r of remote.filter(e => !matchedRemote.has(e))) out.push({ op: 'download', entry: r });

  // (5) a deleted folder keeps living while anything inside it is kept, downloaded or uploaded
  const kept = out.flatMap(keptPath);
  const holdsKept = (dir: string) => kept.some(p => isInside(p, dir));
  for (const f of archivedFolders) {
    out.push(f.paths.some(holdsKept) ? { op: 'download', entry: f.entry } : { op: 'archiveRemote', okey: f.okey });
  }
  const trashed: string[] = [];
  for (const dir of trashedDirs) {
    if (holdsKept(dir)) {
      out.push({ op: 'createFolder', relPath: dir, parentKey: folderKeyOfDir(parentOf(dir)) });
    } else if (!trashed.some(t => isInside(dir, t))) {
      trashed.push(dir);
      out.push({ op: 'trashLocal', relPath: dir });
    }
  }
  for (const file of trashedFiles) {
    if (!trashed.some(t => isInside(file, t))) out.push({ op: 'trashLocal', relPath: file });
  }

  return { actions: out.sort(byAction), rejected };
}

/**
 * Holds back every removal (`archiveRemote`, `removeFromFolder`, `trashLocal`) when one run would
 * remove more than `BRAKE_MAX_REMOVALS` items or more than `BRAKE_MAX_PERCENT` % of `trackedCount`
 * (spec §5.7: an emptied local folder or a remote mass-archive); everything else still runs.
 */
export function applyBrake(actions: SyncAction[], trackedCount: number): { allowed: SyncAction[]; paused: boolean } {
  const isRemoval = (a: SyncAction) => a.op === 'archiveRemote' || a.op === 'removeFromFolder' || a.op === 'trashLocal';
  const removals = actions.filter(isRemoval).length;
  const paused = removals > BRAKE_MAX_REMOVALS || (trackedCount > 0 && removals * 100 > trackedCount * BRAKE_MAX_PERCENT);
  return { allowed: paused ? actions.filter(a => !isRemoval(a)) : actions, paused };
}

// ---- helpers ---------------------------------------------------------------------------------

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
    case 'uploadConflictCopy':
    case 'createFolder': return [a.relPath];
    case 'renameLocal': return [a.to];
    default: return [];
  }
}

function byAction(a: SyncAction, b: SyncAction): number {
  return ACTION_ORDER.indexOf(a.op) - ACTION_ORDER.indexOf(b.op) || byString(sortKey(a), sortKey(b)) || byString(JSON.stringify(a), JSON.stringify(b));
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
