import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type CliDeps, type KeychainState, parseArgs, runCli } from './cli';
import { type TenantEntry } from './config';
import { statusFilePath } from './daemon';
import { KeychainUnavailableError } from './keychain';
import { acquireLock, lockPath } from './lock';
import { DE } from './i18n/de';
import { DEFAULT_WEB_CONFIG } from './web-config';

const FIREBASE = { apiKey: 'k', authDomain: 'a.firebaseapp.com', projectId: 'p', storageBucket: 'b.appspot.com', appId: '1:2:web:3' };

let home: string;
let out: string[];
let err: string[];
let signedIn: { entry: TenantEntry; password: string }[];
let password: string;
let codesUsed: { entry: Omit<TenantEntry, 'email'>; code: string }[];
let keychain: KeychainState;
let launchctl: string[][];
let now: number;
const LIVE_PID = 99999;
const holdLock = (pid: number) => {
  mkdirSync(path.dirname(lockPath(configPath(), home)), { recursive: true });
  writeFileSync(lockPath(configPath(), home), JSON.stringify({ pid, startedAt: 1 }));
};

const configPath = () => path.join(home, 'cfg/file-sync.json');
const root = () => path.join(home, 'Kring');

function deps(extra: Partial<CliDeps> = {}): CliDeps {
  return {
    home,
    configPath: configPath(),
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    readPassword: async () => password,
    signIn: async (entry, pw) => void signedIn.push({ entry, password: pw }),
    signInWithCode: async (entry, code) => {
      codesUsed.push({ entry, code });
      return 'hans@x.ch';
    },
    keychainState: async () => keychain,
    deleteLogin: async () => undefined,
    runDaemon: async () => undefined,
    acquireLock: () => acquireLock(lockPath(configPath(), home), { isAlive: (pid) => pid === LIVE_PID }),
    launchctl: async (a) => {
      launchctl.push(a);
      if (a[0] === 'print') throw new Error('not loaded'); // the old agent is gone at once
    },
    sleep: async () => undefined,
    uid: 501,
    nodePath: '/n/node',
    scriptPath: '/s/main.js',
    now: () => now,
    isProcessAlive: () => true,
    ...extra,
  };
}

const writeConfig = (tenants: unknown[]) => {
  mkdirSync(path.dirname(configPath()), { recursive: true });
  writeFileSync(configPath(), JSON.stringify({ root: root(), tenants }));
};
const tenant = (id: string, extra: object = {}) => ({ tenantId: id, email: `${id}@x.ch`, firebase: FIREBASE, ...extra });
const readConfig = () => JSON.parse(readFileSync(configPath(), 'utf8'));
const writeStatus = (tenants: object, extra: object = {}) =>
  writeFileSync(statusFilePath(configPath(), home), JSON.stringify({ pid: 1, updatedAt: now, tenants, ...extra }));

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'file-sync-cli-'));
  out = [];
  err = [];
  signedIn = [];
  codesUsed = [];
  password = 'geheim';
  keychain = 'signed-in';
  launchctl = [];
  now = 1_000_000_000_000;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('parseArgs', () => {
  it('knows every command', () => {
    expect(parseArgs([])).toEqual({ command: 'help' });
    expect(parseArgs(['--help'])).toEqual({ command: 'help' });
    for (const c of ['status', 'install', 'uninstall', 'run'] as const) expect(parseArgs([c])).toEqual({ command: c });
    for (const c of ['logout', 'pause', 'resume', 'repair'] as const) expect(parseArgs([c, 'scs'])).toEqual({ command: c, tenantId: 'scs' });
  });

  it('login takes tenant, email, and the web config by flag, with = or a space', () => {
    expect(parseArgs(['login', 'scs', 'a@x.ch', '--root', '~/K', '--api-key=k', '--project-id', 'p', '--firebase', 'f.json'])).toEqual({
      command: 'login', tenantId: 'scs', email: 'a@x.ch', flags: { root: '~/K', firebaseFile: 'f.json', firebase: { apiKey: 'k', projectId: 'p' } },
    });
  });

  it('refuses missing arguments, unknown flags and unknown commands in plain German', () => {
    expect(parseArgs(['login', 'scs'])).toEqual({ error: DE.cli.missingArgs('file-sync login <Mandant> --code <Code>') });
    expect(parseArgs(['login', 'scs', 'a@x.ch', '--code', 'K7QM-3XRT-P9WA'])).toEqual({ error: DE.cli.missingArgs('file-sync login <Mandant> --code <Code>') });
    expect(parseArgs(['pause'])).toEqual({ error: DE.cli.missingArgs('file-sync pause <Mandant>') });
    expect(parseArgs(['login', 'scs', 'a@x.ch', '--password', 'x'])).toEqual({ error: DE.cli.unknownFlag('--password') });
    expect(parseArgs(['login', 'scs', 'a@x.ch', '--root'])).toEqual({ error: DE.cli.flagNeedsValue('--root') });
    expect(parseArgs(['frobnicate'])).toEqual({ error: DE.unknownCommand('frobnicate') });
  });
});

