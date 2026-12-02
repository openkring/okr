// apps/file-sync/src/keychain.ts
//
// The macOS Keychain through the `security` command (spec 1.190 §5.3, no new dependency). Always
// execFile with an argument array — never a shell string. The only secret stored is the serialized
// Firebase user (it carries the refresh token); never a password.
//
// The secret never appears in a process's arguments (readable from the process table while
// `security` runs): it is written as one command line to `security -i` on stdin. That line is
// limited to 4096 bytes — a longer one fails AND leaves a truncated item behind — so the secret
// is stored compressed and base64-encoded (ASCII only: nothing to quote, and `find -w` prints a
// non-ASCII value as hex), the line is refused up front when too long, and every write is read
// back and removed again when it does not match.
import { execFile } from 'node:child_process';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

import { DE } from './i18n/de';

export const KEYCHAIN_SERVICE = 'kring-file-sync';

/** `security` exits with 44 when the item does not exist. */
const ITEM_NOT_FOUND = 44;

/** `security -i` reads at most 4096 bytes per line, the newline included (measured on macOS 27). */
export const MAX_INTERACTIVE_LINE_BYTES = 4096;

/** Marks a stored value as `base64(deflateRaw(utf8))`; a value without it is the plain secret. */
const ENCODED_PREFIX = 'z1:';

/** Runs `security` with the given arguments (and optional stdin) and resolves with its stdout. */
export type SecurityRunner = (args: string[], input?: string) => Promise<string>;

export const runSecurity: SecurityRunner = (args, input) =>
  new Promise((resolve, reject) => {
    const child = execFile('/usr/bin/security', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) {
        // Never pass stderr/stdout on: a failing `add` could echo its arguments.
        reject(Object.assign(new Error(`security ${args[0]} failed`), { code: (error as { code?: unknown }).code }));
      } else {
        resolve(stdout);
      }
    });
    child.stdin?.on('error', () => undefined); // an early exit closes stdin; the exit code reports it
    child.stdin?.end(input ?? '');
  });

/**
 * One word for a `security -i` command line: in double quotes, with `\` and `"` escaped (the
 * tokenizer takes a backslash as «the next character literally»). A line break would end the
 * command early, so it is refused.
 */
export function quoteInteractive(word: string): string {
  if (/[\r\n\0]/.test(word)) throw new Error('keychain: a line break or NUL cannot be passed to security -i');
  return `"${word.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

export const keychainArgs = {
  get: (account: string): string[] => ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w'],
  /** Run as `security -i`; the command itself (with the secret) goes to stdin, see `keychainSetLine`. */
  set: (): string[] => ['-i'],
  delete: (account: string): string[] => ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account],
};

/** The stdin line for `security -i`. `-U` updates an existing item, so a second login replaces the first. */
export function keychainSetLine(account: string, stored: string): string {
  return `add-generic-password -U -s ${quoteInteractive(KEYCHAIN_SERVICE)} -a ${quoteInteractive(account)} -w ${quoteInteractive(stored)}\n`;
}

export function encodeSecret(secret: string): string {
  return ENCODED_PREFIX + deflateRawSync(Buffer.from(secret, 'utf8')).toString('base64');
}

export function decodeSecret(stored: string): string {
  return stored.startsWith(ENCODED_PREFIX) ? inflateRawSync(Buffer.from(stored.slice(ENCODED_PREFIX.length), 'base64')).toString('utf8') : stored;
}

/**
 * The Keychain could not be used (locked, access denied, `security` missing, …) — not the same as
 * «no item», which means «not signed in». The CLI shows it as «Schlüsselbund gesperrt».
 */
export class KeychainUnavailableError extends Error {
  public readonly code = 'keychain-unavailable' as const;

  public constructor(public readonly exitCode?: unknown, message: string = DE.keychain.unavailable) {
    super(message);
    this.name = 'KeychainUnavailableError';
  }
}

function isNotFound(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === ITEM_NOT_FOUND;
}

export async function keychainGet(account: string, run: SecurityRunner = runSecurity): Promise<string | undefined> {
  let raw: string;
  try {
    raw = (await run(keychainArgs.get(account))).replace(/\n$/, '');
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw new KeychainUnavailableError((error as { code?: unknown } | undefined)?.code);
  }
  try {
    return decodeSecret(raw);
  } catch {
    return undefined; // a damaged item (cut short) reads as «not signed in»: the next login replaces it
  }
}

export async function keychainSet(account: string, secret: string, run: SecurityRunner = runSecurity): Promise<void> {
  const line = keychainSetLine(account, encodeSecret(secret));
  if (Buffer.byteLength(line, 'utf8') > MAX_INTERACTIVE_LINE_BYTES) throw new KeychainUnavailableError(undefined, DE.keychain.tooLarge);
  await run(keychainArgs.set(), line);
  // `security -i` can report success for a line it cut short: only a value read back intact counts
  if ((await keychainGet(account, run)) !== secret) {
    await keychainDelete(account, run).catch(() => undefined);
    throw new KeychainUnavailableError();
  }
}

export async function keychainDelete(account: string, run: SecurityRunner = runSecurity): Promise<void> {
  try {
    await run(keychainArgs.delete(account));
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}
