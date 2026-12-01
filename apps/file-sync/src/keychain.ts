// apps/file-sync/src/keychain.ts
//
// The macOS Keychain through the `security` command (spec 1.190 §5.3, no new dependency). Always
// execFile with an argument array — never a shell string. The only secret stored is the serialized
// Firebase user (it carries the refresh token); never a password.
import { execFile } from 'node:child_process';

import { DE } from './i18n/de';

export const KEYCHAIN_SERVICE = 'kring-file-sync';

/** `security` exits with 44 when the item does not exist. */
const ITEM_NOT_FOUND = 44;

/** Runs `security` with the given arguments and resolves with its stdout. */
export type SecurityRunner = (args: string[]) => Promise<string>;

export const runSecurity: SecurityRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile('/usr/bin/security', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) {
        // Never pass stderr/stdout on: a failing `add` could echo its arguments.
        reject(Object.assign(new Error(`security ${args[0]} failed`), { code: (error as { code?: unknown }).code }));
      } else {
        resolve(stdout);
      }
    });
  });

export const keychainArgs = {
  get: (account: string): string[] => ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w'],
  /** `-U` updates an existing item, so a second login replaces the first. */
  set: (account: string, secret: string): string[] => ['add-generic-password', '-U', '-s', KEYCHAIN_SERVICE, '-a', account, '-w', secret],
  delete: (account: string): string[] => ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account],
};

/**
 * The Keychain could not be used (locked, access denied, `security` missing, …) — not the same as
 * «no item», which means «not signed in». The CLI shows it as «Schlüsselbund gesperrt».
 */
export class KeychainUnavailableError extends Error {
  public readonly code = 'keychain-unavailable' as const;

  public constructor(public readonly exitCode?: unknown) {
    super(DE.keychain.unavailable);
    this.name = 'KeychainUnavailableError';
  }
}

function isNotFound(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === ITEM_NOT_FOUND;
}

export async function keychainGet(account: string, run: SecurityRunner = runSecurity): Promise<string | undefined> {
  try {
    return (await run(keychainArgs.get(account))).replace(/\n$/, '');
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw new KeychainUnavailableError((error as { code?: unknown } | undefined)?.code);
  }
}

export async function keychainSet(account: string, secret: string, run: SecurityRunner = runSecurity): Promise<void> {
  await run(keychainArgs.set(account, secret));
}

export async function keychainDelete(account: string, run: SecurityRunner = runSecurity): Promise<void> {
  try {
    await run(keychainArgs.delete(account));
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}
