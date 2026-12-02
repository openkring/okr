// apps/file-sync/src/engine/state-store.ts
//
// The base of every three-way decision (spec 1.190 §5.4): `<root>/<tenantId>/.file-sync/state.json`.
// Written atomically (temp file in the same directory, fsync, rename), so a crash leaves either the
// old or the new state, never half of one. A state file that cannot be read as version 1 is CORRUPT
// and must stop the sync — reading it as «no base» would re-upload or trash everything.
import { randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';

import type { BaseRecord, NameAssignment } from '@okr/content-file-sync-util';

import type { GroupRef } from '../remote/remote-adapter';

/** A local file the backend refused: kept as it is and never uploaded again while its content stays. */
export interface RefusedFile {
  relPath: string;
  /** SHA-256 at the time of the refusal; '' for a folder. */
  hash: string;
}

export type PersistedPause = 'brake' | 'root-missing';

export interface SyncState {
  version: 1;
  base: BaseRecord[];
  names: NameAssignment[];
  paused?: PersistedPause;
  refused?: RefusedFile[];
  /** Paths this program marked read-only (so it unmarks them when the right comes back). */
  readOnly?: string[];
  /** The member's groups at the last reconcile (leaving one trashes its folder). */
  groups?: GroupRef[];
  /**
   * Set by `file-sync repair`: the base was thrown away, so the next run only adds (downloads,
   * uploads, folders) and removes nothing; the engine clears it after that run.
   */
  firstRunAfterRepair?: boolean;
}

export const STATE_FILE = 'state.json';

export function emptyState(): SyncState {
  return { version: 1, base: [], names: [], refused: [], readOnly: [] };
}

/** The state file exists but is not a version-1 state: the sync must pause, never start from scratch. */
export class StateCorruptError extends Error {
  public constructor(public readonly reason: string) {
    super(`file-sync state is unreadable: ${reason}`);
    this.name = 'StateCorruptError';
  }
}

/** The tenant root is gone: nothing is saved (the engine pauses «root-missing»), and the root is never recreated. */
export class RootMissingError extends Error {
  public constructor() {
    super('file-sync: the tenant folder is missing');
    this.name = 'RootMissingError';
  }
}

/**
 * Creates `dir` (the program's own `.file-sync/` or a directory inside it) when its tenant root
 * `root` exists; never the root itself. RootMissingError when the root is gone.
 */
export async function ensureInsideRoot(root: string, dir: string): Promise<void> {
  try {
    if (!(await fsp.stat(root)).isDirectory()) throw new RootMissingError();
  } catch (error) {
    if (error instanceof RootMissingError || (error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') throw new RootMissingError();
    throw error;
  }
  await fsp.mkdir(dir, { recursive: true });
}

const isString = (v: unknown): v is string => typeof v === 'string';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Relative POSIX path that cannot leave the tenant root. */
function isSafeRelPath(p: unknown): p is string {
  return isString(p) && p !== '' && !p.startsWith('/') && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

function isBaseRecord(v: unknown): v is BaseRecord {
  return isObject(v) && isSafeRelPath(v['relPath']) && isString(v['okey']) && isString(v['folderKey'])
    && isString(v['remoteHash']) && isString(v['localHash']) && typeof v['localMtimeMs'] === 'number';
}

function isNameAssignment(v: unknown): v is NameAssignment {
  return isObject(v) && isString(v['okey']) && isString(v['folderKey']) && isString(v['name']);
}

function isRefused(v: unknown): v is RefusedFile {
  return isObject(v) && isSafeRelPath(v['relPath']) && isString(v['hash']);
}

function isGroupRef(v: unknown): v is GroupRef {
  return isObject(v) && isString(v['okey']) && isString(v['name']);
}

/** Checks the shape of a parsed state file; throws StateCorruptError naming the first problem. */
export function parseState(text: string): SyncState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new StateCorruptError(`not JSON (${(error as Error).message})`);
  }
  if (!isObject(raw)) throw new StateCorruptError('not an object');
  if (raw['version'] !== 1) throw new StateCorruptError(`unknown version ${JSON.stringify(raw['version'])}`);
  const list = <T>(key: string, check: (v: unknown) => v is T, optional: boolean): T[] | undefined => {
    const value = raw[key];
    if (value === undefined && optional) return undefined;
    if (!Array.isArray(value) || !value.every(check)) throw new StateCorruptError(`bad «${key}»`);
    return value;
  };
  const paused = raw['paused'];
  if (paused !== undefined && paused !== 'brake' && paused !== 'root-missing') throw new StateCorruptError('bad «paused»');
  return {
    version: 1,
    base: list('base', isBaseRecord, false) ?? [],
    names: list('names', isNameAssignment, false) ?? [],
    paused,
    refused: list('refused', isRefused, true) ?? [],
    readOnly: list('readOnly', isSafeRelPath, true) ?? [],
    groups: list('groups', isGroupRef, true),
    ...(raw['firstRunAfterRepair'] === true ? { firstRunAfterRepair: true } : {}),
  };
}

export interface StatePaths {
  statePath(name: string): string;
}

export class StateStore {
  public constructor(private readonly paths: StatePaths) {}

  /** undefined = no state file yet (first run). Throws StateCorruptError for anything unreadable. */
  public async load(): Promise<SyncState | undefined> {
    let text: string;
    try {
      text = await fsp.readFile(this.paths.statePath(STATE_FILE), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new StateCorruptError((error as Error).message);
    }
    return parseState(text);
  }

  /** Temp file + fsync + rename in `.file-sync/`; the old state stays intact until the rename. */
  public async save(state: SyncState): Promise<void> {
    const target = this.paths.statePath(STATE_FILE);
    const temp = this.paths.statePath(`${STATE_FILE}.${randomUUID()}.tmp`);
    // `.file-sync/` only: a vanished root is never recreated (the next run pauses root-missing)
    await ensureInsideRoot(path.dirname(path.dirname(target)), path.dirname(target));
    const handle = await fsp.open(temp, 'w', 0o600);
    try {
      await handle.writeFile(JSON.stringify(state));
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fsp.rename(temp, target);
    } catch (error) {
      await fsp.rm(temp, { force: true });
      throw error;
    }
    // the rename itself survives a crash only once the directory is on disk
    const dir = await fsp.open(path.dirname(target), 'r');
    try {
      await dir.sync().catch(() => undefined);
    } finally {
      await dir.close();
    }
  }

  /** Removes temp files a crash left between write and rename. */
  public async removeLeftovers(): Promise<void> {
    const dir = path.dirname(this.paths.statePath(STATE_FILE));
    let names: string[];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith(`${STATE_FILE}.`) && name.endsWith('.tmp')) await fsp.rm(this.paths.statePath(name), { force: true });
    }
  }
}