describe('login with a code from the app', () => {
  const flags = () => ['--api-key', 'k', '--auth-domain', 'a.firebaseapp.com', '--project-id', 'p', '--storage-bucket', 'b.appspot.com', '--app-id', '1:2:web:3', '--root', root()];

  it('takes the tenant and the code, no email and no password', () => {
    expect(parseArgs(['login', 'scs', '--code', 'K7QM-3XRT-P9WA'])).toEqual({
      command: 'login', tenantId: 'scs', email: '', flags: { root: undefined, firebaseFile: undefined, code: 'K7QM-3XRT-P9WA', firebase: {} },
    });
  });

  it('signs in with the code, stores the email the code belongs to, and never asks for a password', async () => {
    password = '';
    expect(await runCli(['login', 'scs', '--code', 'K7QM-3XRT-P9WA', ...flags()], deps())).toBe(0);
    expect(codesUsed).toEqual([{ entry: { tenantId: 'scs', firebase: FIREBASE }, code: 'K7QM-3XRT-P9WA' }]);
    expect(signedIn).toEqual([]);
    expect(readConfig()).toEqual({ root: root(), tenants: [{ tenantId: 'scs', email: 'hans@x.ch', firebase: FIREBASE }] });
    expect(existsSync(path.join(root(), 'scs'))).toBe(true);
  });

  it('login without --firebase uses the built-in config', async () => {
    expect(await runCli(['login', 'scs', '--code', 'K7QM-3XRT-P9WA', '--root', root()], deps())).toBe(0);
    expect(codesUsed).toEqual([{ entry: { tenantId: 'scs', firebase: DEFAULT_WEB_CONFIG }, code: 'K7QM-3XRT-P9WA' }]);
    expect(readConfig().tenants[0].firebase).toEqual(DEFAULT_WEB_CONFIG);
  });

  it('stored config wins over the built-in one', async () => {
    writeConfig([tenant('scs', { firebase: { ...FIREBASE, apiKey: 'stored' } })]);
    expect(await runCli(['login', 'scs', '--code', 'K7QM-3XRT-P9WA'], deps())).toBe(0);
    expect(readConfig().tenants[0].firebase).toEqual({ ...FIREBASE, apiKey: 'stored' });
  });

  it('flags win over the built-in config, the rest comes from it', async () => {
    expect(await runCli(['login', 'scs', '--code', 'K7QM-3XRT-P9WA', '--api-key', 'k', '--project-id', 'p', '--root', root()], deps())).toBe(0);
    expect(readConfig().tenants[0].firebase).toEqual({ ...DEFAULT_WEB_CONFIG, apiKey: 'k', projectId: 'p' });
  });

  it('checks the settings before the code is used up', async () => {
    expect(await runCli(['login', 'scs', '--code', 'K7QM-3XRT-P9WA', '--root', 'relativ/pfad'], deps())).toBe(1);
    expect(codesUsed).toEqual([]);
  });

  it.each([
    ['code/not-found', DE.cli.codeUnknown],
    ['code/invalid-argument', DE.cli.codeUnknown],
    ['code/deadline-exceeded', DE.cli.codeExpired],
    ['code/permission-denied', DE.cli.codeNotAllowed],
    ['code/unreachable', DE.cli.loginUnreachable],
    ['code/server-error', DE.cli.codeServerError],
    ['code/unavailable', DE.cli.codeServerError],
    ['code/failed-precondition', DE.cli.codeNoEmail],
    ['code/resource-exhausted', DE.cli.codeThrottled],
  ])('%s: says so in plain words and writes nothing', async (code, text) => {
    const failing = deps({ signInWithCode: async () => { throw Object.assign(new Error('x'), { code }); } });
    expect(await runCli(['login', 'scs', '--code', 'K7QM-3XRT-P9WA', ...flags()], failing)).toBe(1);
    expect(err).toEqual([text]);
    expect(existsSync(configPath())).toBe(false);
  });

  it('a password login refused by App Check points to the code', async () => {
    const failing = deps({ signIn: async () => { throw Object.assign(new Error('x'), { code: 'auth/firebase-app-check-token-is-invalid.' }); } });
    expect(await runCli(['login', 'scs', 'anna@x.ch', ...flags()], failing)).toBe(1);
    expect(err).toEqual([DE.cli.loginNeedsCode]);
  });
});

