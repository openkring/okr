import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonItem, IonLabel, IonRow } from '@ionic/angular';

import { Checkbox, CheckboxI18n, ErrorNote, StringSelect, StringSelectI18n } from '@okr/shared-ui';
import { autofocusFirstField, validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { VAULT_MAX_TRUSTEES, VAULT_MIN_THRESHOLD, VaultI18n, VaultTrusteesFormModel, vaultTrusteesValidations } from '@okr/security-vault-util';

export interface VaultPersonOption {
  key: string;
  name: string;
}

/**
 * «Tresor-Treuhänder» (§7.1, §7.3): which persons are trustees and how many of them a recovery needs.
 * No submit button: the parent saves through its confirmation bar.
 */
@Component({
  selector: 'okr-vault-trustees-form',
  standalone: true,
  imports: [Checkbox, ErrorNote, StringSelect, IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonItem, IonLabel],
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
                    <ion-label class="ion-text-wrap">
                      <h3>{{ i18n().trustees_trusteesLabel() }}</h3>
                      <p>{{ i18n().trustees_trusteesHelper() }}</p>
                    </ion-label>
                  </ion-item>
                </ion-col>
              </ion-row>
              <ion-row>
                @for (c of candidates(); track c.key) {
                  <ion-col size="12" size-md="6">
                    <okr-checkbox [checked]="isTrustee(c.key)" (checkedChange)="toggle(c.key, $event)"
                      [i18n]="checkboxI18n(c)" [readOnly]="readOnly()" />
                  </ion-col>
                }
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-error-note [errors]="trusteeErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="thresholdI18n()" [selectedString]="thresholdStr()" (selectedStringChange)="onThreshold($event)"
                    [stringList]="thresholdOptions()" [readOnly]="readOnly()" />
                  <okr-error-note [errors]="thresholdErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class VaultTrusteesForm {
  public readonly i18n = input.required<VaultI18n>();
  public readonly formData = model.required<VaultTrusteesFormModel>();
  /** the persons that can be picked (with their display names) */
  public readonly candidates = input<VaultPersonOption[]>([]);
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly trusteesForm = form(this.formData, (path) => validateVestTree(path, vaultTrusteesValidations));
  private readonly validationResult = vestErrors(this.trusteesForm);
  protected readonly trusteeErrors = computed(() => this.validationResult().getErrors('trusteePersonKeys'));
  protected readonly thresholdErrors = computed(() => this.validationResult().getErrors('threshold'));

  constructor() {
    autofocusFirstField(); // this form opens on a page, no modal header does it
    effect(() => this.valid.emit(this.trusteesForm().valid()));
  }

  protected readonly thresholdStr = computed(() => String(this.formData().threshold));
  protected readonly thresholdOptions = computed(() => {
    const n = Math.min(Math.max(this.formData().trusteePersonKeys.length, VAULT_MIN_THRESHOLD), VAULT_MAX_TRUSTEES);
    return Array.from({ length: n - VAULT_MIN_THRESHOLD + 1 }, (_, i) => String(i + VAULT_MIN_THRESHOLD));
  });
  protected readonly thresholdI18n = computed(() => ({
    name: 'threshold', label: this.i18n().trustees_thresholdLabel(), helper: this.i18n().trustees_thresholdHelper(),
  }) as StringSelectI18n);

  protected checkboxI18n(c: VaultPersonOption): CheckboxI18n {
    return { name: 'trustee_' + c.key, label: c.name, helper: '' } as CheckboxI18n;
  }

  protected isTrustee(key: string): boolean {
    return this.formData().trusteePersonKeys.includes(key);
  }

  protected toggle(key: string, on: boolean): void {
    const keys = this.formData().trusteePersonKeys.filter((k) => k !== key);
    if (on) keys.push(key);
    this.dirty.emit(true);
    this.formData.update((m) => ({ ...m, trusteePersonKeys: keys }));
  }

  protected onThreshold(value: string): void {
    this.dirty.emit(true);
    this.formData.update((m) => ({ ...m, threshold: Number(value) }));
  }
}
