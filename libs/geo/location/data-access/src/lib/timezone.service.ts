import { Injectable, inject } from '@angular/core';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

import { ENV, activeFirebaseApp } from '@okr/shared-config';

/**
 * Wraps the `getTimezone` callable (spec 3.65): coordinates in, IANA zone out (Google Time Zone API through the
 * gateway, cached per ~1 km). `LocationService` fills `LocationModel.timezone` with it on save, the Weltuhr for a
 * location saved before the field existed.
 */
@Injectable({ providedIn: 'root' })
export class TimezoneService {
  private readonly env = inject(ENV);

  private get functions() {
    const fns = getFunctions(activeFirebaseApp(), 'europe-west6');
    if (this.env.useEmulators) {
      try { connectFunctionsEmulator(fns, 'localhost', 5001); } catch { /* already connected */ }
    }
    return fns;
  }

  /** The zone of a coordinate, `undefined` for none (open sea, 0/0) — rejects when the service fails. */
  public async lookup(latitude: number, longitude: number): Promise<string | undefined> {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || (latitude === 0 && longitude === 0)) return undefined;
    const callable = httpsCallable<{ lat: number; lng: number }, { data: { timezone: string | null } }>(this.functions, 'getTimezone');
    const res = await callable({ lat: latitude, lng: longitude });
    return res.data.data.timezone ?? undefined;
  }

  /**
   * Best effort for the save path: sets `timezone` from the coordinates; never throws. `refresh` asks even when a
   * zone is set (an update may have moved the location) — a failed lookup keeps the zone it had.
   */
  public async fill(location: { latitude: number; longitude: number; timezone?: string }, refresh = false): Promise<void> {
    if (location.timezone && !refresh) return;
    try {
      const zone = await this.lookup(location.latitude, location.longitude);
      if (zone) location.timezone = zone;
      else if (!location.latitude && !location.longitude) location.timezone = ''; // coordinates removed
    } catch {
      // the zone is a convenience; a save must not fail over it — the Weltuhr asks again when it needs it
    }
  }
}
