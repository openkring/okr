import { inject } from '@angular/core';
import { patchState, signalStore, withMethods, withProps, withState } from '@ngrx/signals';

import { I18nService } from '@okr/shared-i18n';
import { FlightInfoResponse, FlightTrackerService } from '@okr/mobility-flighttracker-data-access';
import { AirTraffic, airTrafficCell, FLIGHTTRACKER_I18N_KEYS, FlighttrackerI18n, isSameCell } from '@okr/mobility-flighttracker-util';
export type { FlighttrackerI18n };

export type FlightTrackerState = {
  flightNumber: string;
  date: string;
  flightData: FlightInfoResponse | null;
  isLoading: boolean;
  error: string | null;
  airTraffic: AirTraffic | null;
  /** ISO time of the positions, as the data source gives it */
  airTrafficAt: string;
  /** `limit`: no request left today; `failed`: anything else. Positions already shown stay. */
  airTrafficError: '' | 'limit' | 'failed';
  /** where the member left the air traffic map */
  mapView: { lat: number; lng: number; zoom: number } | null;
};

const today = (): string => new Date().toISOString().split('T')[0];

const initialState: FlightTrackerState = {
  flightNumber: '',
  date: today(),
  flightData: null,
  isLoading: false,
  error: null,
  airTraffic: null,
  airTrafficAt: '',
  airTrafficError: '',
  mapView: null,
};

export const FlightTrackerStore = signalStore(
  withState(initialState),
  withProps(() => ({
    flightTrackerService: inject(FlightTrackerService),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(FLIGHTTRACKER_I18N_KEYS),
  })),
  withMethods((store) => {
    /** the last request for positions: guards against an answer for a region the member has left, and against asking twice */
    let requested: { cell: AirTraffic['center']; at: number } | undefined;
    return {
      setMapView(mapView: { lat: number; lng: number; zoom: number }): void {
        patchState(store, { mapView });
      },

      /** The aircraft around a position; asks only for a new region or when the last request is `maxAgeMs` old. */
      async loadAirTraffic(lat: number, lng: number, maxAgeMs: number): Promise<void> {
        const cell = airTrafficCell(lat, lng);
        if (!cell) return;
        const now = Date.now();
        // a timer may fire a moment early
        if (requested && isSameCell(requested.cell, cell) && now - requested.at < maxAgeMs - 1000) return;
        const request = requested = { cell, at: now };
        try {
          const result = await store.flightTrackerService.getAirTraffic(cell);
          if (requested !== request) return;
          patchState(store, { airTraffic: result.data, airTrafficAt: result.sourceTimestamp ?? '', airTrafficError: '' });
        } catch (err: unknown) {
          if (requested !== request) return;
          console.warn('FlightTrackerStore: air traffic not loaded', err);
          // the per-minute limit has the same code, but passes by itself: only the daily one is worth its own text
          const { code, message } = (err ?? {}) as { code?: string; message?: string };
          const isLimit = code === 'functions/resource-exhausted' && !!message?.startsWith('Daily cap');
          patchState(store, { airTrafficError: isLimit ? 'limit' : 'failed' });
        }
      },
    };
  }),
  withMethods((store) => ({
    setFlightNumber(flightNumber: string): void {
      patchState(store, { flightNumber });
    },

    setDate(date: string): void {
      patchState(store, { date });
    },

    async search(): Promise<void> {
      if (!store.flightNumber().trim()) return;
      patchState(store, { isLoading: true, error: null, flightData: null });
      try {
        const data = await store.flightTrackerService.getFlightInfo(
          store.flightNumber().trim(),
          store.date()
        );
        patchState(store, { flightData: data, isLoading: false });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : store.i18n.errorGeneric();
        patchState(store, { error: message, isLoading: false });
      }
    },

    async reload(): Promise<void> {
      return this.search();
    },
  }))
);
