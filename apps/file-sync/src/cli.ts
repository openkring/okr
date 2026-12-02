// apps/file-sync/src/cli.ts
//
// The commands of `file-sync` (spec 1.190 §5.12). Everything that touches the outside world (the
// terminal, Firebase, the Keychain, launchctl, the daemon) comes in through `CliDeps`, so the
// commands are tested against real files in a temp directory without any of them.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  type Config,
  ConfigError,
  expandHome,
  type FirebaseWebConfig,
  loadConfig,
  parseConfig,
  saveConfig,
  STATE_DIR_NAME,
  type TenantEntry,
} from './config';
import { readStatusFile, RESUME_MARKER, STATUS_FRESH_MS, type TenantStatusEntry, tenantRoot, writeMarker } from './daemon';
import { STATE_FILE } from './engine/state-store';
import { DE } from './i18n/de';
import { KeychainUnavailableError } from './keychain';
import { installAgent, LaunchctlError, type LaunchctlRunner, uninstallAgent } from './launchd';
import { DEFAULT_WEB_CONFIG } from './web-config';
import { lockPath, type LockResult } from './lock';

export type KeychainState = 'signed-in' | 'not-signed-in' | 'locked';

export interface CliDeps {
  home: string;
  configPath: string;
  out(line: string): void;
  err(line: string): void;
  readPassword(prompt: string): Promise<string>;
  /** Signs in for one tenant entry (the session lands in the Keychain). Rejects with an Error whose `code` is the Firebase code. */
  signIn(entry: TenantEntry, password: string): Promise<void>;
  /**
   * Trades a login code from the app («Mac verbinden») for a sign-in and resolves with the account's
   * email. Rejects with an Error whose `code` is `code/<status>` or a Firebase code.
   */
  signInWithCode(entry: Omit<TenantEntry, 'email'>, code: string): Promise<string>;
  /** Throws KeychainUnavailableError when the Keychain cannot be used. */
  keychainState(entry: TenantEntry): Promise<KeychainState>;
  deleteLogin(entry: TenantEntry): Promise<void>;
  /** The long-running part of `run`; resolves when the program is told to stop. */
  runDaemon(): Promise<void>;
  /** Takes the single-instance lock of this macOS user (`run` and `repair` need it). */
  acquireLock(): LockResult;
  launchctl?: LaunchctlRunner;
  uid: number;
  nodePath: string;
  /** Pause used while replacing a running launchd agent; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  scriptPath: string;
  now?: () => number;
  isProcessAlive?: (pid: number) => boolean;
}

export type Parsed =
  | { command: 'help' }
  /** `email` is '' when signing in with `--code` (the code names the account). */
  | { command: 'login' | 'add-tenant'; tenantId: string; email: string; flags: Flags }
  | { command: 'logout' | 'pause' | 'resume' | 'repair'; tenantId: string }
  | { command: 'status' | 'install' | 'uninstall' | 'run' }
  | { error: string };

export interface Flags {
  root?: string;
  firebaseFile?: string;
  /** A one-time code from the app; replaces email and password (spec §5.3). */
  code?: string;
  firebase: Partial<Record<'apiKey' | 'authDomain' | 'projectId' | 'storageBucket' | 'appId', string>>;
}

const FLAG_FIELDS: Record<string, keyof Flags['firebase']> = {
  '--api-key': 'apiKey',
  '--auth-domain': 'authDomain',
  '--project-id': 'projectId',
  '--storage-bucket': 'storageBucket',
  '--app-id': 'appId',
};

const USAGE = {
  login: 'file-sync login <Mandant> --code <Code>',
  'add-tenant': 'file-sync add-tenant <Mandant> --code <Code>',
  tenant: (name: string) => `file-sync ${name} <Mandant>`,
};

/** Splits `--flag value` / `--flag=value` from the positional arguments. */
function splitArgs(args: string[], allowed: string[]): { positional: string[]; flags: Map<string, string> } | { error: string } {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const name = eq < 0 ? arg : arg.slice(0, eq);
    if (!allowed.includes(name)) return { error: DE.cli.unknownFlag(name) };
    const value = eq < 0 ? args[++i] : arg.slice(eq + 1);
    if (value === undefined || value === '') return { error: DE.cli.flagNeedsValue(name) };
    flags.set(name, value);
  }
  return { positional, flags };
}

