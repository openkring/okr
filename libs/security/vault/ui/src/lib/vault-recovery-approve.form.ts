import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonNote, IonRow } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';

import { Checkbox, CheckboxI18n, ErrorNote } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import { VaultI18n, VaultRecoveryApproveFormModel, vaultRecoveryApproveValidations } from '@okr/security-vault-util';

/**
 * A trustee approves a recovery (§7.2 step 3): who asks, for whom, which vault, the requester's security code
 * (red when their keys are new, I6) with «Ich habe den Code verglichen» for a personal vault and for new keys (F13),
 * and for a personal vault «Ich habe mit der Person gesprochen». No submit button: the parent approves through its
 * banner.
 */
@Component({
  selector: 'okr-vault-recovery-approve-form',
  standalone: true,
  imports: [SvgIconPipe, Checkbox, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonItem, IonLabel, IonIcon, IonNote],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    .fingerprint { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 1.3rem; letter-spacing: 0.08em; word-spacing: 0.4em; }
  `],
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
              @if (formData().requesterNewKeys) {
                <ion-row>
                  <ion-col size="12">
                    <ion-item lines="none" color="danger">
                      <ion-icon slot="start" src="{{ 'warning' | svgIcon }}" />
                      <ion-label class="ion-text-wrap">{{ i18n().recovery_requesterNewKeys() }}</ion-label>
                    </ion-item>
                  </ion-col>
                </ion-row>
              }
              @if (needsCompare() || formData().requesterFingerprint) {
                <ion-row>
                  <ion-col size="12">
                    <ion-item lines="none">
                      <ion-label class="ion-text-wrap">
                        <h3>{{ fingerprintLabel() }}</h3>
                        <p class="fingerprint">{{ formData().requesterFingerprint || '…' }}</p>
                        <ion-note>{{ fingerprintText() }}</ion-note>
                      </ion-label>
                    </ion-item>
                    <okr-error-note [errors]="fingerprintErrors()" />
                  </ion-col>
                </ion-row>
              }
              @if (needsCompare()) {
                <ion-row>
                  <ion-col size="12">
                    <okr-checkbox [checked]="formData().compared" (checkedChange)="onCompared($event)"
                      [i18n]="comparedI18n()" [readOnly]="false" />
                    <okr-error-note [errors]="comparedErrors()" />
                  </ion-col>
                </ion-row>
              }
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
  protected readonly comparedErrors = computed(() => this.validationResult().getErrors('compared'));
  protected readonly fingerprintErrors = computed(() => this.validationResult().getErrors('requesterFingerprint'));

  constructor() {
    effect(() => this.valid.emit(this.approveForm().valid()));
  }

  /** F13: a personal vault and a requester with new keys both need the compared code */
  protected readonly needsCompare = computed(() => this.formData().isPersonal || this.formData().requesterNewKeys);

  protected readonly text = computed(() => {
    const d = this.formData();
    return fill(this.i18n().recovery_approveText(), { requester: d.requesterName, target: d.targetName, vault: d.vaultName });
  });
  protected readonly spokeI18n = computed(() => ({
    name: 'spokeInPerson', label: this.i18n().recovery_spokeInPerson(), helper: this.i18n().recovery_spokeInPersonHelper(),
  }) as CheckboxI18n);

  protected readonly fingerprintLabel = computed(() => fill(this.i18n().confirm_fingerprintLabel(), { name: this.formData().requesterName }));
  protected readonly fingerprintText = computed(() => fill(this.i18n().confirm_fingerprintText(), { name: this.formData().requesterName }));
  protected readonly comparedI18n = computed(() => ({ name: 'compared', label: this.i18n().confirm_compared(), helper: '' }) as CheckboxI18n);

  protected onCompared(value: boolean): void {
    this.dirty.emit(true);
    this.formData.update((m) => ({ ...m, compared: value }));
  }

  protected onSpoke(value: boolean): void {
    this.dirty.emit(true);
    this.formData.update((m) => ({ ...m, spokeInPerson: value }));
  }
}
