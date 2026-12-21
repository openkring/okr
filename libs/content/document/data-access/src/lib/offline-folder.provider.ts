import { EnvironmentProviders, inject, provideAppInitializer } from '@angular/core';

import { OfflineFolderService } from './offline-folder.service';

/** Starts the offline folder sync at app start (no-op outside the native kring, bkg and bka apps). */
export function provideOfflineFolders(): EnvironmentProviders {
  return provideAppInitializer(() => {
    void inject(OfflineFolderService).start();
  });
}
