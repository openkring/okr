import { Component, computed, inject, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { WEBSITE_REVIEW_I18N_KEYS, WebsiteAddFormModel, WebsiteReviewI18n } from '@okr/cms-website-util';

import { WebsiteAddForm } from './website-add.form';

const emptyWebsite = (): WebsiteAddFormModel => ({ tenantId: '', siteId: '', name: '', domain: '', languages: ['de'] });

/**
 * «Add website» (spec 1.223): collects tenant, site id, name, domain and languages. Dismisses with the trimmed
 * `WebsiteAddFormModel` and role 'confirm'; the review store calls `createWebsite`.
 */
@Component({
  selector: 'okr-website-add-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, WebsiteAddForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.add_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-website-add-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class WebsiteAddModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the review store opens this modal
  protected readonly i18n = inject(I18nService).translateAll(WEBSITE_REVIEW_I18N_KEYS) as WebsiteReviewI18n;

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = signal(emptyWebsite());
  protected showForm = signal(true);
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());

  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.review_discard(),
    save: this.i18n.review_action_add(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    const f = this.formData();
    const result: WebsiteAddFormModel = {
      tenantId: f.tenantId.trim(), siteId: f.siteId.trim(), name: f.name.trim(), domain: f.domain.trim(), languages: [...f.languages],
    };
    await dismissOverlay(this.modalController, result, 'confirm');
  }

  protected onFormDataChange(formData: WebsiteAddFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(emptyWebsite());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);   // fresh form → clears stale Vest state
  }
}
