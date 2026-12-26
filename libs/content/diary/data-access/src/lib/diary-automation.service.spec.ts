import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Geolocation } from '@capacitor/geolocation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlaceIndexService } from '@okr/location-data-access';
import { APP_STORE_MIN } from '@okr/shared-data-access';
import { clearOfflineSnapshots } from '@okr/shared-util-core';

import { DiaryAutomationService, deviceTimezone } from './diary-automation.service';
import { DiaryPositionService } from './diary-position.service';
import { DiarySourcesService } from './diary-sources.service';

vi.mock('@capacitor/geolocation', () => ({ Geolocation: { getCurrentPosition: vi.fn() } }));
vi.mock('@okr/location-data-access', () => ({ PlaceIndexService: class {} }));
vi.mock('./diary-position.service', () => ({ DiaryPositionService: class {} }));
vi.mock('./diary-sources.service', () => ({ DiarySourcesService: class {} }));

const KEY = 'okr.offline.user.diary-automation.u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}');
const source = (addLocation = true, timezone = deviceTimezone()) => ({
  okey: 'u1', tenants: ['bka'], authorKey: 'u1', from: '', to: '', pulls: [{ tenantId: 'scs', sources: ['tracker'] }],
  automation: { createEntry: false, entryTime: '06:00', addLocation, morningTime: '06:00', eveningTime: '22:00', timezone },
});

describe('DiaryAutomationService', () => {
  const read = vi.fn();
  const save = vi.fn();
  const record = vi.fn();
  const gps = vi.mocked(Geolocation.getCurrentPosition);
  const fbUser = signal<{ uid: string } | undefined>(undefined);
  let service: DiaryAutomationService;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2027, 0, 6, 7, 0));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    localStorage.clear();
    fbUser.set({ uid: 'u1' });
    read.mockReset().mockResolvedValue(source());
    save.mockReset().mockResolvedValue('u1');
    record.mockReset().mockResolvedValue(undefined);
    gps.mockReset().mockResolvedValue({ coords: { latitude: -51.7, longitude: -57.9, accuracy: 20 } } as never);
    TestBed.configureTestingModule({
      providers: [
        { provide: APP_STORE_MIN, useValue: { fbUser } },
        { provide: DiarySourcesService, useValue: { read, save } },
        { provide: DiaryPositionService, useValue: { record } },
        { provide: PlaceIndexService, useValue: { nearestTown: async () => ({ k: 'gn-1' }) } },
      ],
    });
    service = TestBed.inject(DiaryAutomationService);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('sends one reading per slot, and another in the evening', async () => {
    await service.run();
    await service.run();
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith([{ date: '20270106', latitude: -51.7, longitude: -57.9, placeKey: 'gn-1' }]);
    vi.setSystemTime(new Date(2027, 0, 6, 22, 5));
    await service.run();
    expect(record).toHaveBeenCalledTimes(2);
    expect(stored().queue).toEqual([]);
  });

  it('works offline from the stored settings and sends later', async () => {
    localStorage.setItem(KEY, JSON.stringify({ automation: source().automation, queue: [] }));
    read.mockRejectedValue(new Error('offline'));
    record.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'functions/unavailable' }));
    await service.run();
    expect(stored().queue).toHaveLength(1);
    await service.run();
    expect(record).toHaveBeenCalledTimes(2);
    expect(gps).toHaveBeenCalledTimes(1);
    expect(stored().queue).toEqual([]);
  });

  it('leaves no position on the phone after logout, even from a running pass', async () => {
    record.mockImplementationOnce(async () => {
      fbUser.set(undefined);
      clearOfflineSnapshots('user.');
      throw Object.assign(new Error('x'), { code: 'functions/unauthenticated' });
    });
    await service.run();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('drops readings the server will never accept', async () => {
    record.mockRejectedValue(Object.assign(new Error('x'), { code: 'functions/failed-precondition' }));
    await service.run();
    expect(stored().queue).toEqual([]);
  });

  it('keeps the slot open after a vague position', async () => {
    gps.mockResolvedValueOnce({ coords: { latitude: 0, longitude: 1, accuracy: 20_000 } } as never);
    await service.run();
    expect(record).not.toHaveBeenCalled();
    await service.run();
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('never asks for the position while places are switched off', async () => {
    read.mockResolvedValue(source(false));
    await service.run();
    expect(gps).not.toHaveBeenCalled();
  });

  it('stores the time zone of the phone and keeps the pulls', async () => {
    read.mockResolvedValue(source(true, 'Pacific/Kiritimati'));
    await service.run();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      pulls: source().pulls, automation: expect.objectContaining({ timezone: deviceTimezone() }),
    }));
  });
});
