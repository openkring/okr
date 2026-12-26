import { isPlatformBrowser } from '@angular/common';
import { EnvironmentProviders, Injector, PLATFORM_ID, inject, provideAppInitializer } from '@angular/core';

/** Late enough to stay out of the way of the first paint. */
const START_DELAY_MS = 5_000;

/**
 * Starts the diary's automatic places (spec 1.245) in an app that holds a diary. The service is loaded with a dynamic
 * import, so its code stays out of the start bundle; a failed load (e.g. a stale chunk after a release) only warns.
 */
export function provideDiaryAutomation(): EnvironmentProviders {
  return provideAppInitializer(() => {
    if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
    const injector = inject(Injector);
    setTimeout(() => {
      void import('./diary-automation.service')
        .then(m => injector.get(m.DiaryAutomationService).start())
        .catch((e: unknown) => console.warn('diary automation not started', e));
    }, START_DELAY_MS);
  });
}
