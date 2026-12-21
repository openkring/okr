import { EnvironmentProviders, Injector, inject, provideAppInitializer } from '@angular/core';
import { Capacitor } from '@capacitor/core';

/**
 * Starts the offline folder sync at app start (no-op outside the native kring, bkg and bka apps).
 * The service is loaded with a dynamic import so its code stays out of the start bundle (spec 1.237).
 * On the web the chunk is never loaded; a failed load (e.g. a stale chunk after a release) only warns.
 */
export function provideOfflineFolders(): EnvironmentProviders {
  return provideAppInitializer(() => {
    if (!Capacitor.isNativePlatform()) return;
    const injector = inject(Injector);
    void import('./offline-folder.service')
      .then(m => injector.get(m.OfflineFolderService).start())
      .catch((e: unknown) => console.warn('offline folders not started', e));
  });
}
