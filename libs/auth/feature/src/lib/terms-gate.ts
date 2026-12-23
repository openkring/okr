import { isPlatformBrowser } from '@angular/common';
import { APP_BOOTSTRAP_LISTENER, effect, inject, Injector, PLATFORM_ID, Provider, runInInjectionContext, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { ModalController } from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { TERMS_OF_USE_VERSION } from '@okr/shared-constants';
import { AppStore } from '@okr/shared-feature';
import { UserModel } from '@okr/shared-models';
import { needsTermsAcceptance } from '@okr/user-util';

/**
 * Portal builds only: a signed-in user who has not accepted the current terms of use gets the
 * acceptance modal (App Store 1.2). The modal is loaded on demand.
 */
export function provideTermsGate(): Provider {
  return {
    provide: APP_BOOTSTRAP_LISTENER,
    multi: true,
    useFactory: (platformId: object, injector: Injector) => {
      const env = inject(ENV);
      return () => {
        if (!isPlatformBrowser(platformId) || env.tenantMode !== 'runtime') return;
        runInInjectionContext(injector, () => watch(injector));
      };
    },
    deps: [PLATFORM_ID, Injector],
  };
}

function watch(injector: Injector): void {
  const appStore = inject(AppStore);
  const modalController = inject(ModalController);
  const router = inject(Router);
  let modal: HTMLIonModalElement | undefined;
  let opening = false;
  /** uid that accepted in this session: the user document may stream back after the modal closed. */
  let acceptedBy = '';

  async function show(user: UserModel): Promise<void> {
    const { TermsModal } = await import('./terms.modal');
    modal = await modalController.create({
      component: TermsModal,
      componentProps: { user },
      backdropDismiss: false,
      canDismiss: async (_data?: unknown, role?: string) => role === 'accepted' || role === 'declined' || role === 'gone',
    });
    await modal.present();
    const { role } = await modal.onDidDismiss();
    modal = undefined;
    if (role === 'accepted') acceptedBy = user.okey;
    if (role === 'declined') await router.navigateByUrl('/auth/login', { replaceUrl: true });
  }

  effect(() => {
    const user = appStore.currentUser();
    untracked(() => {
      if (!user?.okey) {
        void modal?.dismiss(undefined, 'gone');   // the session ended some other way
        return;
      }
      if (opening || user.okey === acceptedBy || !needsTermsAcceptance(user, TERMS_OF_USE_VERSION)) return;
      opening = true;
      void show(user).finally(() => (opening = false));
    });
  });
}
