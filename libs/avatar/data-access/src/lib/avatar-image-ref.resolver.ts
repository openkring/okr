import { inject, Injectable } from '@angular/core';

import { ENV, ImageRefResolver } from '@okr/shared-config';
import { getSvgIconUrl, parseImageRef } from '@okr/shared-util-core';

import { AvatarService } from './avatar.service';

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
}
