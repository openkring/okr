import { CalendarSyncModel } from '@okr/shared-models';
import { convertDateFormatToString, DateFormat } from '@okr/shared-util-core';

/** The codes of the `calendarSync` callable's errors (apps/functions google-sync/callable.ts CALSYNC_ERROR). */
export const GOOGLE_SYNC_ERROR_CODES = ['notAllowed', 'invalid', 'grantInvalid', 'reconnect', 'busy', 'failed'] as const;

export type GoogleSyncErrorCode = typeof GOOGLE_SYNC_ERROR_CODES[number];

/** What the OAuth return url (`?calsync=1#grant=<code>` or `?calsync=0`) asks the calendar page to do. */
export type GoogleSyncReturn = { kind: 'none' } | { kind: 'failed' } | { kind: 'grant'; grant: string };

export type GoogleSyncView = 'disconnected' | CalendarSyncModel['state'];

const GRANT_RE = /^[A-Za-z0-9_-]{43}$/;

/** Only a url with `calsync` is ours: the grant of the Drive connect flow stays untouched. */
export function readGoogleSyncReturn(search: string, hash: string): GoogleSyncReturn {
  const calsync = new URLSearchParams(search).get('calsync');
  if (calsync === null) return { kind: 'none' };
  const grant = new URLSearchParams(hash.replace(/^#/, '')).get('grant') ?? '';
  return calsync === '1' && GRANT_RE.test(grant) ? { kind: 'grant', grant } : { kind: 'failed' };
}

/**
 * The code of a server message (an i18n key, or the error that carries it). Only the last segment counts:
 * the client resolves its own labels. Anything unknown (offline, timeout, App Check) is `failed`.
 */
export function googleSyncErrorCode(error: unknown): GoogleSyncErrorCode {
  const message = typeof error === 'string' ? error : (error as { message?: unknown } | undefined)?.message;
  const code = typeof message === 'string' ? message.slice(message.lastIndexOf('.') + 1) : '';
  return GOOGLE_SYNC_ERROR_CODES.find(c => c === code) ?? 'failed';
}

export function googleSyncView(sync: Pick<CalendarSyncModel, 'state'> | undefined): GoogleSyncView {
  return sync ? sync.state : 'disconnected';
}

/** `syncedAt` (StoreDateTime, Zurich) as shown to the member; '' before the first run. */
export function formatGoogleSyncedAt(syncedAt: string | undefined): string {
  return syncedAt ? convertDateFormatToString(syncedAt, DateFormat.StoreDateTime, DateFormat.ViewDateTime) : '';
}