describe('login', () => {
  const flagList = () => ['--api-key', 'k', '--auth-domain', 'a.firebaseapp.com', '--project-id', 'p', '--storage-bucket', 'b.appspot.com', '--app-id', '1:2:web:3', '--root', root()];

  it('signs in, writes the config entry, creates the tenant folder, and never stores the password', async () => {
    expect(await runCli(['login', 'scs', 'anna@x.ch', ...flagList()], deps())).toBe(0);
    expect(signedIn).toHaveLength(1);
    expect(signedIn[0].password).toBe('geheim');
    expect(readConfig()).toEqual({ root: root(), tenants: [{ tenantId: 'scs', email: 'anna@x.ch', firebase: FIREBASE }] });
    expect(existsSync(path.join(root(), 'scs'))).toBe(true);
    expect(readFileSync(configPath(), 'utf8')).not.toContain('geheim');
    expect([...out, ...err].join('\n')).not.toContain('geheim');
  });

  it('reads the web config from a JSON file, emulator hosts included', async () => {
    const file = path.join(home, 'web.json');
    writeFileSync(file, JSON.stringify({ ...FIREBASE, emulator: { auth: '127.0.0.1:9099' } }));
    expect(await runCli(['login', 'scs', 'anna@x.ch', '--firebase', file, '--root', root()], deps())).toBe(0);
    expect(readConfig().tenants[0].firebase.emulator).toEqual({ auth: '127.0.0.1:9099' });
  });

  it('a second login reuses the stored web config and keeps the other tenants', async () => {
    writeConfig([tenant('scs'), tenant('kring')]);
    expect(await runCli(['login', 'scs', 'neu@x.ch'], deps())).toBe(0);
    const tenants = readConfig().tenants;
    expect(tenants.map((t: TenantEntry) => [t.tenantId, t.email])).toEqual([['kring', 'kring@x.ch'], ['scs', 'neu@x.ch']]);
  });

  it('add-tenant refuses an existing tenant', async () => {
    writeConfig([tenant('scs')]);
    expect(await runCli(['add-tenant', 'scs', 'a@x.ch'], deps())).toBe(1);
    expect(err).toEqual([DE.cli.tenantExists('scs')]);
  });

  it('writes nothing when the sign-in fails, and says so without the Firebase text', async () => {
    const failing = deps({ signIn: async () => { throw Object.assign(new Error('boom geheim'), { code: 'auth/invalid-credential' }); } });
    expect(await runCli(['login', 'scs', 'anna@x.ch', ...flagList()], failing)).toBe(1);
    expect(err).toEqual([DE.cli.loginWrongCredentials]);
    expect(existsSync(configPath())).toBe(false);
    expect(existsSync(path.join(root(), 'scs'))).toBe(false);
  });

  it('a password login without web config uses the built-in one', async () => {
    expect(await runCli(['login', 'scs', 'anna@x.ch', '--root', root()], deps())).toBe(0);
    expect(signedIn).toEqual([{ entry: { tenantId: 'scs', email: 'anna@x.ch', firebase: DEFAULT_WEB_CONFIG }, password: 'geheim' }]);
  });

  it('refuses an empty password', async () => {
    password = '';
    expect(await runCli(['login', 'scs', 'anna@x.ch', ...flagList()], deps())).toBe(1);
    expect(err).toEqual([DE.cli.passwordEmpty]);
  });
});

