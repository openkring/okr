import { isPlatformBrowser } from '@angular/common';
import { inject, Injectable, PLATFORM_ID } from '@angular/core';

import { matchPlaces, nearestTown, PlaceIndexEntry, placeKeyMap } from '@okr/location-util';

/** Client-side search over the static index of the shared places (`/assets/places/places-index.json`). */
@Injectable({ providedIn: 'root' })
export class PlaceIndexService {
  private readonly platformId = inject(PLATFORM_ID);
  private index?: Promise<PlaceIndexEntry[]>;
  private byKeyMap?: Map<string, PlaceIndexEntry>;

  /** Places matching the term; `[]` below 2 characters, on the server or when the index cannot be loaded. */
  public async search(term: string, limit?: number): Promise<PlaceIndexEntry[]> {
    if (!isPlatformBrowser(this.platformId) || term.trim().length < 2) return [];
    return matchPlaces(await this.load(), term, limit);
  }

  /**
   * Index entries of the given place keys, matched by okey or canonical okey (`o`, an adopted place; the entry's `k`
   * is the stored okey); unknown keys are left out; `[]` on the server or when the index cannot be loaded.
   */
  public async byKey(keys: string[]): Promise<PlaceIndexEntry[]> {
    if (!isPlatformBrowser(this.platformId) || keys.length === 0) return [];
    const entries = await this.load();
    if (entries.length === 0) return [];
    this.byKeyMap ??= placeKeyMap(entries);
    return keys.map((k) => this.byKeyMap?.get(k)).filter((e): e is PlaceIndexEntry => !!e);
  }

  /** The shared town nearest to a coordinate within `maxKm`; undefined when there is none or the index cannot be loaded. */
  public async nearestTown(latitude: number, longitude: number, maxKm = 30): Promise<PlaceIndexEntry | undefined> {
    if (!isPlatformBrowser(this.platformId)) return undefined;
    return nearestTown(await this.load(), latitude, longitude, maxKm);
  }

  private load(): Promise<PlaceIndexEntry[]> {
    // memoised; a failed load is not cached, so the next search retries
    this.index ??= this.fetchIndex().then((entries) => {
      if (entries === undefined) this.index = undefined;
      return entries ?? [];
    });
    return this.index;
  }

  private async fetchIndex(): Promise<PlaceIndexEntry[] | undefined> {
    try {
      const res = await fetch('/assets/places/places-index.json');
      if (!res.ok) return undefined;
      const data: unknown = await res.json();
      return Array.isArray(data) ? (data as PlaceIndexEntry[]) : undefined;
    } catch {
      return undefined;
    }
  }
}
