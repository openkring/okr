// apps/file-sync/src/local/macos.ts
//
// Finder Trash and notifications through `osascript` (no new dependency). Always execFile with an
// argument array; the file path and the notification text travel as separate arguments of the
// script (`item n of argv`), never inside the script string.
import { execFile } from 'node:child_process';

/** Runs `osascript` with the given arguments. */
export type OsascriptRunner = (args: string[]) => Promise<void>;

/** osascript failed; carries its trimmed stderr (a pending Automation prompt shows up as a timeout). */
export class OsascriptError extends Error {
  public constructor(
    message: string,
    public readonly stderr: string,
  ) {
    super(message);
    this.name = 'OsascriptError';
  }
}

/** Finder could not move the item to the Trash. */
export class TrashFailedError extends OsascriptError {
  public constructor(stderr: string) {
    super(`Could not move to the Trash: ${stderr}`, stderr);
    this.name = 'TrashFailedError';
  }
}

/** A pending Automation (TCC) prompt would block osascript forever. */
export const OSASCRIPT_TIMEOUT_MS = 30_000;

export const runOsascript: OsascriptRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', args, { encoding: 'utf8', timeout: OSASCRIPT_TIMEOUT_MS }, (error, _stdout, stderr) => {
      if (error) {
        const detail = String(stderr ?? '').trim() || (error.killed ? 'timeout' : String((error as { code?: unknown }).code ?? 'unknown'));
        reject(new OsascriptError(`osascript failed (${detail})`, detail));
      } else {
        resolve();
      }
    });
  });

export const osascriptArgs = {
  trash: (absPath: string): string[] => [
    '-e', 'on run argv',
    // POSIX file must be evaluated outside the Finder block: inside it Finder fails with -1728.
    '-e', 'set theFile to POSIX file (item 1 of argv)',
    '-e', 'tell application "Finder" to delete theFile',
    '-e', 'end run',
    '--',
    absPath,
  ],
  notify: (title: string, body: string): string[] => [
    '-e', 'on run argv',
    '-e', 'display notification (item 2 of argv) with title (item 1 of argv)',
    '-e', 'end run',
    '--',
    title,
    body,
  ],
};

export function moveToTrash(absPath: string, run: OsascriptRunner = runOsascript): Promise<void> {
  return run(osascriptArgs.trash(absPath)).catch((error: unknown) => {
    throw new TrashFailedError(error instanceof OsascriptError ? error.stderr : String(error));
  });
}

export function notify(title: string, body: string, run: OsascriptRunner = runOsascript): Promise<void> {
  return run(osascriptArgs.notify(title, body));
}