describe('pause and resume', () => {
  it('pause sets the flag, resume clears it and leaves a marker for the running program', async () => {
    writeConfig([tenant('scs')]);
    mkdirSync(path.join(root(), 'scs'), { recursive: true });
    expect(await runCli(['pause', 'scs'], deps())).toBe(0);
    expect(readConfig().tenants[0].paused).toBe(true);
    expect(await runCli(['resume', 'scs'], deps())).toBe(0);
    expect(readConfig().tenants[0].paused).toBeUndefined();
    expect(existsSync(path.join(root(), 'scs/.file-sync/resume.request'))).toBe(true);
  });

  it('resume does not recreate a missing tenant folder', async () => {
    writeConfig([tenant('scs')]);
    expect(await runCli(['resume', 'scs'], deps())).toBe(0);
    expect(existsSync(path.join(root(), 'scs'))).toBe(false);
  });

  it('an unknown tenant is a plain message', async () => {
    writeConfig([tenant('scs')]);
    expect(await runCli(['pause', 'xyz'], deps())).toBe(1);
    expect(err).toEqual([DE.cli.unknownTenant('xyz')]);
  });
});

describe('repair', () => {
  it('moves a corrupt state file aside and starts over with an empty, add-only base', async () => {
    writeConfig([tenant('scs')]);
    const dir = path.join(root(), 'scs/.file-sync');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'state.json'), '{broken');
    expect(await runCli(['repair', 'scs'], deps())).toBe(0);
    const names = readdirSync(dir);
    expect(names.filter((n) => n.startsWith('state.json.broken-'))).toHaveLength(1);
    expect(readFileSync(path.join(dir, names.find((n) => n.startsWith('state.json.broken-')) as string), 'utf8')).toBe('{broken');
    expect(JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8'))).toEqual({ version: 1, base: [], names: [], refused: [], readOnly: [], firstRunAfterRepair: true });
    expect(existsSync(lockPath(configPath(), home))).toBe(false);
    expect(out).toEqual([DE.cli.repaired('scs', true)]);
  });

  it('refuses while a live program holds the lock, and touches nothing', async () => {
    writeConfig([tenant('scs')]);
    const dir = path.join(root(), 'scs/.file-sync');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'state.json'), '{broken');
    holdLock(LIVE_PID);
    expect(await runCli(['repair', 'scs'], deps())).toBe(1);
    expect(err).toEqual([DE.cli.repairDaemonRunning()]);
    expect(readFileSync(path.join(dir, 'state.json'), 'utf8')).toBe('{broken');
  });

  it('works over a stale lock and releases the lock afterwards', async () => {
    writeConfig([tenant('scs')]);
    mkdirSync(path.join(root(), 'scs'), { recursive: true });
    holdLock(12345);
    expect(await runCli(['repair', 'scs'], deps())).toBe(0);
    expect(existsSync(lockPath(configPath(), home))).toBe(false);
  });

  it('works without a state file, and refuses when the tenant folder is gone', async () => {
    writeConfig([tenant('scs')]);
    expect(await runCli(['repair', 'scs'], deps())).toBe(1);
    expect(err).toEqual([DE.cli.repairNoRoot(path.join(root(), 'scs'))]);
    mkdirSync(path.join(root(), 'scs'), { recursive: true });
    expect(await runCli(['repair', 'scs'], deps())).toBe(0);
    expect(existsSync(path.join(root(), 'scs/.file-sync/state.json'))).toBe(true);
  });
});

