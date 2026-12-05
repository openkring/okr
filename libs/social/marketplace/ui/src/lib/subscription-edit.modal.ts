import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { CategoryListModel, MarketplaceBoardModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { safeStructuredClone } from '@okr/shared-util-core';
import { MARKETPLACE_I18N_KEYS, SubscriptionFormModel } from '@okr/social-marketplace-util';

import { resolveMarketplaceI18n } from './marketplace-i18n.util';
import { SubscriptionForm } from './subscription.form';

/** «Neue Inserate melden» for one board; dismisses with the edited choice (`active: false` = unsubscribe). */
@Component({
  selector: 'okr-subscription-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, SubscriptionForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n().subscription_title }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-subscription-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [board]="board()"
          [categoryList]="categoryList()"
          [i18n]="i18n()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class SubscriptionEditModal {
  private readonly modalController = inject(ModalController);
  private readonly i18nSignals = inject(I18nService).translateAll(MARKETPLACE_I18N_KEYS);
  protected readonly i18n = computed(() => resolveMarketplaceI18n(this.i18nSignals));

  public readonly subscription = input.required<SubscriptionFormModel>();
  public readonly board = input.required<MarketplaceBoardModel>();
  public readonly categoryList = input<CategoryListModel | undefined>();

  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly formData = linkedSignal(() => safeStructuredClone(this.subscription()));
  protected readonly showForm = signal(true);

  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n().action_cancel, save: this.i18n().subscription_save }) as ChangeConfirmationI18n);

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.subscription()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFormDataChange(formData: SubscriptionFormModel): void {
    this.formData.set(formData);
  }
}
