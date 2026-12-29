import { isPlatformBrowser } from '@angular/common';
import { EnvironmentProviders, inject, Injector, PLATFORM_ID, provideAppInitializer } from '@angular/core';

import type { CongratsModel } from '@okr/shared-models';

/** Shows one card on top of the app. Resolves to true once it was on screen, so that it is not shown again. */
export type ShowCongrats = (injector: Injector, card: CongratsModel) => Promise<boolean>;

/** After the first paint: a greeting is worth waiting for, the start of the app is not. */
const START_DELAY_MS = 3000;

/**
 * Greets the signed-in person with the cards that are waiting for them (spec 1.251 §5). The app passes the loader of the
 * dialog, which is only fetched when there is a card.
 */
export function provideCongrats(load: () => Promise<{ showCongrats: ShowCongrats }>): EnvironmentProviders {
  return provideAppInitializer(() => {
    if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
    const injector = inject(Injector);
    setTimeout(() => {
      void import('./congrats-watcher.service')
        .then(m => injector.get(m.CongratsWatcher).start(load))
        .catch((e: unknown) => console.warn('provideCongrats: not started', e));
    }, START_DELAY_MS);
  });
}
