import { describe, expect, it } from 'vitest';

import { CALENDAR_NAME_MAX, defaultIsPublic, EXTERNAL_URL_SCHEME_ERROR, externalCalendarSuite, ExternalCalendarSubscribeData } from './external-calendar.validations';

function data(overrides: Partial<ExternalCalendarSubscribeData> = {}): ExternalCalendarSubscribeData {
  return { url: 'https://example.ch/cal.ics', name: 'Regatten', owner: 'tenant', isPublic: true, ...overrides };
}

describe('externalCalendarSuite', () => {
  it('accepts a complete https subscription', () => {
    expect(externalCalendarSuite(data()).isValid()).toBe(true);
  });

  it('rejects an empty address', () => {
    expect(externalCalendarSuite(data({ url: '' })).getErrors('url').length).toBeGreaterThan(0);
  });

  it('rejects an address that is neither https nor webcal', () => {
    expect(externalCalendarSuite(data({ url: 'ftp://x' })).getErrors('url')).toContain(EXTERNAL_URL_SCHEME_ERROR);
    expect(externalCalendarSuite(data({ url: 'http://a.ch/x' })).getErrors('url')).toContain(EXTERNAL_URL_SCHEME_ERROR);
  });

  it('accepts a webcal address, in any letter case of the scheme', () => {
    expect(externalCalendarSuite(data({ url: 'webcal://a.ch/x' })).getErrors('url')).toEqual([]);
    expect(externalCalendarSuite(data({ url: '  WEBCAL://a.ch/x ' })).getErrors('url')).toEqual([]);
  });

  it('rejects an empty name', () => {
    expect(externalCalendarSuite(data({ name: '' })).getErrors('name').length).toBeGreaterThan(0);
    expect(externalCalendarSuite(data({ name: '   ' })).getErrors('name').length).toBeGreaterThan(0);
  });

  it('rejects a name longer than the calendar name limit', () => {
    expect(externalCalendarSuite(data({ name: 'x'.repeat(CALENDAR_NAME_MAX + 1) })).getErrors('name')).toContain('tooLong');
    expect(externalCalendarSuite(data({ name: 'x'.repeat(CALENDAR_NAME_MAX) })).getErrors('name')).toEqual([]);
  });

  it('demands an owner', () => {
    expect(externalCalendarSuite(data({ owner: '' })).getErrors('owner').length).toBeGreaterThan(0);
  });
});

describe('defaultIsPublic', () => {
  it('is tenant-wide for the tenant and group-only for a group', () => {
    expect(defaultIsPublic('tenant')).toBe(true);
    expect(defaultIsPublic('group.g1')).toBe(false);
  });
});