describe('status', () => {
  it('says the program is not running when there is no fresh status', async () => {
    writeConfig([tenant('scs')]);
    expect(await runCli(['status'], deps())).toBe(0);
    expect(out).toEqual([DE.status.daemonDown, DE.status.tenant('scs', 'scs@x.ch', DE.status.notRunning)]);
  });

  it('a stale status or a dead process does not count as running', async () => {
    writeConfig([tenant('scs')]);
    writeStatus({ scs: {} }, { updatedAt: now - 120_000 });
    await runCli(['status'], deps());
    expect(out[0]).toBe(DE.status.daemonDown);
    out.length = 0;
    writeStatus({ scs: {} });
    await runCli(['status'], deps({ isProcessAlive: () => false }));
    expect(out[0]).toBe(DE.status.daemonDown);
  });

  it('shows running, paused by you, and the engine pauses', async () => {
    writeConfig([tenant('scs'), tenant('kring', { paused: true }), tenant('a'), tenant('b'), tenant('c'), tenant('d')]);
    writeStatus({
      scs: { conflicts: [], rejected: [], refused: [] },
      a: { paused: 'brake', conflicts: [], rejected: [], refused: [] },
      b: { paused: 'root-missing', conflicts: [], rejected: [], refused: [] },
      c: { paused: 'disk-full', conflicts: [], rejected: [], refused: [] },
      d: { paused: 'state-corrupt', conflicts: [], rejected: [], refused: [] },
    });
    await runCli(['status'], deps());
    const line = (id: string) => out.find((l) => l.startsWith(`${id} (`));
    expect(line('scs')).toContain(DE.status.running);
    expect(line('kring')).toContain(DE.status.pausedByYou);
    expect(line('a')).toContain(DE.status.paused.brake);
    expect(line('b')).toContain(DE.status.paused['root-missing']);
    expect(line('c')).toContain(DE.status.paused['disk-full']);
    expect(line('d')).toContain(DE.status.paused['state-corrupt']);
    expect(out[0]).not.toBe(DE.status.daemonDown);
  });

  it('shows not signed in and a locked Keychain before anything else', async () => {
    writeConfig([tenant('scs')]);
    writeStatus({ scs: { conflicts: [], rejected: [], refused: [] } });
    keychain = 'not-signed-in';
    await runCli(['status'], deps());
    expect(out[0]).toContain(DE.status.notSignedIn);
    out.length = 0;
    keychain = 'locked';
    await runCli(['status'], deps());
    expect(out[0]).toContain(DE.status.keychainLocked);
  });

  it('lists conflicts, rejected and refused paths and the last error', async () => {
    writeConfig([tenant('scs')]);
    writeStatus({ scs: { error: 'Kring ist gerade nicht erreichbar.', lastReconcileAt: now - 5 * 60_000, conflicts: ['Vorstand/X'], rejected: ['bad/..'], refused: ['Vorstand/Y.txt'] } });
    await runCli(['status'], deps());
    const text = out.join('\n');
    expect(text).toContain(DE.status.problem('Kring ist gerade nicht erreichbar.'));
    expect(text).toContain(DE.status.lastRun('vor 5 Min.'));
    for (const heading of [DE.status.conflicts, DE.status.rejected, DE.status.refused]) expect(text).toContain(heading);
    for (const p of ['Vorstand/X', 'bad/..', 'Vorstand/Y.txt']) expect(text).toContain(DE.status.path(p));
  });
});

