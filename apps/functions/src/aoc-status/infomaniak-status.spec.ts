import { describe, expect, it } from 'vitest';
import { parseInfomaniakReachability, withInfomaniak } from './infomaniak-status';

describe('parseInfomaniakReachability', () => {
  it('is ok when the list call worked', () => {
    expect(parseInfomaniakReachability({ ok: true })).toEqual({ level: 'ok' });
  });
  it('is unknown, not an error, while no hosting is configured', () => {
    expect(parseInfomaniakReachability({ notConfigured: true })).toEqual({ level: 'unknown', detail: 'nicht eingerichtet' });
  });
  it('is down with the code when the call failed', () => {
    expect(parseInfomaniakReachability({ error: '401' })).toEqual({ level: 'down', detail: 'Fehler 401' });
  });
  it('is unknown without a probe', () => {
    expect(parseInfomaniakReachability(undefined)).toEqual({ level: 'unknown' });
  });
});

describe('withInfomaniak', () => {
  it('adds the row and keeps the others', () => {
    const result = withInfomaniak({ checkedAt: 'x', services: { a: { parts: {} } } }, { ok: true });
    expect(result.services['a']).toEqual({ parts: {} });
    expect(result.services['infomaniak']).toEqual({ parts: { Erreichbarkeit: { level: 'ok' } } });
  });
});
