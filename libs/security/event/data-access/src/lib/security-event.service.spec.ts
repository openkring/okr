import { Injector } from '@angular/core';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';

import { securityActivityQuery, securityEventListQuery, securityEventOpenQuery } from './security-event.query';
import { SecurityEventService } from './security-event.service';

const NONE = { status: 'all', severity: 'all', from: '', to: '' } as const;

describe('securityEventListQuery', () => {
  it('is empty without filters (orderBy createdAt alone)', () => {
    expect(securityEventListQuery(NONE)).toEqual([]);
  });

  it('bounds createdAt to whole days', () => {
    expect(securityEventListQuery({ ...NONE, from: '20261201', to: '20261214' })).toEqual([
      { key: 'createdAt', operator: '>=', value: '20261201000000' },
      { key: 'createdAt', operator: '<=', value: '20261214235959' },
    ]);
  });

  it('uses the status index when a status is chosen', () => {
    expect(securityEventListQuery({ ...NONE, status: 'open', from: '20261201' })).toEqual([
      { key: 'status', operator: '==', value: 'open' },
      { key: 'createdAt', operator: '>=', value: '20261201000000' },
    ]);
  });

  it('uses the severity index when only a severity is chosen', () => {
    expect(securityEventListQuery({ ...NONE, severity: 'high' })).toEqual([{ key: 'severity', operator: '==', value: 'high' }]);
  });

  it('never combines two equalities (no index for status + severity)', () => {
    const q = securityEventListQuery({ ...NONE, status: 'open', severity: 'high' });
    expect(q.filter((c) => c.operator === '==')).toEqual([{ key: 'status', operator: '==', value: 'open' }]);
  });
});

describe('securityEventOpenQuery / securityActivityQuery', () => {
  it('queries the open events', () => {
    expect(securityEventOpenQuery()).toEqual([{ key: 'status', operator: '==', value: 'open' }]);
  });

  it('queries one uid or ip in an ISO window', () => {
    expect(securityActivityQuery('uid', 'u-1', '2026-12-01T00:00:00.000Z', '2026-12-15T00:00:00.000Z')).toEqual([
      { key: 'uid', operator: '==', value: 'u-1' },
      { key: 'at', operator: '>=', value: '2026-12-01T00:00:00.000Z' },
      { key: 'at', operator: '<=', value: '2026-12-15T00:00:00.000Z' },
    ]);
    expect(securityActivityQuery('ip', '203.0.113.9', 'a', 'b')[0]).toEqual({ key: 'ip', operator: '==', value: '203.0.113.9' });
  });
});

describe('SecurityEventService', () => {
  function setup() {
    const searchData = vi.fn(() => of([]));
    const readModel = vi.fn(() => of(undefined));
    const injector = Injector.create({
      providers: [
        { provide: ENV, useValue: { useEmulators: false } },
        { provide: FirestoreService, useValue: { searchData, readModel } },
        { provide: SecurityEventService, useClass: SecurityEventService },
      ],
    });
    return { service: injector.get(SecurityEventService), searchData, readModel };
  }

  it('lists security-events newest first with the built query', () => {
    const { service, searchData } = setup();
    service.list({ ...NONE, severity: 'medium', from: '20261201' });
    expect(searchData).toHaveBeenCalledWith('security-events', [
      { key: 'severity', operator: '==', value: 'medium' },
      { key: 'createdAt', operator: '>=', value: '20261201000000' },
    ], 'createdAt', 'desc');
  });

  it('lists the open events for the header counts', () => {
    const { service, searchData } = setup();
    service.listOpen();
    expect(searchData).toHaveBeenCalledWith('security-events', [{ key: 'status', operator: '==', value: 'open' }], 'createdAt', 'desc');
  });

  it('reads the case history from the subcollection, newest first', () => {
    const { service, searchData } = setup();
    service.history('ev1');
    expect(searchData).toHaveBeenCalledWith('security-events/ev1/history', [], 'at', 'desc');
  });

  it('reads activities by uid and by ip', () => {
    const { service, searchData } = setup();
    service.activities('u-1', 'f', 't');
    expect(searchData).toHaveBeenLastCalledWith('security-activity', securityActivityQuery('uid', 'u-1', 'f', 't'), 'at', 'desc');
    service.activitiesByIp('1.2.3.4', 'f', 't');
    expect(searchData).toHaveBeenLastCalledWith('security-activity', securityActivityQuery('ip', '1.2.3.4', 'f', 't'), 'at', 'desc');
  });

  it('reads one event', () => {
    const { service, readModel } = setup();
    service.read('ev1');
    expect(readModel).toHaveBeenCalledWith('security-events', 'ev1');
  });
});
