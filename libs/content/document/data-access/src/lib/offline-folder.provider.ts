import { EnvironmentProviders, Injector, inject, provideAppInitializer } from '@angular/core';

/**
 * Starts the offline folder sync at app start (no-op outside the native kring, bkg and bka apps).
 * The service is loaded with a dynamic import so its code stays out of the start bundle (spec 1.237).
 */
export function provideOfflineFolders(): EnvironmentProviders {
  return provideAppInitializer(() => {
    const injector = inject(Injector);
    void import('./offline-folder.service').then(m => injector.get(m.OfflineFolderService).start());
  });
}
