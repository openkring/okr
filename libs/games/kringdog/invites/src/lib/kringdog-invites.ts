import { APP_BOOTSTRAP_LISTENER, EnvironmentInjector, PLATFORM_ID, Provider, effect, inject } from '@angular/core';

import { isBrowser } from '@okr/shared-util-core';
import { FeatureStore } from '@okr/tenant-feature';

/** The feature id of KringDog in the catalogue: no listener in a club without it. */
export const KRINGDOG_FEATURE_ID = 'kringdog';

/**
 * Starts the invitation listener after the app has bootstrapped (browser only): `provideKringDogInvites(),`.
 *
 * KEEP THIS FILE FREE OF STATIC IMPORTS OF THE GAME. It is part of every app's startup bundle; the listener
 * (`KringDogInvitesService`) pulls in the table service and the KringDog engine, so it is only `import()`ed once
 * the tenant's features are settled and `kringdog` is on. A static import here put ~75 KB of source into the
 * dashboard closure and broke the perf budget (bka-app, v7.70.8). The service keeps checking the feature itself,
 * so a feature switched off later stops the listening.
 */
export function provideKringDogInvites(): Provider {
  return {
    provide: APP_BOOTSTRAP_LISTENER,
    multi: true,
    useFactory: () => {
      const platformId = inject(PLATFORM_ID);
      const environmentInjector = inject(EnvironmentInjector);
      return () => {
        if (!isBrowser(platformId)) return;
        const featureStore = environmentInjector.get(FeatureStore);
        const watcher = effect(() => {
          if (!featureStore.settled() || !featureStore.effective().has(KRINGDOG_FEATURE_ID)) return;
          watcher.destroy();
          void import('./kringdog-invites.service')
            .then(m => environmentInjector.get(m.KringDogInvitesService))
            .catch(e => console.error('provideKringDogInvites', e));
        }, { injector: environmentInjector });
      };
    },
  };
}
