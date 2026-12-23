import { inject, Injectable } from '@angular/core';

import { STORAGE } from '@okr/shared-config';
import { PlaceCredit, wikimediaQid } from '@okr/location-util';

const CREDITS_PATH = 'general/wikimedia/credits.json';

/**
 * The picture credits of the Wikimedia avatars of shared places (spec 1.229 §8.2).
 * `credits.json` is fetched at most once per session; a missing or unreadable file, or a missing
 * entry, simply yields no credit — nothing is shown to the user and nothing is thrown.
 */
@Injectable({ providedIn: 'root' })
export class PlaceCreditsService {
  private readonly storage = inject(STORAGE);
  private credits?: Promise<Record<string, PlaceCredit>>;

  /** The credit of an avatar under `general/wikimedia/`, undefined for any other picture or an unknown one. */
  public async credit(avatarStoragePath: string | undefined): Promise<PlaceCredit | undefined> {
    const qid = wikimediaQid(avatarStoragePath);
    if (!qid) return undefined;
    const entry = (await this.load())[qid];
    return entry?.author && entry.licence && entry.licenceUrl ? entry : undefined;
  }

  private load(): Promise<Record<string, PlaceCredit>> {
    this.credits ??= (async () => {
      try {
        const { getDownloadURL, ref } = await import('firebase/storage');
        const url = await getDownloadURL(ref(await this.storage(), CREDITS_PATH));
        const response = await fetch(url);
        if (!response.ok) return {};
        const json: unknown = await response.json();
        return json && typeof json === 'object' ? json as Record<string, PlaceCredit> : {};
      } catch {
        return {};
      }
    })();
    return this.credits;
  }
}
