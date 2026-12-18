import { Injector } from '@angular/core';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';

import { securityActivityQuery, securityEventListQuery, securityEventOpenQuery } from './security-event.query';
import { SecurityEventService } from './security-event.service';

const native = vi.hoisted(() => ({ isNative: false, open: vi.fn() }));
vi.mock('@capacitor/core', async (original) => ({
  ...(await original<typeof import('@capacitor/core')>()), Capacitor: { isNativePlatform: () => native.isNative },
}));
vi.mock('@capacitor/browser', () => ({ Browser: { open: native.open } }));

const fns = vi.hoisted(() => ({ call: vi.fn(), httpsCallable: vi.fn() }));
vi.mock('firebase/functions', async (original) => ({
  ...(await original<typeof import('firebase/functions')>()), getFunctions: () => 'functions', httpsCallable: fns.httpsCallable,
}));
vi.mock('@okr/shared-config', async (original) => ({
  ...(await original<typeof import('@okr/shared-config')>()), activeFirebaseApp: () => 'app',
}));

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
  beforeEach(() => {
    vi.clearAllMocks();
    native.isNative = false;
    fns.httpsCallable.mockReturnValue(fns.call);
  });

  function setup() {
    const searchData = vi.fn(() => of([]));
    const readModel = vi.fn(() => of(undefined));
    const searchDataWithMeta = vi.fn(() => of({ items: [], fromCache: false, failed: false }));
    const injector = Injector.create({
      providers: [
        { provide: ENV, useValue: { useEmulators: false } },
        { provide: FirestoreService, useValue: { searchData, readModel, searchDataWithMeta } },
        { provide: SecurityEventService, useClass: SecurityEventService },
      ],
    });
    return { service: injector.get(SecurityEventService), searchData, readModel, searchDataWithMeta };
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

  it('reads the lock live with its metadata, without an order (a lock doc may lack any field)', () => {
    const { service, searchDataWithMeta } = setup();
    service.lock();
    expect(searchDataWithMeta).toHaveBeenCalledWith('security', [], 'none');
  });

  it('sets the lock', async () => {
    fns.call.mockResolvedValue({ data: { ok: true, changed: false } });
    const { service } = setup();
    expect(await service.setLock({ readOnly: true, reason: 'Test' })).toEqual({ ok: true, changed: false });
    expect(fns.httpsCallable).toHaveBeenCalledWith('functions', 'setSecurityLock');
    expect(fns.call).toHaveBeenCalledWith({ readOnly: true, reason: 'Test' });
  });

  it('makes one report at a time, with the timeout of the function', async () => {
    let finish: (v: unknown) => void = () => undefined;
    fns.call.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { service } = setup();
    const first = service.exportReport('ev1');
    expect(service.isReportRunning()).toBe(true);
    expect(await service.exportReport('ev1')).toBeUndefined();
    finish({ data: { sha256: 'abc' } });
    expect(await first).toEqual({ sha256: 'abc' });
    expect(service.isReportRunning()).toBe(false);
    expect(fns.call).toHaveBeenCalledTimes(1);
    expect(fns.call).toHaveBeenCalledWith({ eventKeys: ['ev1'] });
    expect(fns.httpsCallable).toHaveBeenCalledWith('functions', 'exportSecurityReport', { timeout: 300_000 });
  });

  it('can make another report after a failed one', async () => {
    fns.call.mockRejectedValue(new Error('x'));
    const { service } = setup();
    await expect(service.exportReport('ev1')).rejects.toThrow('x');
    expect(service.isReportRunning()).toBe(false);
  });

  it('downloads in the same tab, in the native app through the in-app browser', async () => {
    const assign = vi.fn();
    vi.stubGlobal('window', { location: { assign } });
    try {
      const { service } = setup();
      await service.downloadReport('https://storage.googleapis.com/x');
      expect(assign).toHaveBeenCalledWith('https://storage.googleapis.com/x');
      expect(native.open).not.toHaveBeenCalled();
      native.isNative = true;
      await service.downloadReport('https://storage.googleapis.com/y');
      expect(native.open).toHaveBeenCalledWith({ url: 'https://storage.googleapis.com/y' });
      expect(assign).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
