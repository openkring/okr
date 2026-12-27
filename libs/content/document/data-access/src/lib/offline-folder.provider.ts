import { EnvironmentProviders, Injector, inject, provideAppInitializer } from '@angular/core';
import { Capacitor } from '@capacitor/core';

/**
 * Starts the offline folder and page sync at app start (no-op outside the native kring, bkg and bka apps).
 * The services are loaded with a dynamic import so their code stays out of the start bundle (spec 1.237).
 * On the web the chunk is never loaded; a failed load (e.g. a stale chunk after a release) only warns.
 */
export function provideOfflineFolders(): EnvironmentProviders {
  return provideAppInitializer(() => {
    if (!Capacitor.isNativePlatform()) return;
    const injector = inject(Injector);
    void import('./offline-file.store')
      .then(m => m.removeMisplacedDownloads())
      .catch((e: unknown) => console.warn('old offline downloads not removed', e));
    void import('./offline-pages.service')
      // starts the offline folders first (its gate and mobile-data switch), then the saved pages (spec 1.247)
      .then(m => injector.get(m.OfflinePagesService).start())
      .catch((e: unknown) => console.warn('offline folders and pages not started', e));
  });
}
