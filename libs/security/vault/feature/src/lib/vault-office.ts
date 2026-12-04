import { assertInInjectionContext, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AlertController, ToastController } from '@ionic/angular';
import { firstValueFrom } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { ResponsibilityModel, VaultModel } from '@okr/shared-models';
import { DateFormat, fill, getTodayStr, hasRole } from '@okr/shared-util-core';
import { VaultService } from '@okr/security-vault-data-access';
import { officeVaultAction, VAULT_I18N_KEYS, vaultMembersOfResponsibility } from '@okr/security-vault-util';

import { VaultStore } from './vault.store';

/**
 * «Tresor» on an office (spec 1.196 §6.1, Task 14): opens the office vault when I am a member of it;
 * otherwise offers to create it to whoever the store allows (R25(7): the responsible holder, or an admin —
 * the store refuses an admin who is no holder until a backup key exists). Creating needs an unlocked
 * vault; when it is locked the person is sent to `/vault` with a hint. Never throws.
 *
 * Must be called in an injection context (it takes all its services synchronously, before any await);
 * from a component use `runInInjectionContext(injector, () => openOfficeVault(r))`.
 */
export function openOfficeVault(r: ResponsibilityModel): Promise<void> {
  assertInInjectionContext(openOfficeVault);
  const appStore = inject(AppStore);
  const vaultStore = inject(VaultStore);
  const vaultService = inject(VaultService);
  const alertController = inject(AlertController);
  const toastController = inject(ToastController);
  const i18nService = inject(I18nService);
  const router = inject(Router);

  const t = (key: string) => firstValueFrom(i18nService.translate(key));
  const toast = async (key: string) => {
    const message = await t(key);
    await (await toastController.create({ message, duration: 4000, position: 'bottom' })).present();
  };

  return (async () => {
    try {
      const me = appStore.currentUser()?.personKey ?? '';
      const isAdmin = hasRole('admin', appStore.currentUser());
      const isOfficeVault = (v: VaultModel) => v.ownerKind === 'responsibility' && v.ownerKey === r.okey;
      // only vaults I am a member of are readable: an admin who is no member cannot see an existing one
      const vaults = vaultStore.isUnlocked() ? vaultStore.vaults() : await vaultService.myVaultsOnce(me);
      const vault = vaults.find(isOfficeVault);
      switch (officeVaultAction(r, me, isAdmin, !!vault)) {
        case 'open':
          if (vault) await router.navigate(['/vault', vault.okey]);
          return;
        case 'none':
          await toast(VAULT_I18N_KEYS.office_none);
          return;
        case 'create':
          break;
      }
      if (!vaultStore.isUnlocked()) {
        await toast(VAULT_I18N_KEYS.office_unlockFirst);
        await router.navigate(['/vault']);
        return;
      }
      const [header, text, create, cancel] = await Promise.all([
        t(VAULT_I18N_KEYS.office_createTitle), t(VAULT_I18N_KEYS.office_createText), t(VAULT_I18N_KEYS.office_create), t(VAULT_I18N_KEYS.cancel),
      ]);
      const alert = await alertController.create({
        header,
        message: fill(text, { office: r.name }),
        buttons: [
          { text: cancel, role: 'cancel' },
          { text: create, role: 'confirm' },
        ],
      });
      await alert.present();
      const { role } = await alert.onWillDismiss();
      if (role !== 'confirm') return;
      const today = getTodayStr(DateFormat.StoreDate);
      const key = await vaultStore.createVault({
        ownerKind: 'responsibility',
        ownerKey: r.okey,
        name: r.name,
        holderPersonKeys: vaultMembersOfResponsibility(r, today),
      });
      // on a refusal the store keeps lastError: the vault page shows it
      await router.navigate(key ? ['/vault', key] : ['/vault']);
    } catch {
      // an offer only: a failed read or navigation must never break the office list that called it
    }
  })();
}