describe('status robustness', () => {
  it('a locked Keychain shows as such', async () => {
    writeConfig([tenant('scs')]);
    await runCli(['status'], deps({ keychainState: async () => { throw new KeychainUnavailableError(); } }));
    expect(out.join('\n')).toContain(DE.status.keychainLocked);
  });

  it('an unexpected error for one tenant becomes «unbekannt», the others are still shown', async () => {
    writeConfig([tenant('scs'), tenant('kring')]);
    const code = await runCli(['status'], deps({ keychainState: async (e) => { if (e.tenantId === 'scs') throw new Error('kaputt'); return 'signed-in'; } }));
    expect(code).toBe(0);
    expect(out).toContain(DE.status.tenant('scs', 'scs@x.ch', DE.status.unknown('kaputt')));
    expect(out.some((l) => l.startsWith('kring ('))).toBe(true);
  });

  it('an unexpected top-level error is one German line and exit 1, never a stack', async () => {
    writeConfig([tenant('scs')]);
    writeFileSync(statusFilePath(configPath(), home), '{}');
    const code = await runCli(['pause', 'scs'], deps({ configPath: path.join(home, 'cfg') })); // a directory: unreadable as a file
    expect(code).toBe(1);
    expect(err).toHaveLength(1);
    expect(err[0]).not.toContain('\n');
  });
});

describe('install and uninstall', () => {
  it('a plist that cannot be written has its own message, not the launchctl one', async () => {
    const blocked = path.join(home, 'blocked');
    writeFileSync(blocked, 'x');
    expect(await runCli(['install'], deps({ home: blocked }))).toBe(1);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain(DE.cli.installFailed('').trim());
    expect(err[0]).not.toBe(DE.cli.launchctlFailed);
  });

  it('install writes the agent under the given home and loads it; uninstall removes it', async () => {
    expect(await runCli(['install'], deps())).toBe(0);
    const plist = path.join(home, 'Library/LaunchAgents/ch.kring.file-sync.plist');
    expect(readFileSync(plist, 'utf8')).toContain('/n/node');
    expect(launchctl.map((c) => c[0])).toEqual(['bootout', 'print', 'bootstrap']);
    launchctl.length = 0;
    expect(await runCli(['uninstall'], deps())).toBe(0);
    expect(launchctl).toEqual([['bootout', 'gui/501/ch.kring.file-sync']]);
    expect(existsSync(plist)).toBe(false);
  });

  it('a failing launchctl bootstrap is a plain message', async () => {
    const failing = deps({ launchctl: async (a) => { if (a[0] === 'bootstrap' || a[0] === 'print') throw new Error('x'); } });
    expect(await runCli(['install'], failing)).toBe(1);
    expect(err).toEqual([DE.cli.launchctlFailed]);
  });
});

describe('run', () => {
  it('hands over to the daemon and releases the lock afterwards', async () => {
    let ran = false;
    expect(await runCli(['run'], deps({ runDaemon: async () => { ran = true; expect(existsSync(lockPath(configPath(), home))).toBe(true); } }))).toBe(0);
    expect(ran).toBe(true);
    expect(existsSync(lockPath(configPath(), home))).toBe(false);
  });

  it('refuses a second instance', async () => {
    holdLock(LIVE_PID);
    let ran = false;
    expect(await runCli(['run'], deps({ runDaemon: async () => void (ran = true) }))).toBe(1);
    expect(ran).toBe(false);
    expect(err).toEqual([DE.cli.alreadyRunning(lockPath(configPath(), home))]);
    expect(err[0]).toContain(lockPath(configPath(), home));
  });

  it('takes over the lock of a process that is gone', async () => {
    holdLock(12345);
    let ran = false;
    expect(await runCli(['run'], deps({ runDaemon: async () => void (ran = true) }))).toBe(0);
    expect(ran).toBe(true);
  });
});

describe('texts (M6)', () => {
  /** Every user-visible string of DE, functions called with sample arguments. */
  function leaves(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (typeof value === 'function') return [String((value as (...a: unknown[]) => unknown)('/x/file-sync.lock', 'x', 'y'))];
    if (value && typeof value === 'object') return Object.values(value).flatMap(leaves);
    return [];
  }

  it('use no technical jargon', () => {
    for (const text of leaves(DE)) expect(text).not.toMatch(/Prozess|launchctl|Token|Keychain|JSON|SSH|bootout/);
  });

  it('tell how to stop the sync before a repair in plain words', () => {
    expect(DE.cli.repairDaemonRunning()).toContain('file-sync uninstall');
  });
});
