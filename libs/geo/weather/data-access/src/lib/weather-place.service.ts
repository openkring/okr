import { Injectable, inject } from '@angular/core';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

import { ENV, activeFirebaseApp } from '@okr/shared-config';

/** `fetched`: forecast written now · `fresh`: a recent one exists · `failed`: the provider did not answer, the next run retries. */
export type WeatherPlaceStatus = 'fetched' | 'fresh' | 'failed';

/**
 * Wraps the `addWeatherPlace` callable («Orte ändern», 2026-12-21): the server tags the place for
 * the scheduled forecast and fetches it at once. The client still never talks to the provider and
 * never writes the `weather` collection.
 */
@Injectable({ providedIn: 'root' })
export class WeatherPlaceService {
  private readonly env = inject(ENV);

  private get functions() {
    const fns = getFunctions(activeFirebaseApp(), 'europe-west6');
    if (this.env.useEmulators) {
      try { connectFunctionsEmulator(fns, 'localhost', 5001); } catch { /* already connected */ }
    }
    return fns;
  }

  /** Rejects with the callable's error (e.g. `functions/failed-precondition` for a private address). */
  public async addPlace(locationKey: string): Promise<WeatherPlaceStatus> {
    const callable = httpsCallable<{ locationKey: string }, { status: WeatherPlaceStatus }>(this.functions, 'addWeatherPlace');
    return (await callable({ locationKey })).data.status;
  }
}
