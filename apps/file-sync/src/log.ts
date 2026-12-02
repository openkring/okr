// apps/file-sync/src/log.ts
//
// The log of the file sync (spec 1.190 §5.12): `~/Library/Logs/Kring/file-sync.log`, one line per
// action, rotated at 5 MB (the old file becomes `file-sync.log.1`). A line holds the time, the
// tenant and what happened — paths and document keys, never file contents, tokens or passwords.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const LOG_MAX_BYTES = 5 * 1024 * 1024;

export function logDir(home = homedir()): string {
  return join(home, 'Library', 'Logs', 'Kring');
}

export function logPath(home = homedir()): string {
  return join(logDir(home), 'file-sync.log');
}

export interface Logger {
  /** Appends `<ISO time> [<tenant>] <message>` as ONE line. Never throws: a full disk must not stop the sync. */
  line(tenantId: string, message: string): void;
}

export interface LoggerOptions {
  file?: string;
  maxBytes?: number;
  now?: () => Date;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const file = options.file ?? logPath();
  const maxBytes = options.maxBytes ?? LOG_MAX_BYTES;
  const now = options.now ?? (() => new Date());
  return {
    line(tenantId, message) {
      try {
        mkdirSync(dirname(file), { recursive: true });
        try {
          if (statSync(file).size >= maxBytes) renameSync(file, `${file}.1`);
        } catch {
          // no log file yet
        }
        const text = message.replace(/[\r\n]+/g, ' ');
        appendFileSync(file, `${now().toISOString()} [${tenantId}] ${text}\n`, { mode: 0o600 });
      } catch {
        // logging is best effort
      }
    },
  };
}
