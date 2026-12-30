import { beforeEach, describe, expect, it, vi } from 'vitest';
import { firstValueFrom, of } from 'rxjs';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {} }));

import { inject } from '@angular/core';
import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { NON_TRACKER_TRIP_TYPES } from '@okr/shared-models';
import { TripService } from './trip.service';

const typeFilter = { key: 'type', operator: 'in', value: NON_TRACKER_TRIP_TYPES };

describe('TripService queries', () => {
  const searchData = vi.fn();
  const getDataFromServerStrict = vi.fn();
  let service: TripService;

  beforeEach(() => {
    searchData.mockReset();
    getDataFromServerStrict.mockReset();
    (inject as ReturnType<typeof vi.fn>).mockImplementation((token: unknown) => {
      if (token === FirestoreService) return { searchData, getDataFromServerStrict };
      if (token === ENV) return { tenantId: 'scs' };
      if (token === I18nService) return { translateAll: () => ({}) };
      return undefined;
    });
    service = new TripService();
  });

  it('listRange bounds startDate and keeps the type filter the rules require', () => {
    service.listRange('20261101', '20261231');
    const [, query, orderBy, sortOrder] = searchData.mock.calls[0];
    expect(query).toContainEqual(typeFilter);
    expect(query).toContainEqual({ key: 'startDate', operator: '>=', value: '20261101' });
    expect(query).toContainEqual({ key: 'startDate', operator: '<=', value: '20261231' });
    expect([orderBy, sortOrder]).toEqual(['startDate', 'desc']);
  });

  it('listRange without an end stays open', () => {
    service.listRange('20261215');
    expect(searchData.mock.calls[0][1].filter((q: { key: string }) => q.key === 'startDate')).toHaveLength(1);
  });

  it('listRanges opens one query per range and merges them without duplicates', async () => {
    searchData.mockReturnValueOnce(of([{ okey: 'b' }, { okey: 'a' }])).mockReturnValueOnce(of([{ okey: 'a' }, { okey: 'c' }]));
    const trips = await firstValueFrom(service.listRanges([
      { from: '20261101', to: '20261231' }, { from: '20261001', to: '20261031' },
    ]));
    expect(searchData).toHaveBeenCalledTimes(2);
    expect(trips.map(t => t.okey)).toEqual(['b', 'a', 'c']);
  });

  it('listRanges without ranges loads every trip', () => {
    service.listRanges(undefined);
    expect(searchData.mock.calls[0][1].some((q: { key: string }) => q.key === 'startDate')).toBe(false);
  });

  it('listOpen asks for open trips of any date and keeps the type filter', () => {
    service.listOpen();
    const [, query, orderBy] = searchData.mock.calls[0];
    expect(query).toContainEqual(typeFilter);
    expect(query).toContainEqual({ key: 'state', operator: 'in', value: ['open', 'open.rev'] });
    expect(orderBy).toBe('none');
  });

  it('readForExport reads one year from the server, with the filter the rules require', async () => {
    getDataFromServerStrict.mockResolvedValue([]);
    await service.readForExport(2026);
    const [collection, query, orderBy, sortOrder] = getDataFromServerStrict.mock.calls[0];
    expect(collection).toBe('trips');
    expect(query).toContainEqual(typeFilter);
    expect(query).toContainEqual({ key: 'startDate', operator: '>=', value: '20260101' });
    expect(query).toContainEqual({ key: 'startDate', operator: '<=', value: '20261231' });
    expect([orderBy, sortOrder]).toEqual(['startDate', 'desc']); // the existing index; ascending has none
  });

  it('readForExport without a year has no date bound and passes an error on', async () => {
    getDataFromServerStrict.mockRejectedValue(new Error('offline'));
    await expect(service.readForExport()).rejects.toThrow('offline');
    expect(getDataFromServerStrict.mock.calls[0][1].some((q: { key: string }) => q.key === 'startDate')).toBe(false);
  });
});
