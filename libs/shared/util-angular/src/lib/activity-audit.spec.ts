import { afterEach, describe, expect, it, vi } from 'vitest';
import { auditActivity, auditExport, createDeleteBuffer, isPiiRoute, setActivityAuditor } from './activity-audit';
import type { AuditActivity } from './activity-audit';

afterEach(() => {
  setActivityAuditor(undefined);
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('isPiiRoute', () => {
  it('matches a whole path segment of a PII route', () => {
    expect(isPiiRoute('/private/person/abc')).toBe(true);
    expect(isPiiRoute('/private/memberfees')).toBe(true);
  });

  it('does not match other routes or partial segments', () => {
    expect(isPiiRoute('/private/calendar')).toBe(false);
    expect(isPiiRoute('/private/personality')).toBe(false);
    expect(isPiiRoute('')).toBe(false);
  });
});

describe('auditActivity', () => {
  it('does nothing and does not throw before an auditor is set', () => {
    expect(() => auditActivity({ type: 'print' })).not.toThrow();
  });

  it('passes the activity to the auditor', () => {
    const seen: AuditActivity[] = [];
    setActivityAuditor(a => seen.push(a));
    auditActivity({ type: 'vaultUnlockFailed' });
    expect(seen).toEqual([{ type: 'vaultUnlockFailed' }]);
  });

  it('swallows an auditor that throws', () => {
    setActivityAuditor(() => { throw new Error('boom'); });
    expect(() => auditActivity({ type: 'print' })).not.toThrow();
  });
});

describe('auditExport', () => {
  it('falls back to feature unknown and the route PII flag without an audit', () => {
    window.history.replaceState(null, '', '/private/person/abc');
    const seen: AuditActivity[] = [];
    setActivityAuditor(a => seen.push(a));
    auditExport('csv', undefined, 3);
    expect(seen).toEqual([{ type: 'export', kind: 'csv', feature: 'unknown', pii: true, rows: 3 }]);
  });

  it('uses the given audit, its rows winning over the counted rows', () => {
    const seen: AuditActivity[] = [];
    setActivityAuditor(a => seen.push(a));
    auditExport('zip', { feature: 'persons', pii: false, rows: 7 }, 2);
    expect(seen).toEqual([{ type: 'export', kind: 'zip', feature: 'persons', pii: false, rows: 7 }]);
  });
});

describe('createDeleteBuffer', () => {
  it('flushes one call per collection after 10 s', () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const buffer = createDeleteBuffer(flush);
    buffer.add('persons');
    buffer.add('persons');
    buffer.add('bills');
    buffer.add('persons');
    vi.advanceTimersByTime(9_999);
    expect(flush).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(flush.mock.calls).toEqual([['persons', 3], ['bills', 1]]);
  });

  it('flushes at once when 50 deletes are buffered', () => {
    vi.useFakeTimers();
    const flush = vi.fn();
    const buffer = createDeleteBuffer(flush);
    for (let i = 0; i < 50; i++) buffer.add('persons');
    expect(flush.mock.calls).toEqual([['persons', 50]]);
    vi.advanceTimersByTime(10_000);
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('flushNow empties the buffer and a flush that throws does not escape', () => {
    vi.useFakeTimers();
    const flush = vi.fn(() => { throw new Error('boom'); });
    const buffer = createDeleteBuffer(flush);
    buffer.add('bills');
    expect(() => buffer.flushNow()).not.toThrow();
    expect(flush).toHaveBeenCalledWith('bills', 1);
    buffer.flushNow();
    expect(flush).toHaveBeenCalledTimes(1);
  });
});
