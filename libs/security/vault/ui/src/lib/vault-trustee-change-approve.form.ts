import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonNote, IonRow } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';

import { Checkbox, CheckboxI18n, ErrorNote } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import {
  VaultI18n, VaultTrusteeChangeApproveFormModel, VaultTrusteeChangeApproveView, vaultTrusteeChangeApproveValidations,
} from '@okr/security-vault-util';

const NO_VIEW: VaultTrusteeChangeApproveView = {
  proposerName: '', oldNames: [], oldThreshold: 0, newNames: [], newThreshold: 0, proposerNewKeys: false, proposerFingerprint: '',
};

/**
 * A current trustee approves a trustee change (§15.2): who proposes it, the old and the new list with their
 * thresholds (read only), the proposer's «neue Schlüssel» warning with their security code when their keys are new
 * (§6.2 — a warning, it does not block), then «Ich habe die neue Liste geprüft». No submit button: the parent
 * approves through its banner.
 */
@Component({
  selector: 'okr-vault-trustee-change-approve-form',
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
              @if (view().proposerNewKeys) {
                <ion-row>
                  <ion-col size="12">
                    <ion-item lines="none" color="warning">
                      <ion-icon slot="start" src="{{ 'warning' | svgIcon }}" />
                      <ion-label class="ion-text-wrap">
                        <p>{{ newKeysText() }}</p>
                        @if (view().proposerFingerprint) {
                          <p class="fingerprint">{{ view().proposerFingerprint }}</p>
                        }
                      </ion-label>
                    </ion-item>
                  </ion-col>
                </ion-row>
              }
              <ion-row>
                <ion-col size="12" size-md="6">
                  <ion-item lines="none">
                    <ion-label class="ion-text-wrap"><ion-note>{{ oldList() }}</ion-note></ion-label>
                  </ion-item>
                </ion-col>
                <ion-col size="12" size-md="6">
                  <ion-item lines="none">
                    <ion-label class="ion-text-wrap"><strong>{{ newList() }}</strong></ion-label>
                  </ion-item>
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [checked]="formData().confirmed" (checkedChange)="onConfirmed($event)"
                    [i18n]="confirmedI18n()" [readOnly]="false" />
                  <okr-error-note [errors]="confirmedErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class VaultTrusteeChangeApproveForm {
  public readonly i18n = input.required<VaultI18n>();
  public readonly formData = model.required<VaultTrusteeChangeApproveFormModel>();
  /** what the dialog shows read only */
  public readonly view = input<VaultTrusteeChangeApproveView>(NO_VIEW);
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly approveForm = form(this.formData, (path) => validateVestTree(path, vaultTrusteeChangeApproveValidations));
  private readonly validationResult = vestErrors(this.approveForm);
  protected readonly confirmedErrors = computed(() => this.validationResult().getErrors('confirmed'));

  constructor() {
    effect(() => this.valid.emit(this.approveForm().valid()));
  }

  protected readonly text = computed(() => fill(this.i18n().change_approveText(), { proposer: this.view().proposerName }));
  protected readonly newKeysText = computed(() => fill(this.i18n().change_proposerNewKeys(), { proposer: this.view().proposerName }));
  protected readonly oldList = computed(() => fill(this.i18n().change_oldList(), { names: this.view().oldNames.join(', '), t: String(this.view().oldThreshold) }));
  protected readonly newList = computed(() => fill(this.i18n().change_newList(), { names: this.view().newNames.join(', '), t: String(this.view().newThreshold) }));
  protected readonly confirmedI18n = computed(() => ({ name: 'confirmed', label: this.i18n().change_approveConfirm(), helper: '' }) as CheckboxI18n);

  protected onConfirmed(value: boolean): void {
    this.dirty.emit(true);
    this.formData.update((m) => ({ ...m, confirmed: value }));
  }
}
