// apps/file-sync/src/daemon.ts
//
// What `file-sync run` does: one `TenantSync` per tenant that is not paused, kept in step with the
// config file. The other commands talk to it through files (the Mac has no daemon socket here):
//
//  - `pause`/`resume` change `paused` in the config; the loop below notices within a few seconds.
//  - `resume` and `repair` leave a marker file in `<root>/<tenantId>/.file-sync/` (`resume.request`,
//    `reload.request`); the loop takes it, acts on it and deletes it.
//  - `status` reads the status file the loop rewrites next to the config.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { type Config, ConfigError, expandHome, loadConfig, STATE_DIR_NAME, type TenantEntry } from './config';
import type { TenantSync, TenantSyncStatus } from './engine/tenant-sync';
import type { Logger } from './log';

export const RESUME_MARKER = 'resume.request';
export const RELOAD_MARKER = 'reload.request';
export const CONTROL_POLL_MS = 5000;
/** A status file older than this does not prove the program is running. */
export const STATUS_FRESH_MS = 30_000;

export function statusFilePath(configPath: string, home = homedir()): string {
  return join(dirname(expandHome(configPath, home)), 'file-sync-status.json');
}

export function tenantRoot(config: Pick<Config, 'root'>, tenantId: string): string {
  return join(config.root, tenantId);
}

export function markerPath(config: Pick<Config, 'root'>, tenantId: string, name: string): string {
  return join(tenantRoot(config, tenantId), STATE_DIR_NAME, name);
}

/** Leaves a marker for the running program. A missing tenant folder is not recreated here. */
export function writeMarker(config: Pick<Config, 'root'>, tenantId: string, name: string): boolean {
  if (!existsSync(tenantRoot(config, tenantId))) return false;
  const file = markerPath(config, tenantId, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '');
  return true;
}

export interface TenantStatusEntry extends Omit<TenantSyncStatus, 'lastReconcileAt'> {
  lastReconcileAt?: number;
}

export interface StatusFile {
  pid: number;
  updatedAt: number;
  tenants: Record<string, TenantStatusEntry>;
}

export function readStatusFile(configPath: string, home = homedir()): StatusFile | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(statusFilePath(configPath, home), 'utf8'));
    if (typeof raw !== 'object' || raw === null) return undefined;
    const file = raw as Partial<StatusFile>;
    if (typeof file.pid !== 'number' || typeof file.updatedAt !== 'number' || typeof file.tenants !== 'object' || file.tenants === null) return undefined;
    return file as StatusFile;
  } catch {
    return undefined;
  }
}

/** The part of TenantSync the loop uses (a seam for tests). */
export type DaemonSync = Pick<TenantSync, 'start' | 'stop' | 'resume' | 'reloadState' | 'status'>;

export interface RunningSync {
  sync: DaemonSync;
  /** Releases the connection to Kring. */
  close(): Promise<void>;
}

export interface DaemonOptions {
  configPath: string;
  home?: string;
  logger: Logger;
  /** Builds the engine for one tenant; `log` is that tenant's log line writer. */
  createSync(entry: TenantEntry, config: Config, log: (line: string) => void): RunningSync;
  pollMs?: number;
  now?: () => number;
  pid?: number;
}

export interface Daemon {
  /** One pass of the control loop (also what the timer runs). */
  tick(): Promise<void>;
  stop(): Promise<void>;
}

interface Active {
  entry: string;
  running: RunningSync;
  starting: Promise<void>;
}

export function startDaemon(options: DaemonOptions): Daemon {
  const home = options.home ?? homedir();
  const now = options.now ?? Date.now;
  const active = new Map<string, Active>();
  let lastConfigError = '';
  let ticking: Promise<void> = Promise.resolve();

  const dropTenant = async (tenantId: string): Promise<void> => {
    const a = active.get(tenantId);
    if (!a) return;
    active.delete(tenantId);
    await a.starting;
    await a.running.sync.stop();
    await a.running.close();
    options.logger.line(tenantId, 'stopped');
  };

  const pass = async (): Promise<void> => {
    let config: Config | undefined;
    try {
      config = loadConfig(options.configPath, home);
      lastConfigError = '';
    } catch (error) {
      // keep what runs; say it once
      const message = error instanceof ConfigError ? error.message : String(error);
      if (message !== lastConfigError) options.logger.line('-', `config ${message}`);
      lastConfigError = message;
    }

    if (config) {
      const wanted = new Map(config.tenants.filter((t) => !t.paused).map((t) => [t.tenantId, t]));
      for (const tenantId of [...active.keys()]) {
        const entry = wanted.get(tenantId);
        if (!entry || active.get(tenantId)?.entry !== JSON.stringify(entry)) await dropTenant(tenantId);
      }
      for (const [tenantId, entry] of wanted) {
        if (active.has(tenantId)) continue;
        // setup, not recovery: a tenant folder that disappears later is the engine's «root-missing»
        mkdirSync(tenantRoot(config, tenantId), { recursive: true });
        const running = options.createSync(entry, config, (line) => options.logger.line(tenantId, line));
        const starting = running.sync.start().catch((error: unknown) => options.logger.line(tenantId, `error ${(error as Error).message}`));
        active.set(tenantId, { entry: JSON.stringify(entry), running, starting });
        options.logger.line(tenantId, 'started');
      }
      for (const [tenantId, a] of active) {
        for (const [name, act] of [[RESUME_MARKER, () => a.running.sync.resume()], [RELOAD_MARKER, () => a.running.sync.reloadState()]] as const) {
          const marker = markerPath(config, tenantId, name);
          if (!existsSync(marker)) continue;
          rmSync(marker, { force: true });
          options.logger.line(tenantId, name === RESUME_MARKER ? 'resume' : 'reload state');
          await a.starting;
          await act().catch((error: unknown) => options.logger.line(tenantId, `error ${(error as Error).message}`));
        }
      }
    }

    const tenants: Record<string, TenantStatusEntry> = {};
    for (const [tenantId, a] of active) tenants[tenantId] = a.running.sync.status();
    const file = statusFilePath(options.configPath, home);
    try {
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ pid: options.pid ?? process.pid, updatedAt: now(), tenants } satisfies StatusFile));
      renameSync(temp, file);
    } catch {
      // the status file is a convenience
    }
  };

  const tick = (): Promise<void> => {
    ticking = ticking.then(pass).catch((error: unknown) => options.logger.line('-', `error ${(error as Error).message}`));
    return ticking;
  };

  const timer = setInterval(() => void tick(), options.pollMs ?? CONTROL_POLL_MS);
  void tick();

  return {
    tick,
    async stop() {
      clearInterval(timer);
      await ticking;
      for (const tenantId of [...active.keys()]) await dropTenant(tenantId);
      rmSync(statusFilePath(options.configPath, home), { force: true });
    },
  };
}
