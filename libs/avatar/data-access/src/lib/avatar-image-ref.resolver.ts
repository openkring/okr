import { inject, Injectable } from '@angular/core';
import { firstValueFrom, timeout } from 'rxjs';

import { ENV, ImageRefResolver } from '@okr/shared-config';
import { getSvgIconUrl, parseImageRef } from '@okr/shared-util-core';

import { AvatarService } from './avatar.service';

/** How long a lookup waits for the avatar read before it shows the default icon. */
const LOOKUP_TIMEOUT_MS = 5000;

/**
 * Resolves `avatar:<modelType>.<okey>` and `icon:<name>` image references (spec 1.200).
 * The avatar lookup reads the avatar cache signal, so a computed that calls resolve() re-runs once avatars load.
 */
@Injectable({ providedIn: 'root' })
export class AvatarImageRefResolver implements ImageRefResolver {
  private readonly avatarService = inject(AvatarService);
  private readonly env = inject(ENV);

  public resolve(url: string): string {
    const ref = parseImageRef(url);
    switch (ref.kind) {
      case 'avatar': {
        const cached = this.avatarService.getCachedStoragePath(ref.key);
        // not (yet) cached or no picture: the model type's default icon, e.g. logo/icons/person.svg
        return cached ?? `logo/icons/${ref.key.split('.')[0]}.svg`;
      }
      case 'icon':
        return getSvgIconUrl(this.env.services.imgixBaseUrl, ref.key);
      default:
        return url;
    }
  }

  /**
   * Like resolve, but an avatar that is not cached yet is read from the database (for a snapshot such as a mail copy).
   * No picture, or a failed read: the model type's default icon.
   */
  public async lookup(url: string): Promise<string> {
    const ref = parseImageRef(url);
    if (ref.kind !== 'avatar') return this.resolve(url);
    const cached = this.avatarService.getCachedStoragePath(ref.key);
    if (cached) return cached;
    try {
      const stored = await firstValueFrom(this.avatarService.getRelStorageUrl(ref.key).pipe(timeout({ first: LOOKUP_TIMEOUT_MS })));
      if (stored) return stored;
    } catch {
      // offline, denied or too slow: the default icon, as resolve shows it
    }
    return this.resolve(url);
  }
}
