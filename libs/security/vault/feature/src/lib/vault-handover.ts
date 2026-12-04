import { assertInInjectionContext, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AlertController } from '@ionic/angular';
import { firstValueFrom } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { ResponsibilityModel, VaultModel } from '@okr/shared-models';
import { fill } from '@okr/shared-util-core';
import { VaultService } from '@okr/security-vault-data-access';
import { VAULT_I18N_KEYS } from '@okr/security-vault-util';

import { VaultStore } from './vault.store';

const holderOf = (r: ResponsibilityModel | undefined) => (r?.responsibleAvatar?.modelType === 'person' ? r.responsibleAvatar.key ?? '' : '');

/**
 * R4 (§6.4): after the signed-in person handed an office over (`before` names them as the responsible
 * holder, `after` someone else), points them to the office's vault so they confirm their successor —
 * an alert with «Später» and «Zum Tresor». Does nothing for anyone else, or when the office has no
 * vault the person is a member of. Never throws.
 *
 * Must be called in an injection context (it takes all its services synchronously, before any await);
 * from a store method use `runInInjectionContext(injector, () => offerVaultHandover(before, after))`.
 */
export function offerVaultHandover(before: ResponsibilityModel, after: ResponsibilityModel): Promise<void> {
  assertInInjectionContext(offerVaultHandover);
  const appStore = inject(AppStore);
  const vaultStore = inject(VaultStore);
  const vaultService = inject(VaultService);
  const alertController = inject(AlertController);
  const i18nService = inject(I18nService);
  const router = inject(Router);

  return (async () => {
    try {
      const me = appStore.currentUser()?.personKey ?? '';
      const outgoing = holderOf(before);
      const successor = holderOf(after);
      if (!me || outgoing !== me || !successor || successor === me) return;
      const officeKey = after.okey || before.okey;
      const isOfficeVault = (v: VaultModel) => v.ownerKind === 'responsibility' && v.ownerKey === officeKey;
      const vaults = vaultStore.isUnlocked() ? vaultStore.vaults() : await vaultService.myVaultsOnce(me);
      const vault = vaults.find(isOfficeVault);
      if (!vault) return;
      const t = (key: string) => firstValueFrom(i18nService.translate(key));
      const [header, text, open, later] = await Promise.all([
        t(VAULT_I18N_KEYS.handover_title), t(VAULT_I18N_KEYS.handover_text), t(VAULT_I18N_KEYS.handover_open), t(VAULT_I18N_KEYS.handover_later),
      ]);
      const alert = await alertController.create({
        header,
        message: fill(text, { office: after.name || before.name || vault.name }),
        buttons: [
          { text: later, role: 'cancel' },
          { text: open, role: 'confirm' },
        ],
      });
      await alert.present();
      const { role } = await alert.onWillDismiss();
      if (role === 'confirm') await router.navigate(['/vault', vault.okey]);
    } catch {
      // a hint only: a failed read or navigation must never break the office change that called it
    }
  })();
}
