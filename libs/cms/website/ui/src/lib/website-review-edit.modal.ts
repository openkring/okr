import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { WEBSITE_REVIEW_I18N_KEYS, WebsiteReviewEditFormModel, WebsiteReviewI18n } from '@okr/cms-website-util';

import { WebsiteReviewForm } from './website-review.form';

const clone = (m: WebsiteReviewEditFormModel): WebsiteReviewEditFormModel =>
  ({ ...m, languages: [...(m.languages ?? [])], taglineI18n: { ...(m.taglineI18n ?? {}) } });

/**
 * The operator's edit of one website (spec 1.223). Dismisses with the edited `WebsiteReviewEditFormModel` and
 * role 'confirm'; the review store saves it through `updateWebsiteOperator`.
 */
@Component({
  selector: 'okr-website-review-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, WebsiteReviewForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.edit_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-website-review-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [originalLanguages]="website().languages"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class WebsiteReviewEditModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the review store opens this modal
  protected readonly i18n = inject(I18nService).translateAll(WEBSITE_REVIEW_I18N_KEYS) as WebsiteReviewI18n;

  // inputs
  public readonly website = input.required<WebsiteReviewEditFormModel>();

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal(() => clone(this.website()));
  protected showForm = signal(true);
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());

  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.review_discard(),
    save: this.i18n.review_save(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, clone(this.formData()), 'confirm');
  }

  protected onFormDataChange(formData: WebsiteReviewEditFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(clone(this.website()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);   // fresh form → clears stale Vest state
  }
}
