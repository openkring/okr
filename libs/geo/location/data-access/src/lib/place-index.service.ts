import { isPlatformBrowser } from '@angular/common';
import { inject, Injectable, PLATFORM_ID } from '@angular/core';

import { matchPlaces, PlaceIndexEntry } from '@okr/location-util';

/** Client-side search over the static index of the shared places (`/assets/places/places-index.json`). */
@Injectable({ providedIn: 'root' })
export class PlaceIndexService {
  private readonly platformId = inject(PLATFORM_ID);
  private index?: Promise<PlaceIndexEntry[]>;

  /** Places matching the term; `[]` below 2 characters, on the server or when the index cannot be loaded. */
  public async search(term: string, limit?: number): Promise<PlaceIndexEntry[]> {
    if (!isPlatformBrowser(this.platformId) || term.trim().length < 2) return [];
    return matchPlaces(await this.load(), term, limit);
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
