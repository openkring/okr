import { describe, expect, it } from 'vitest';

import { EXTERNAL_CALENDAR_ERROR_KEYS } from './calevent-i18n';
import { externalCalendarErrorCode, externalCalendarErrorCodeOfKey, externalCalendarHost, externalCalendarOwners } from './external-calendar.util';

describe('externalCalendarErrorCode', () => {
  it('reads the code from the HttpsError message', () => {
    expect(externalCalendarErrorCode({ code: 'functions/invalid-argument', message: 'not-a-calendar' })).toBe('not-a-calendar');
    expect(externalCalendarErrorCode({ code: 'functions/resource-exhausted', message: 'too-soon' })).toBe('too-soon');
  });

  it('falls back to unknown for anything else', () => {
    expect(externalCalendarErrorCode(new Error('Failed to fetch'))).toBe('unknown');
    expect(externalCalendarErrorCode(undefined)).toBe('unknown');
    expect(externalCalendarErrorCode('invalid-url')).toBe('unknown');
  });
});

describe('externalCalendarErrorCodeOfKey', () => {
  it('maps a stored sourceError key back to its code', () => {
    expect(externalCalendarErrorCodeOfKey('@calendar/calevent/feature.external.error.timeout')).toBe('timeout');
    expect(EXTERNAL_CALENDAR_ERROR_KEYS['timeout']).toBe('@calendar/calevent/feature.external.error.timeout');
  });

  it('gives undefined for no error and unknown for a foreign key', () => {
    expect(externalCalendarErrorCodeOfKey('')).toBeUndefined();
    expect(externalCalendarErrorCodeOfKey('@x.y')).toBe('unknown');
  });
});

describe('externalCalendarHost', () => {
  it('shows only the host of the display address', () => {
    expect(externalCalendarHost('https://calendar.google.com/…')).toBe('calendar.google.com');
    expect(externalCalendarHost('')).toBe('');
  });
});

describe('externalCalendarOwners', () => {
  const groups = [{ key: 'g1', name: 'Junioren' }, { key: 'bad.key', name: 'X' }];

  it('offers the tenant only to admin / privileged', () => {
    expect(externalCalendarOwners(true, 'Verein', groups)).toEqual([
      { key: 'tenant', label: 'Verein' }, { key: 'group.g1', label: 'Junioren' },
    ]);
    expect(externalCalendarOwners(false, 'Verein', groups)).toEqual([{ key: 'group.g1', label: 'Junioren' }]);
  });

  it('is empty for a user who may not subscribe', () => {
    expect(externalCalendarOwners(false, 'Verein', [])).toEqual([]);
  });
});
