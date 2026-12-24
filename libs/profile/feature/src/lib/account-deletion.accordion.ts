import { Component, computed, inject, input, signal } from '@angular/core';
import { IonAccordion, IonButton, IonCol, IonGrid, IonItem, IonLabel, IonRow, IonSpinner, IonText } from '@ionic/angular';

import { AppStore } from '@okr/shared-feature';
import { PortalDeviceService } from '@okr/shared-data-access';
import type { AccountDeletionMode } from '@okr/shared-models';
import { PrivacyRightsService } from '@okr/profile-data-access';
import { ProfileI18n } from '@okr/profile-util';
import { AlertService } from '@okr/shared-util-angular';
import { AuthService } from '@okr/auth-data-access';
import { removeSavedTenant } from '@okr/aoc-util';

/**
 * «Konto löschen» (spec 1.179 §9.1, Apple 5.1.1(v)): its own accordion with its own heading, so it is found
 * without opening the privacy section. Always offered; the tenant's mode decides what else happens.
 */
@Component({
  selector: 'okr-account-deletion-accordion',
  standalone: true,
  imports: [IonAccordion, IonItem, IonLabel, IonGrid, IonRow, IonCol, IonButton, IonSpinner, IonText],
  template: `
  <ion-accordion toggle-icon-slot="start" value="account-deletion">
    <ion-item slot="header" [color]="color()">
      <ion-label>{{ i18n().account_delete_title() }}</ion-label>
    </ion-item>
    <div slot="content">
      <ion-grid>
        <!-- account deletion (spec 1.179 §9.1, Apple 5.1.1(v)): always offered, the tenant's mode decides what else happens -->
        <ion-row>
          <ion-col>
            <ion-item lines="none">
              <ion-label class="ion-text-wrap">
                <p>{{ accountDeleteDescription() }}</p>
              </ion-label>
            </ion-item>
            <ion-item lines="none">
              <ion-button color="danger" fill="outline" [disabled]="isDeletingLogin()" (click)="deleteLogin()">
                @if (isDeletingLogin()) { <ion-spinner slot="start" name="dots" /> }
                {{ isDeletingLogin() ? i18n().account_delete_running() : i18n().account_delete_button() }}
              </ion-button>
            </ion-item>
            @if (deleteLoginError(); as message) {
              <ion-item lines="none"><ion-text color="danger"><p>{{ message }}</p></ion-text></ion-item>
            }
          </ion-col>
        </ion-row>
      </ion-grid>
    </div>
  </ion-accordion>
  `,
})
export class AccountDeletionAccordion {
  private readonly privacyRights = inject(PrivacyRightsService);
  private readonly appStore = inject(AppStore);
  private readonly alertService = inject(AlertService);
  private readonly authService = inject(AuthService);
  private readonly portalDevice = inject(PortalDeviceService);

  public readonly i18n = input.required<ProfileI18n>();
  public readonly color = input('primary');

  protected readonly isDeletingLogin = signal(false);
  protected readonly deleteLoginError = signal('');

  /** The tenant's «Konto löschen» mode; legacy configs lack it (`none`). */
  private readonly deletionMode = computed((): AccountDeletionMode => this.appStore.appConfig()?.accountDeletion ?? 'none');
  protected readonly accountDeleteDescription = computed(() => {
    switch (this.deletionMode()) {
      case 'request': return this.i18n().account_delete_desc_request();
      case 'delete': return this.i18n().account_delete_desc_delete();
      default: return this.i18n().account_delete_desc_none();
    }
  });

  /**
   * «Konto löschen»: confirm, delete the login on the server, say what happened, then leave the session. In the iOS
   * portal the tenant also leaves the chooser's saved list; the reload starts without it.
   */
  protected async deleteLogin(): Promise<void> {
    if (this.isDeletingLogin()) return;
    const mode = this.deletionMode();
    const confirmText = mode === 'request' ? this.i18n().account_delete_confirm_request() : this.i18n().account_delete_confirm_none();
    if (!(await this.alertService.confirm(confirmText, true))) return;

    this.isDeletingLogin.set(true);
    this.deleteLoginError.set('');
    const tenantId = this.appStore.env.tenantId;
    const result = await this.privacyRights.deleteMyLogin(tenantId);
    if (!result.ok) {
      this.isDeletingLogin.set(false);
      this.deleteLoginError.set(result.message);
      return;
    }
    const done = result.value.mode === 'request' ? this.i18n().account_delete_done_request() : this.i18n().account_delete_done_none();
    await this.alertService.notify(this.i18n().account_delete_title(), done);
    await this.authService.signOutAfterAccountDeletion();
    const storage = typeof localStorage === 'undefined' ? undefined : localStorage;
    if (this.portalDevice.isPortal && storage) removeSavedTenant(storage, tenantId);
    globalThis.location.replace(this.portalDevice.isPortal ? '/portal' : '/');
  }
}
