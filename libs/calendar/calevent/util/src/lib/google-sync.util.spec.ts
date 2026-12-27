import { describe, expect, it } from 'vitest';

import {
  formatGoogleSyncedAt, GOOGLE_SYNC_ERROR_CODES, googleSyncErrorCode, googleSyncView, readGoogleSyncReturn,
} from './google-sync.util';

const GRANT = 'a'.repeat(20) + '_-' + 'Z'.repeat(21);

describe('readGoogleSyncReturn', () => {
  it('reads the grant of a successful return', () => {
    expect(readGoogleSyncReturn('?calsync=1', `#grant=${GRANT}`)).toEqual({ kind: 'grant', grant: GRANT });
  });

  it('reports a failed return', () => {
    expect(readGoogleSyncReturn('?calsync=0', '')).toEqual({ kind: 'failed' });
  });

  it('treats a successful return without a usable grant as failed', () => {
    expect(readGoogleSyncReturn('?calsync=1', '')).toEqual({ kind: 'failed' });
    expect(readGoogleSyncReturn('?calsync=1', '#grant=short')).toEqual({ kind: 'failed' });
    expect(readGoogleSyncReturn('?calsync=1', '#grant=%E0%A4%A')).toEqual({ kind: 'failed' });
  });

  it('leaves every other url alone, also the grant of another connect flow', () => {
    expect(readGoogleSyncReturn('', '')).toEqual({ kind: 'none' });
    expect(readGoogleSyncReturn('?connected=1', `#grant=${GRANT}`)).toEqual({ kind: 'none' });
    expect(readGoogleSyncReturn('?event=abc', '')).toEqual({ kind: 'none' });
  });
});

describe('googleSyncErrorCode', () => {
  it('takes the code from the server message key', () => {
    for (const code of GOOGLE_SYNC_ERROR_CODES) {
      expect(googleSyncErrorCode(`@calendar/calevent.sync.error.${code}`)).toBe(code);
    }
  });

  it('takes the code from a thrown callable error', () => {
    expect(googleSyncErrorCode(new Error('@calendar/calevent.sync.error.busy'))).toBe('busy');
  });

  it('answers failed for anything else', () => {
    expect(googleSyncErrorCode(new Error('deadline-exceeded'))).toBe('failed');
    expect(googleSyncErrorCode(new Error('internal'))).toBe('failed');
    expect(googleSyncErrorCode('@calendar/calevent.sync.error.nonsense')).toBe('failed');
    expect(googleSyncErrorCode(undefined)).toBe('failed');
  });
});

describe('googleSyncView', () => {
  it('is disconnected without a sync document', () => {
    expect(googleSyncView(undefined)).toBe('disconnected');
  });

  it('follows the state of the sync document', () => {
    expect(googleSyncView({ state: 'active' })).toBe('active');
    expect(googleSyncView({ state: 'error' })).toBe('error');
    expect(googleSyncView({ state: 'revoked' })).toBe('revoked');
  });
});

describe('formatGoogleSyncedAt', () => {
  it('shows date and time of the last run', () => {
    expect(formatGoogleSyncedAt('20261227143005')).toBe('27.12.2026 14:30');
  });

  it('is empty before the first run', () => {
    expect(formatGoogleSyncedAt('')).toBe('');
    expect(formatGoogleSyncedAt(undefined)).toBe('');
  });
});