export function parseArgs(argv: string[]): Parsed {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') return { command: 'help' };
  switch (command) {
    case 'login':
    case 'add-tenant': {
      const split = splitArgs(rest, ['--root', '--firebase', '--code', ...Object.keys(FLAG_FIELDS)]);
      if ('error' in split) return split;
      const code = split.flags.get('--code');
      const [tenantId, email = ''] = split.positional;
      // with a code: the tenant only; without: tenant and email (the password login, emulators only)
      const shapeOk = code !== undefined ? split.positional.length === 1 : split.positional.length === 2;
      if (!tenantId || !shapeOk || (code === undefined && !email)) return { error: DE.cli.missingArgs(USAGE[command]) };
      const flags: Flags = { root: split.flags.get('--root'), firebaseFile: split.flags.get('--firebase'), code, firebase: {} };
      for (const [flag, field] of Object.entries(FLAG_FIELDS)) {
        const value = split.flags.get(flag);
        if (value !== undefined) flags.firebase[field] = value;
      }
      return { command, tenantId, email, flags };
    }
    case 'logout':
    case 'pause':
    case 'resume':
    case 'repair': {
      const split = splitArgs(rest, []);
      if ('error' in split) return split;
      if (split.positional.length !== 1) return { error: DE.cli.missingArgs(USAGE.tenant(command)) };
      return { command, tenantId: split.positional[0] };
    }
    case 'status':
    case 'install':
    case 'uninstall':
    case 'run':
      return { command };
    default:
      return { error: DE.unknownCommand(command) };
  }
}

/** The config file, or undefined when there is none yet. An unreadable or invalid one is an error. */
function readConfig(deps: CliDeps): Config | undefined {
  if (!existsSync(expandHome(deps.configPath, deps.home))) return undefined;
  return loadConfig(deps.configPath, deps.home);
}

function requireTenant(config: Config | undefined, tenantId: string): TenantEntry {
  if (!config) throw new ConfigError(DE.cli.noConfig);
  const entry = config.tenants.find((t) => t.tenantId === tenantId);
  if (!entry) throw new ConfigError(DE.cli.unknownTenant(tenantId));
  return entry;
}

function firebaseFromFlags(flags: Flags, existing: FirebaseWebConfig | undefined, tenantId: string): FirebaseWebConfig {
  let fromFile: Partial<FirebaseWebConfig> = {};
  if (flags.firebaseFile) {
    try {
      fromFile = JSON.parse(readFileSync(expandHome(flags.firebaseFile), 'utf8')) as Partial<FirebaseWebConfig>;
    } catch {
      throw new ConfigError(DE.cli.firebaseFileUnreadable(flags.firebaseFile));
    }
  }
  // built-in default < stored tenant config < --firebase file < single flags
  const merged = { ...DEFAULT_WEB_CONFIG, ...existing, ...fromFile, ...flags.firebase } as Partial<FirebaseWebConfig>;
  if (!merged.apiKey || !merged.authDomain || !merged.projectId || !merged.storageBucket || !merged.appId) {
    throw new ConfigError(DE.cli.needFirebase(tenantId));
  }
  return merged as FirebaseWebConfig;
}

function loginErrorText(error: unknown): string {
  const code = String((error as { code?: unknown } | undefined)?.code ?? 'unbekannt');
  if (/^code\/(not-found|invalid-argument)$/.test(code)) return DE.cli.codeUnknown;
  if (code === 'code/deadline-exceeded') return DE.cli.codeExpired;
  if (code === 'code/permission-denied') return DE.cli.codeNotAllowed;
  if (code === 'code/unreachable') return DE.cli.loginUnreachable;
  if (code === 'code/server-error' || code === 'code/unavailable') return DE.cli.codeServerError;
  if (code === 'code/failed-precondition') return DE.cli.codeNoEmail;
  if (code === 'code/resource-exhausted') return DE.cli.codeThrottled;
  if (/app-check/.test(code)) return DE.cli.loginNeedsCode;
  if (/invalid-credential|wrong-password|user-not-found|invalid-email|user-disabled/.test(code)) return DE.cli.loginWrongCredentials;
  if (/network|unavailable|timeout/.test(code)) return DE.cli.loginUnreachable;
  return DE.cli.loginFailed(code);
}

