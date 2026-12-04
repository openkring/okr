import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonNote, IonRow } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { Checkbox, CheckboxI18n, ErrorNote } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import { VaultConfirmFormModel, vaultConfirmValidations, VaultI18n } from '@okr/security-vault-util';

/**
 * The confirm of a pending member (§6.2): who gets access, the fingerprint of their keys and — when
 * their keys are new — the «Ich habe den Code verglichen» checkbox the confirm needs. No submit button:
 * the parent modal confirms through its banner.
 */
@Component({
  selector: 'okr-vault-confirm-form',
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
                    <ion-label class="ion-text-wrap">{{ intro() }}</ion-label>
                  </ion-item>
                  <okr-error-note [errors]="hasKeysErrors()" />
                </ion-col>
              </ion-row>
              @if (formData().hasKeys) {
                @if (formData().needsFingerprint) {
                  <ion-row>
                    <ion-col size="12">
                      <ion-item lines="none" color="danger">
                        <ion-icon slot="start" src="{{ 'warning' | svgIcon }}" />
                        <ion-label class="ion-text-wrap">{{ i18n().pending_newKeys() }}</ion-label>
                      </ion-item>
                    </ion-col>
                  </ion-row>
                }
                <ion-row>
                  <ion-col size="12">
                    <ion-item lines="none">
                      <ion-label class="ion-text-wrap">
                        <h3>{{ fingerprintLabel() }}</h3>
                        <p class="fingerprint">{{ formData().fingerprint || '…' }}</p>
                        <ion-note>{{ fingerprintText() }}</ion-note>
                      </ion-label>
                    </ion-item>
                    <okr-error-note [errors]="fingerprintErrors()" />
                  </ion-col>
                </ion-row>
                @if (formData().needsFingerprint) {
                  <ion-row>
                    <ion-col size="12">
                      <okr-checkbox [checked]="formData().compared" (checkedChange)="onFieldChange('compared', $event)"
                        [i18n]="comparedI18n()" [readOnly]="false" />
                      <okr-error-note [errors]="comparedErrors()" />
                    </ion-col>
                  </ion-row>
                }
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class VaultConfirmForm {
  public readonly i18n = input.required<VaultI18n>();
  public readonly formData = model.required<VaultConfirmFormModel>();
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly confirmForm = form(this.formData, (path) => validateVestTree(path, vaultConfirmValidations));
  private readonly validationResult = vestErrors(this.confirmForm);
  protected readonly hasKeysErrors = computed(() => this.validationResult().getErrors('hasKeys'));
  protected readonly comparedErrors = computed(() => this.validationResult().getErrors('compared'));
  protected readonly fingerprintErrors = computed(() => this.validationResult().getErrors('fingerprint'));

  constructor() {
    effect(() => this.valid.emit(this.confirmForm().valid()));
  }

  protected readonly intro = computed(() => {
    const d = this.formData();
    return fill(d.hasKeys ? this.i18n().confirm_text() : this.i18n().confirm_noKeysText(), { name: d.name });
  });
  protected readonly fingerprintLabel = computed(() => fill(this.i18n().confirm_fingerprintLabel(), { name: this.formData().name }));
  protected readonly fingerprintText = computed(() => fill(this.i18n().confirm_fingerprintText(), { name: this.formData().name }));
  protected readonly comparedI18n = computed(() => ({ name: 'compared', label: this.i18n().confirm_compared(), helper: '' }) as CheckboxI18n);

  protected onFieldChange(fieldName: keyof VaultConfirmFormModel, value: boolean): void {
    this.dirty.emit(true);
    this.formData.update((m) => ({ ...m, [fieldName]: value }));
  }
}
