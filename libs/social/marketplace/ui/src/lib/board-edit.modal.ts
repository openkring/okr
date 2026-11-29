import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { MarketplaceBoardModel } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { safeStructuredClone } from '@okr/shared-util-core';
import { MARKETPLACE_I18N_KEYS } from '@okr/social-marketplace-util';

import { BoardForm } from './board.form';
import { resolveMarketplaceI18n } from './marketplace-i18n.util';

/** Creates or edits a marketplace board; dismisses with the edited board. */
@Component({
  selector: 'okr-board-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, BoardForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-board-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class BoardEditModal {
  private readonly modalController = inject(ModalController);
  private readonly i18nSignals = inject(I18nService).translateAll(MARKETPLACE_I18N_KEYS);
  protected readonly i18n = computed(() => resolveMarketplaceI18n(this.i18nSignals));

  public readonly board = input.required<MarketplaceBoardModel>();

  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly formData = linkedSignal(() => safeStructuredClone(this.board()));
  protected readonly showForm = signal(true);

  protected readonly headerTitle = computed(() => (this.board().okey ? this.i18n().modal_edit_board : this.i18n().modal_new_board));
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n().action_cancel, save: this.i18n().board_save }) as ChangeConfirmationI18n);

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.board()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFormDataChange(formData: MarketplaceBoardModel): void {
    this.formData.set(formData);
  }
}
