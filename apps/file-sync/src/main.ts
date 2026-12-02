// apps/file-sync/src/main.ts
//
// Entry point of the macOS file sync (spec 1.190). Wires the real terminal, Keychain, Firebase and
// launchctl into the commands of cli.ts.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runCli, type CliDeps } from './cli';
import { DEFAULT_CONFIG_PATH, keychainAccount, type TenantEntry } from './config';
import { startDaemon } from './daemon';
import { TenantSync } from './engine/tenant-sync';
import { keychainDelete, keychainGet } from './keychain';
import { createLocalAdapter } from './local/local-adapter';
import { acquireLock, lockPath } from './lock';
import { createLogger } from './log';
import { readPassword } from './prompt';
import { openSession, redeemLoginCode, signIn, signInWithLoginToken } from './remote/firebase';
import { FirebaseRemoteAdapter } from './remote/remote-adapter';

const home = homedir();
const logger = createLogger();

const deps: CliDeps = {
  home,
  configPath: DEFAULT_CONFIG_PATH,
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  readPassword: (prompt) => readPassword(prompt),
  async signIn(entry: TenantEntry, password: string) {
    const session = openSession(entry);
    try {
      await signIn(session, entry.email, password);
    } finally {
      await session.close();
    }
  },
  async signInWithCode(entry, code) {
    const redeemed = await redeemLoginCode(entry.firebase, entry.tenantId, code);
    const session = openSession({ ...entry, email: redeemed.email }, { bootstrapAppCheck: redeemed.appCheck });
    try {
      await signInWithLoginToken(session, redeemed.customToken);
    } finally {
      await session.close();
    }
    return redeemed.email;
  },
  async keychainState(entry) {
    return (await keychainGet(keychainAccount(entry))) === undefined ? 'not-signed-in' : 'signed-in';
  },
  acquireLock() {
    const lock = acquireLock(lockPath(DEFAULT_CONFIG_PATH, home));
    if (lock.ok) process.once('exit', lock.release);
    return lock;
  },
  deleteLogin: (entry) => keychainDelete(keychainAccount(entry)),
  uid: process.getuid?.() ?? 0,
  nodePath: process.execPath,
  scriptPath: fileURLToPath(import.meta.url),
  runDaemon: () =>
    new Promise<void>((resolve) => {
      const daemon = startDaemon({
        configPath: DEFAULT_CONFIG_PATH,
        home,
        logger,
        createSync: (entry, config, log) => {
          const session = openSession(entry);
          const sync = new TenantSync({
            tenantId: entry.tenantId,
            remote: new FirebaseRemoteAdapter(session),
            local: createLocalAdapter({ tenantRoot: join(config.root, entry.tenantId) }),
            log,
          });
          return { sync, close: () => session.close() };
        },
      });
      const stop = () => void daemon.stop().then(resolve);
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    }),
};

const code = await runCli(process.argv.slice(2), deps);
process.exit(code);