async function login(parsed: Extract<Parsed, { command: 'login' | 'add-tenant' }>, deps: CliDeps): Promise<number> {
  const { tenantId, email, flags } = parsed;
  const config = readConfig(deps);
  const existing = config?.tenants.find((t) => t.tenantId === tenantId);
  if (parsed.command === 'add-tenant' && existing) throw new ConfigError(DE.cli.tenantExists(tenantId));
  const firebase = firebaseFromFlags(flags, existing?.firebase, tenantId);
  const root = flags.root ?? config?.root ?? '~/Kring';
  const others = (config?.tenants ?? []).filter((t) => t.tenantId !== tenantId);
  // validates root, tenant id and the web config before a code is used up or a password typed
  const validate = (entry: TenantEntry) => parseConfig({ root, tenants: [...others, entry] }, deps.home);

  if (flags.code !== undefined) {
    validate({ tenantId, email: 'code@pending.invalid', firebase });
    let signedInAs: string;
    try {
      signedInAs = await deps.signInWithCode({ tenantId, firebase }, flags.code);
    } catch (error) {
      deps.err(loginErrorText(error));
      return 1;
    }
    return finishLogin(validate({ tenantId, email: signedInAs, firebase }), tenantId, deps);
  }

  const entry: TenantEntry = { tenantId, email, firebase };
  const next = validate(entry);
  const password = await deps.readPassword(DE.cli.passwordPrompt(email));
  if (!password) {
    deps.err(DE.cli.passwordEmpty);
    return 1;
  }
  try {
    await deps.signIn(entry, password);
  } catch (error) {
    deps.err(loginErrorText(error));
    return 1;
  }
  return finishLogin(next, tenantId, deps);
}

function finishLogin(next: Config, tenantId: string, deps: CliDeps): number {
  saveConfig(next, deps.configPath, deps.home);
  const folder = tenantRoot(next, tenantId);
  mkdirSync(folder, { recursive: true });
  deps.out(DE.cli.loggedIn(tenantId, folder));
  deps.out(DE.cli.nextStepInstall);
  return 0;
}

async function logout(tenantId: string, deps: CliDeps): Promise<number> {
  const entry = requireTenant(readConfig(deps), tenantId);
  await deps.deleteLogin(entry);
  deps.out(DE.cli.loggedOut(tenantId));
  return 0;
}

function setPaused(config: Config, tenantId: string, paused: boolean, deps: CliDeps): void {
  saveConfig({ ...config, tenants: config.tenants.map((t) => (t.tenantId === tenantId ? { ...t, paused: paused || undefined } : t)) }, deps.configPath, deps.home);
}

async function pause(tenantId: string, deps: CliDeps): Promise<number> {
  const config = readConfig(deps);
  requireTenant(config, tenantId);
  setPaused(config as Config, tenantId, true, deps);
  deps.out(DE.cli.paused(tenantId));
  return 0;
}

async function resume(tenantId: string, deps: CliDeps): Promise<number> {
  const config = readConfig(deps);
  requireTenant(config, tenantId);
  setPaused(config as Config, tenantId, false, deps);
  // the marker is how a running program learns of it (it then also clears a safety brake); if none
  // runs, the marker waits and the next `run` acts on it right after it starts
  writeMarker(config as Config, tenantId, RESUME_MARKER);
  deps.out(DE.cli.resumed(tenantId));
  return 0;
}

