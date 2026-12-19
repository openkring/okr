import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AlertService } from '@okr/shared-util-angular';

import { GeocodingService } from './geocode.service';

const fns = vi.hoisted(() => ({ call: vi.fn(), httpsCallable: vi.fn() }));
vi.mock('firebase/functions', async (original) => ({
  ...(await original<typeof import('firebase/functions')>()), getFunctions: () => 'functions', httpsCallable: fns.httpsCallable,
}));
vi.mock('@okr/shared-config', async (original) => ({
  ...(await original<typeof import('@okr/shared-config')>()), activeFirebaseApp: () => 'app',
}));

describe('GeocodingService', () => {
  let service: GeocodingService;
  const alert = { error: vi.fn() };
  let consoleSpy: ReturnType<typeof vi.spyOn>[];

  beforeEach(() => {
    alert.error.mockReset();
    fns.call.mockReset();
    fns.httpsCallable.mockReset().mockReturnValue(fns.call);
    TestBed.configureTestingModule({ providers: [{ provide: AlertService, useValue: alert }] });
    service = TestBed.inject(GeocodingService);
    consoleSpy = [vi.spyOn(console, 'error'), vi.spyOn(console, 'log'), vi.spyOn(console, 'warn')];
  });

  afterEach(() => consoleSpy.forEach(s => s.mockRestore()));

  const answer = (data: { lat: number; lng: number } | null) => fns.call.mockResolvedValue({ data: { data } });

  describe('geocodeQuiet', () => {
    it('asks the Cloud Function and returns lat/lng', async () => {
      answer({ lat: 47.3, lng: 8.5 });
      expect(await service.geocodeQuiet('Seestrasse 1, Zürich')).toEqual({ lat: 47.3, lng: 8.5 });
      expect(fns.httpsCallable).toHaveBeenCalledWith('functions', 'geocodeAddress');
      expect(fns.call).toHaveBeenCalledWith({ address: 'Seestrasse 1, Zürich' });
    });

    it('returns undefined without alert or console output when nothing is found', async () => {
      answer(null);
      expect(await service.geocodeQuiet('Seestrasse 1, Zürich')).toBeUndefined();
      expect(alert.error).not.toHaveBeenCalled();
      consoleSpy.forEach(s => expect(s).not.toHaveBeenCalled());
    });

    it('returns undefined without alert or console output on an error', async () => {
      fns.call.mockRejectedValue(new Error('unavailable'));
      expect(await service.geocodeQuiet('Seestrasse 1, Zürich')).toBeUndefined();
      expect(alert.error).not.toHaveBeenCalled();
      consoleSpy.forEach(s => expect(s).not.toHaveBeenCalled());
    });

    it('returns undefined for an empty string without a request', async () => {
      expect(await service.geocodeQuiet('')).toBeUndefined();
      expect(fns.call).not.toHaveBeenCalled();
    });
  });

  describe('geocodeAddress', () => {
    it('alerts when nothing is found', async () => {
      answer(null);
      expect(await service.geocodeAddress('Nowhere')).toBeUndefined();
      expect(alert.error).toHaveBeenCalledWith('Address not found');
    });

    it('alerts once on an error', async () => {
      fns.call.mockRejectedValue(new Error('unavailable'));
      expect(await service.geocodeAddress('Nowhere')).toBeUndefined();
      expect(alert.error).toHaveBeenCalledTimes(1);
    });

    it('returns coordinates on success', async () => {
      answer({ lat: 1, lng: 2 });
      expect(await service.geocodeAddress('Seestrasse 1')).toEqual({ lat: 1, lng: 2 });
      expect(alert.error).not.toHaveBeenCalled();
    });
  });
});
