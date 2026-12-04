import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonItem, IonLabel, IonRow } from '@ionic/angular';

import { Checkbox, CheckboxI18n, ErrorNote } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import { VaultI18n, VaultRecoveryApproveFormModel, vaultRecoveryApproveValidations } from '@okr/security-vault-util';

/**
 * A trustee approves a recovery (§7.2 step 3): who asks, for whom, which vault — and for a personal vault
 * «Ich habe mit der Person gesprochen». No submit button: the parent approves through its banner.
 */
@Component({
  selector: 'okr-vault-recovery-approve-form',
  standalone: true,
  imports: [Checkbox, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonItem, IonLabel],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <ion-item lines="none">
                    <ion-label class="ion-text-wrap">{{ text() }}</ion-label>
                  </ion-item>
                </ion-col>
              </ion-row>
              @if (formData().isPersonal) {
                <ion-row>
                  <ion-col size="12">
                    <okr-checkbox [checked]="formData().spokeInPerson" (checkedChange)="onSpoke($event)"
                      [i18n]="spokeI18n()" [showHelper]="true" [readOnly]="false" />
                    <okr-error-note [errors]="spokeErrors()" />
                  </ion-col>
                </ion-row>
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class VaultRecoveryApproveForm {
  public readonly i18n = input.required<VaultI18n>();
  public readonly formData = model.required<VaultRecoveryApproveFormModel>();
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly approveForm = form(this.formData, (path) => validateVestTree(path, vaultRecoveryApproveValidations));
  private readonly validationResult = vestErrors(this.approveForm);
  protected readonly spokeErrors = computed(() => this.validationResult().getErrors('spokeInPerson'));

  constructor() {
    effect(() => this.valid.emit(this.approveForm().valid()));
  }

  protected readonly text = computed(() => {
    const d = this.formData();
    return fill(this.i18n().recovery_approveText(), { requester: d.requesterName, target: d.targetName, vault: d.vaultName });
  });
  protected readonly spokeI18n = computed(() => ({
    name: 'spokeInPerson', label: this.i18n().recovery_spokeInPerson(), helper: this.i18n().recovery_spokeInPersonHelper(),
  }) as CheckboxI18n);

  protected onSpoke(value: boolean): void {
    this.dirty.emit(true);
    this.formData.update((m) => ({ ...m, spokeInPerson: value }));
  }
}
