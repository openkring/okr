import { describe, expect, it } from 'vitest';
import { SecurityActivityModel, SecurityEventModel } from '@okr/shared-models';

import {
  activityWindow, availableSecurityActions, collapseDeployActivities, createdAtBounds, needsSecurityConfirm, securityActionErrorKey, filterSecurityEvents, formatStoreDateTime, inputToStoreDate, newSecurityEventFilter,
  openSeverityCounts, securityEventSubject, severityColor, sortActivitiesNewestFirst, sortEventsNewestFirst,
  sortHistoryNewestFirst, storeDateToInput,
} from './security-event-list.util';

function ev(okey: string, patch: Partial<SecurityEventModel>): SecurityEventModel {
  return Object.assign(new SecurityEventModel('scs'), { okey }, patch);
}

const EVENTS = [
  ev('a', { createdAt: '20261201100000', severity: 'high', status: 'open', type: 'signInForeign', loginName: 'anna@example.ch', country: 'RU' }),
  ev('b', { createdAt: '20261210080000', severity: 'medium', status: 'open', type: 'exportBurst', loginName: 'beat@example.ch' }),
  ev('c', { createdAt: '20261205120000', severity: 'medium', status: 'acknowledged', type: 'signInForeign', ip: '203.0.113.9' }),
  ev('d', { createdAt: '20261130235959', severity: 'low', status: 'open', type: 'loginFailedBurst', ip: '198.51.100.1', asnOrg: 'Hosting AG' }),
  ev('e', { createdAt: '20261212090000', severity: 'high', status: 'falsePositive', type: 'impossibleTravel', uid: 'u-1' }),
];
const ALL = { severity: 'all', type: 'all', status: 'all', from: '', to: '', searchTerm: '' } as const;

describe('newSecurityEventFilter', () => {
  it('starts on the last 30 days with every select on all', () => {
    expect(newSecurityEventFilter(new Date(2026, 11, 14, 15, 0))).toEqual({ ...ALL, from: '20261114', to: '20261214' });
  });
});

describe('createdAtBounds', () => {
  it('spans whole days', () => {
    expect(createdAtBounds('20261201', '20261205')).toEqual({ min: '20261201000000', max: '20261205235959' });
  });
  it('leaves an empty end open', () => {
    expect(createdAtBounds('', '')).toEqual({ min: '', max: '' });
  });
});