/** Moves a corrupt state file aside and starts the next run with an empty base that only adds. */
async function repair(tenantId: string, deps: CliDeps): Promise<number> {
  const config = readConfig(deps);
  requireTenant(config, tenantId);
  const folder = tenantRoot(config as Config, tenantId);
  if (!existsSync(folder)) {
    deps.err(DE.cli.repairNoRoot(folder));
    return 1;
  }
  // never race a running program: it would overwrite the new state with its own
  const lock = deps.acquireLock();
  if (!lock.ok) {
    deps.err(DE.cli.repairDaemonRunning());
    return 1;
  }
  let moved: boolean;
  try {
    const dir = join(folder, STATE_DIR_NAME);
    const state = join(dir, STATE_FILE);
    moved = existsSync(state);
    mkdirSync(dir, { recursive: true });
    if (moved) {
      const stamp = new Date((deps.now ?? Date.now)()).toISOString().replace(/[:.]/g, '-');
      renameSync(state, `${state}.broken-${stamp}`);
    }
    const temp = `${state}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, base: [], names: [], refused: [], readOnly: [], firstRunAfterRepair: true }), { mode: 0o600 });
    renameSync(temp, state);
  } finally {
    lock.release();
  }
  deps.out(DE.cli.repaired(tenantId, moved));
  return 0;
}

function formatWhen(ms: number, now: number): string {
  const minutes = Math.round((now - ms) / 60_000);
  return minutes < 1 ? 'gerade eben' : `vor ${minutes} Min.`;
}

async function statusOfTenant(entry: TenantEntry, live: TenantStatusEntry | undefined, now: number, deps: CliDeps): Promise<void> {
  let keychain: KeychainState;
  try {
    keychain = await deps.keychainState(entry);
  } catch (error) {
    if (!(error instanceof KeychainUnavailableError)) throw error;
    keychain = 'locked';
  }
  let state: string;
  if (keychain === 'locked') state = DE.status.keychainLocked;
  else if (keychain === 'not-signed-in') state = DE.status.notSignedIn;
  else if (entry.paused) state = DE.status.pausedByYou;
  else if (!live) state = DE.status.notRunning;
  else if (live.paused) state = DE.status.paused[live.paused];
  else state = DE.status.running;
  deps.out(DE.status.tenant(entry.tenantId, entry.email, state));
  if (live?.error) deps.out(`  ${DE.status.problem(live.error)}`);
  if (live?.lastReconcileAt) deps.out(`  ${DE.status.lastRun(formatWhen(live.lastReconcileAt, now))}`);
  for (const [heading, paths] of [[DE.status.conflicts, live?.conflicts], [DE.status.rejected, live?.rejected], [DE.status.refused, live?.refused]] as const) {
    if (!paths?.length) continue;
    deps.out(`  ${heading}`);
    for (const p of paths) deps.out(DE.status.path(p));
  }
}

async function status(deps: CliDeps): Promise<number> {
  const config = readConfig(deps);
  if (!config || config.tenants.length === 0) {
    deps.out(DE.cli.noTenants);
    return 0;
  }
  const now = (deps.now ?? Date.now)();
  const alive = deps.isProcessAlive ?? ((pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } });
  const file = readStatusFile(deps.configPath, deps.home);
  const daemonUp = !!file && now - file.updatedAt < STATUS_FRESH_MS && alive(file.pid);
  if (!daemonUp) deps.out(DE.status.daemonDown);

  for (const entry of config.tenants) {
    try {
      await statusOfTenant(entry, daemonUp ? file?.tenants[entry.tenantId] : undefined, now, deps);
    } catch (error) {
      deps.out(DE.status.tenant(entry.tenantId, entry.email, DE.status.unknown(error instanceof Error ? error.message : String(error))));
    }
  }
  return 0;
}

async function install(deps: CliDeps): Promise<number> {
  try {
    const file = await installAgent({ home: deps.home, uid: deps.uid, launchctl: deps.launchctl, nodePath: deps.nodePath, scriptPath: deps.scriptPath, sleep: deps.sleep });
    deps.out(DE.cli.installed(file));
    return 0;
  } catch (error) {
    deps.err(error instanceof LaunchctlError ? DE.cli.launchctlFailed : DE.cli.installFailed(error instanceof Error ? error.message : String(error)));
    return 1;
  }
}

/** Runs a command. Returns the exit code; messages go through `deps`. */
export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
  const parsed = parseArgs(argv);
  if ('error' in parsed) {
    deps.err(parsed.error);
    return 2;
  }
  try {
    switch (parsed.command) {
      case 'help':
        deps.out(DE.usage);
        return 0;
      case 'login':
      case 'add-tenant':
        return await login(parsed, deps);
      case 'logout':
        return await logout(parsed.tenantId, deps);
      case 'pause':
        return await pause(parsed.tenantId, deps);
      case 'resume':
        return await resume(parsed.tenantId, deps);
      case 'repair':
        return await repair(parsed.tenantId, deps);
      case 'status':
        return await status(deps);
      case 'install':
        return await install(deps);
      case 'uninstall':
        await uninstallAgent({ home: deps.home, uid: deps.uid, launchctl: deps.launchctl });
        deps.out(DE.cli.uninstalled);
        return 0;
      case 'run':
      {
        const lock = deps.acquireLock();
        if (!lock.ok) {
          deps.err(DE.cli.alreadyRunning(lockPath(deps.configPath, deps.home)));
          return 1;
        }
        try {
          await deps.runDaemon();
        } finally {
          lock.release();
        }
        return 0;
      }
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      deps.err(error.message);
      return 1;
    }
    // never a stack trace on the terminal
    deps.err(DE.cli.unexpected(error instanceof Error ? error.message : String(error)));
    return 1;
  }
}
