// apps/file-sync/src/local/macos.ts
//
// Finder Trash and notifications through `osascript` (no new dependency). Always execFile with an
// argument array; the file path and the notification text travel as separate arguments of the
// script (`item n of argv`), never inside the script string.
import { execFile } from 'node:child_process';

/** Runs `osascript` with the given arguments. */
export type OsascriptRunner = (args: string[]) => Promise<void>;

export const runOsascript: OsascriptRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', args, { encoding: 'utf8' }, (error) => {
      if (error) {
        reject(new Error(`osascript failed (${String((error as { code?: unknown }).code ?? 'unknown')})`));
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
    absPath,
  ],
  notify: (title: string, body: string): string[] => [
    '-e', 'on run argv',
    '-e', 'display notification (item 2 of argv) with title (item 1 of argv)',
    '-e', 'end run',
    title,
    body,
  ],
};

export function moveToTrash(absPath: string, run: OsascriptRunner = runOsascript): Promise<void> {
  return run(osascriptArgs.trash(absPath));
}

export function notify(title: string, body: string, run: OsascriptRunner = runOsascript): Promise<void> {
  return run(osascriptArgs.notify(title, body));
}
