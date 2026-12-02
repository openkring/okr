// apps/file-sync/src/config.ts
//
// The configuration file of the macOS file sync (spec 1.190 §5.1): which root folder, which tenants,
// and for each tenant the person's login email and the Firebase web config of the file-sync Web App.
// `file-sync login` (Task 9) writes it; everything here only reads and validates.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';

import { DE } from './i18n/de';

/** Where the config lives for the signed-in Mac user. */
export const DEFAULT_CONFIG_PATH = '~/Library/Application Support/Kring/file-sync.json';

/** The state directory inside every tenant folder (`<root>/<tenantId>/.file-sync/`, spec §5.2). */
export const STATE_DIR_NAME = '.file-sync';

/** Emulator hosts (`host:port`), for tests only. When any is set, App Check is not used. */
export interface FirebaseEmulatorHosts {
  auth?: string;
  firestore?: string;
  functions?: string;
  storage?: string;
}

/** The Firebase web config of the file-sync Web App for one tenant's project. Not a secret. */
export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  appId: string;
  emulator?: FirebaseEmulatorHosts;
}

export interface TenantEntry {
  tenantId: string;
  /** The login email. Sign-in is by email only (spec §5.3). */
  email: string;
  paused?: boolean;
  firebase: FirebaseWebConfig;
}

export interface Config {
  /** Absolute, normalised; `~` expanded. */
  root: string;
  tenants: TenantEntry[];
}

export class ConfigError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Expands a leading `~` or `~/` to the home directory. `~other` is left alone. */
export function expandHome(path: string, home = homedir()): string {
  if (path === '~') return home;
  if (path.startsWith('~/')) return join(home, path.slice(2));
  return path;
}

/** The Keychain account of a tenant entry: `<tenantId>:<email>`. */
export function keychainAccount(entry: Pick<TenantEntry, 'tenantId' | 'email'>): string {
  return `${entry.tenantId}:${entry.email}`;
}

/** Whether `dir` is a tenant folder of some sync, i.e. holds its `.file-sync/` state directory. */
export function hasStateDir(dir: string): boolean {
  return existsSync(join(dir, STATE_DIR_NAME));
}

/**
 * The path with symlinks resolved: the deepest existing ancestor through `realpathSync`, the
 * not-yet-existing rest appended as written. A root that does not exist yet stays as it is.
 */
export function resolveSymlinks(path: string): string {
  const rest: string[] = [];
  for (let dir = path; ; dir = dirname(dir)) {
    if (existsSync(dir)) return rest.length ? join(realpathSync(dir), ...rest.reverse()) : realpathSync(dir);
    if (dirname(dir) === dir) return path;
    rest.push(basename(dir));
  }
}

const FIREBASE_FIELDS = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'appId'] as const;
const EMULATOR_FIELDS = ['auth', 'firestore', 'functions', 'storage'] as const;
/** A tenant id becomes a folder name: plain characters only, no dot segments, no `.file-sync`. */
const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireText(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new ConfigError(DE.config.missingField(what));
  return value.trim();
}

function parseFirebase(raw: unknown, tenantId: string): FirebaseWebConfig {
  if (!isRecord(raw)) throw new ConfigError(DE.config.missingField(`${tenantId}.firebase`));
  const cfg = {} as FirebaseWebConfig;
  for (const field of FIREBASE_FIELDS) cfg[field] = requireText(raw[field], `${tenantId}.firebase.${field}`);
  if (raw['emulator'] !== undefined) {
    if (!isRecord(raw['emulator'])) throw new ConfigError(DE.config.missingField(`${tenantId}.firebase.emulator`));
    const emulator: FirebaseEmulatorHosts = {};
    for (const field of EMULATOR_FIELDS) {
      const host = raw['emulator'][field];
      if (host !== undefined) emulator[field] = requireText(host, `${tenantId}.firebase.emulator.${field}`);
    }
    cfg.emulator = emulator;
  }
  return cfg;
}

/**
 * Validates a parsed config object.
 *
 * @param isTenantFolder decides whether a directory is a tenant folder of a sync (default: it holds
 *        a `.file-sync/` state directory). A root at or below such a folder is refused: the sync
 *        would upload its own tree, or another configuration's, into that tenant.
 * @param realpath resolves symlinks (default {@link resolveSymlinks}); the check runs on the written
 *        path and on the resolved one, so a symlink into a tenant folder is refused too.
 */
export function parseConfig(
  raw: unknown,
  home = homedir(),
  isTenantFolder: (dir: string) => boolean = hasStateDir,
  realpath: (path: string) => string = resolveSymlinks,
): Config {
  if (!isRecord(raw) || !Array.isArray(raw['tenants'])) throw new ConfigError(DE.config.notAConfig);
  const rootText = requireText(raw['root'], 'root');
  const expanded = expandHome(rootText, home);
  if (!isAbsolute(expanded)) throw new ConfigError(DE.config.relativeRoot(rootText));
  const root = normalize(expanded).replace(/(.)\/+$/, '$1');

  for (const start of new Set([root, realpath(root)])) {
    for (let dir = start; ; dir = dirname(dir)) {
      if (isTenantFolder(dir)) throw new ConfigError(DE.config.rootInsideTenantFolder(root, dir));
      if (dirname(dir) === dir) break;
    }
  }

  const seen = new Set<string>();
  const tenants = raw['tenants'].map((item: unknown): TenantEntry => {
    if (!isRecord(item)) throw new ConfigError(DE.config.notAConfig);
    const tenantId = typeof item['tenantId'] === 'string' ? item['tenantId'] : '';
    if (!TENANT_ID.test(tenantId)) throw new ConfigError(DE.config.badTenantId(tenantId));
    if (seen.has(tenantId)) throw new ConfigError(DE.config.duplicateTenant(tenantId));
    seen.add(tenantId);
    const entry: TenantEntry = {
      tenantId,
      email: requireText(item['email'], `${tenantId}.email`),
      firebase: parseFirebase(item['firebase'], tenantId),
    };
    if (item['paused'] === true) entry.paused = true;
    return entry;
  });

  return { root, tenants };
}

/** Reads, parses and validates the config file. `path` may start with `~`. */
export function loadConfig(path = DEFAULT_CONFIG_PATH, home = homedir()): Config {
  const file = expandHome(path, home);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ConfigError(DE.config.unreadable(file, error instanceof Error ? error.message : String(error)));
  }
  return parseConfig(raw, home);
}

/** Writes the config atomically (temp file, rename). Only `paused: true` is written; the rest is validated on read. */
export function saveConfig(config: Config, path = DEFAULT_CONFIG_PATH, home = homedir()): void {
  const file = expandHome(path, home);
  const tenants = config.tenants.map((t) => ({ ...t, paused: t.paused === true ? true : undefined }));
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ root: config.root, tenants }, null, 2)}\n`);
  renameSync(temp, file);
}
