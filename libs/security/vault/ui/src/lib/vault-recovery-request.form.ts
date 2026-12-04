import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { ErrorNote, StringSelect, StringSelectI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { VaultI18n, VaultRecoveryRequestFormModel, vaultRecoveryRequestValidations } from '@okr/security-vault-util';

import type { VaultPersonOption } from './vault-trustees.form';

/** A vault a trustee can recover, with the persons who may get it back (owner, or the members). */
export interface VaultRecoveryVaultOption {
  key: string;
  name: string;
  targets: VaultPersonOption[];
}

/** «Tresor wiederherstellen» (§7.2 step 1): which vault, and who gets access again. No submit button. */
@Component({
  selector: 'okr-vault-recovery-request-form',
  standalone: true,
  imports: [ErrorNote, StringSelect, IonCard, IonCardContent, IonGrid, IonRow, IonCol],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="vaultI18n()" [selectedString]="formData().vaultKey" (selectedStringChange)="onVault($event)"
                    [stringList]="vaultKeys()" [labels]="vaultNames()" [readOnly]="false" />
                  <okr-error-note [errors]="vaultErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="targetI18n()" [selectedString]="formData().targetPersonKey" (selectedStringChange)="onTarget($event)"
                    [stringList]="targetKeys()" [labels]="targetNames()" [readOnly]="!formData().vaultKey" />
                  <okr-error-note [errors]="targetErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class VaultRecoveryRequestForm {
  public readonly i18n = input.required<VaultI18n>();
  public readonly formData = model.required<VaultRecoveryRequestFormModel>();
  public readonly vaults = input<VaultRecoveryVaultOption[]>([]);
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly requestForm = form(this.formData, (path) => validateVestTree(path, vaultRecoveryRequestValidations));
  private readonly validationResult = vestErrors(this.requestForm);
  protected readonly vaultErrors = computed(() => this.validationResult().getErrors('vaultKey'));
  protected readonly targetErrors = computed(() => this.validationResult().getErrors('targetPersonKey'));

  constructor() {
    effect(() => this.valid.emit(this.requestForm().valid()));
  }

  protected readonly vaultKeys = computed(() => this.vaults().map((v) => v.key));
  protected readonly vaultNames = computed(() => this.vaults().map((v) => v.name));
  private readonly targets = computed(() => this.vaults().find((v) => v.key === this.formData().vaultKey)?.targets ?? []);
  protected readonly targetKeys = computed(() => this.targets().map((t) => t.key));
  protected readonly targetNames = computed(() => this.targets().map((t) => t.name));
  protected readonly vaultI18n = computed(() => ({ name: 'vaultKey', label: this.i18n().recovery_vaultLabel() }) as StringSelectI18n);
  protected readonly targetI18n = computed(() => ({ name: 'targetPersonKey', label: this.i18n().recovery_targetLabel() }) as StringSelectI18n);

  protected onVault(vaultKey: string): void {
    const targets = this.vaults().find((v) => v.key === vaultKey)?.targets ?? [];
    this.dirty.emit(true);
    // a personal vault has exactly one possible target: its owner
    this.formData.update((m) => ({ ...m, vaultKey, targetPersonKey: targets.length === 1 ? targets[0].key : '' }));
  }

  protected onTarget(targetPersonKey: string): void {
    this.dirty.emit(true);
    this.formData.update((m) => ({ ...m, targetPersonKey }));
  }
}