describe('sortEventsNewestFirst', () => {
  it('orders by createdAt descending and does not mutate the input', () => {
    const input = [...EVENTS];
    expect(sortEventsNewestFirst(input).map((e) => e.okey)).toEqual(['e', 'b', 'c', 'a', 'd']);
    expect(input.map((e) => e.okey)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
  it('breaks ties by okey', () => {
    const same = [ev('y', { createdAt: '20261201000000' }), ev('x', { createdAt: '20261201000000' })];
    expect(sortEventsNewestFirst(same).map((e) => e.okey)).toEqual(['x', 'y']);
  });
});

describe('filterSecurityEvents', () => {
  it('returns everything newest first without filters', () => {
    expect(filterSecurityEvents(EVENTS, ALL).map((e) => e.okey)).toEqual(['e', 'b', 'c', 'a', 'd']);
  });
  it('filters by severity, type and status together', () => {
    expect(filterSecurityEvents(EVENTS, { ...ALL, severity: 'medium' }).map((e) => e.okey)).toEqual(['b', 'c']);
    expect(filterSecurityEvents(EVENTS, { ...ALL, type: 'signInForeign' }).map((e) => e.okey)).toEqual(['c', 'a']);
    expect(filterSecurityEvents(EVENTS, { ...ALL, status: 'open' }).map((e) => e.okey)).toEqual(['b', 'a', 'd']);
    expect(filterSecurityEvents(EVENTS, { ...ALL, type: 'signInForeign', status: 'open' }).map((e) => e.okey)).toEqual(['a']);
  });
  it('filters by date range, both days inclusive', () => {
    expect(filterSecurityEvents(EVENTS, { ...ALL, from: '20261201', to: '20261210' }).map((e) => e.okey)).toEqual(['b', 'c', 'a']);
    expect(filterSecurityEvents(EVENTS, { ...ALL, to: '20261130' }).map((e) => e.okey)).toEqual(['d']);
  });
  it('searches login name, ip and network, ignoring case', () => {
    expect(filterSecurityEvents(EVENTS, { ...ALL, searchTerm: 'ANNA' }).map((e) => e.okey)).toEqual(['a']);
    expect(filterSecurityEvents(EVENTS, { ...ALL, searchTerm: '203.0.113' }).map((e) => e.okey)).toEqual(['c']);
    expect(filterSecurityEvents(EVENTS, { ...ALL, searchTerm: ' hosting ' }).map((e) => e.okey)).toEqual(['d']);
  });
});

describe('openSeverityCounts', () => {
  it('counts only open high and medium events', () => {
    expect(openSeverityCounts(EVENTS)).toEqual({ high: 1, medium: 1 });
  });
  it('is zero for an empty list', () => {
    expect(openSeverityCounts([])).toEqual({ high: 0, medium: 0 });
  });
});

describe('severityColor', () => {
  it('maps each severity to an Ionic colour', () => {
    expect(['high', 'medium', 'low', 'info'].map((s) => severityColor(s as never))).toEqual(['danger', 'warning', 'primary', 'medium']);
  });
});

describe('securityEventSubject', () => {
  it('prefers the login name, then the ip, then the uid', () => {
    expect(securityEventSubject({ loginName: 'a@b.ch', ip: '1.2.3.4', uid: 'u' })).toBe('a@b.ch');
    expect(securityEventSubject({ loginName: '', ip: '1.2.3.4', uid: 'u' })).toBe('1.2.3.4');
    expect(securityEventSubject({ loginName: '', ip: '', uid: 'u' })).toBe('u');
  });
});

describe('activityWindow', () => {
  it('spans seven days on each side of createdAt', () => {
    expect(activityWindow('20261210120000')).toEqual({ from: '2026-12-03T12:00:00.000Z', to: '2026-12-17T12:00:00.000Z' });
  });
  it('is undefined for a malformed createdAt', () => {
    expect(activityWindow('')).toBeUndefined();
    expect(activityWindow('2026-12-10')).toBeUndefined();
  });
});

describe('sortHistoryNewestFirst / sortActivitiesNewestFirst', () => {
  it('orders history entries by at descending, then by id', () => {
    const entries = [
      { okey: '000001', at: '2026-12-10T08:00:00.000Z' },
      { okey: '000003', at: '2026-12-10T09:00:00.000Z' },
      { okey: '000002', at: '2026-12-10T09:00:00.000Z' },
    ];
    expect(sortHistoryNewestFirst(entries).map((e) => e.okey)).toEqual(['000003', '000002', '000001']);
  });
  it('orders activities by at descending', () => {
    const act = (okey: string, at: string) => Object.assign(new SecurityActivityModel('scs'), { okey, at });
    expect(sortActivitiesNewestFirst([act('1', '2026-12-01T00:00:00.000Z'), act('2', '2026-12-02T00:00:00.000Z')]).map((a) => a.okey))
      .toEqual(['2', '1']);
  });
});

describe('collapseDeployActivities', () => {
  const act = (okey: string, at: string, type: string, details: Record<string, string> = {}) =>
    Object.assign(new SecurityActivityModel('scs'), { okey, at, type, details });

  it('takes only infrastructure changes of a deploy window out of the rows', () => {
    const result = collapseDeployActivities([
      act('1', '2026-12-05T00:00:00.000Z', 'infraChange', { window: 'deploy' }),
      act('2', '2026-12-04T00:00:00.000Z', 'infraChange'),
      act('3', '2026-12-03T00:00:00.000Z', 'infraChange', { window: 'maintenance' }),
      act('4', '2026-12-02T00:00:00.000Z', 'ransomware', { window: 'deploy' }),
      act('5', '2026-12-01T00:00:00.000Z', 'infraChange', { window: 'deploy' }),
    ]);
    expect(result.rows.map((a) => a.okey)).toEqual(['2', '3', '4']);
    expect(result.deploys).toEqual({ count: 2, from: '2026-12-01T00:00:00.000Z', to: '2026-12-05T00:00:00.000Z' });
  });
  it('has no summary without deploys and survives missing details', () => {
    const legacy = Object.assign(act('1', '2026-12-05T00:00:00.000Z', 'infraChange'), { details: undefined });
    expect(collapseDeployActivities([legacy])).toEqual({ rows: [legacy], deploys: undefined });
    expect(collapseDeployActivities([])).toEqual({ rows: [], deploys: undefined });
  });
});

describe('date formatting', () => {
  it('formats a StoreDateTime', () => {
    expect(formatStoreDateTime('20261210083000')).toBe('10.12.2026 08:30');
    expect(formatStoreDateTime('x')).toBe('x');
  });
  it('converts between StoreDate and the date input', () => {
    expect(storeDateToInput('20261210')).toBe('2026-12-10');
    expect(storeDateToInput('')).toBe('');
    expect(inputToStoreDate('2026-12-10')).toBe('20261210');
    expect(inputToStoreDate(null)).toBe('');
  });
});

describe('availableSecurityActions', () => {
  it('offers everything on an open event of another user', () => {
    expect(availableSecurityActions({ status: 'open', uid: 'u-1', legalHold: false, type: 'signInForeign', country: 'US' }, 'op'))
      .toEqual(['acknowledge', 'falsePositive', 'note', 'forceLogout', 'disableAccount', 'legalHold']);
  });
  it('drops acknowledge once handled and falsePositive once marked', () => {
    expect(availableSecurityActions({ status: 'acknowledged', uid: 'u-1', legalHold: false, type: 'signInForeign', country: 'US' }, 'op'))
      .toEqual(['falsePositive', 'note', 'forceLogout', 'disableAccount', 'legalHold']);
    expect(availableSecurityActions({ status: 'falsePositive', uid: 'u-1', legalHold: false, type: 'signInForeign', country: 'US' }, 'op'))
      .toEqual(['note', 'forceLogout', 'disableAccount', 'legalHold']);
  });
  it('offers no account actions without a user or on the own account', () => {
    expect(availableSecurityActions({ status: 'open', uid: '', legalHold: false, type: 'signInForeign', country: 'US' }, 'op')).not.toContain('forceLogout');
    expect(availableSecurityActions({ status: 'open', uid: 'op', legalHold: false, type: 'signInForeign', country: 'US' }, 'op')).not.toContain('disableAccount');
  });
  it('offers releaseHold instead of legalHold while held', () => {
    const actions = availableSecurityActions({ status: 'actioned', uid: 'u-1', legalHold: true, type: 'signInForeign', country: 'US' }, 'op');
    expect(actions).toContain('releaseHold');
    expect(actions).not.toContain('legalHold');
  });
});

describe('availableSecurityActions: allowOnce', () => {
  const blocked = { status: 'open', uid: 'u-1', legalHold: false, type: 'blockedSignIn', country: 'BR' } as const;
  it('is offered on an open blocked sign-in with a user and a country, also on the own account', () => {
    expect(availableSecurityActions(blocked, 'op')[0]).toBe('allowOnce');
    expect(availableSecurityActions({ ...blocked, uid: 'op' }, 'op')).toContain('allowOnce');
  });
  it.each([{ status: 'actioned' }, { status: 'acknowledged' }, { uid: '' }, { country: '' }, { type: 'signInForeign' }] as const)('is not offered with %o', (over) => {
    expect(availableSecurityActions({ ...blocked, ...over }, 'op')).not.toContain('allowOnce');
  });
});

describe('needsSecurityConfirm', () => {
  it('asks before force logout, disable account and allowing a country only', () => {
    expect(['forceLogout', 'disableAccount', 'allowOnce', 'acknowledge', 'legalHold'].map((a) => needsSecurityConfirm(a as never)))
      .toEqual([true, true, true, false, false]);
  });
});

describe('securityActionErrorKey', () => {
  it('maps the callable error codes', () => {
    expect(securityActionErrorKey({ code: 'functions/permission-denied' })).toBe('result_denied');
    expect(securityActionErrorKey({ code: 'functions/not-found' })).toBe('result_not_found');
    expect(securityActionErrorKey({ code: 'functions/failed-precondition', message: 'you cannot lock yourself out' })).toBe('result_own_account');
    expect(securityActionErrorKey({ code: 'functions/failed-precondition', message: 'the event names no user' })).toBe('result_no_user');
    expect(securityActionErrorKey({ code: 'functions/failed-precondition', message: 'reauth-required' })).toBe('result_failed');
    expect(securityActionErrorKey({ code: 'functions/internal', message: 'forceLogout partial' })).toBe('result_partial');
    expect(securityActionErrorKey(new Error('offline'))).toBe('result_failed');
  });
});
