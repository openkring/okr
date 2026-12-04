import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { UHU_I18N_KEYS, UhuI18n, UhuReviewNote } from '@okr/social-uhu-util';

import { UhuRejectForm } from './uhu-reject.form';

/**
 * «Zurückgeben» of a library entry in the review queue (spec 1.188 Q4): the moderator writes what the author should
 * change. Dismisses with the trimmed note (a string) and role 'confirm'; the bar shows once a valid note is written.
 */
@Component({
  selector: 'okr-uhu-reject-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, UhuRejectForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-uhu-reject-form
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
export class UhuRejectModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(UHU_I18N_KEYS) as UhuI18n;

  /** the title of the entry being returned, shown in the header */
  public readonly entryTitle = input('');

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal<UhuReviewNote>(() => ({ note: '' }));
  protected showForm = signal(true);

  protected readonly headerTitle = computed(() =>
    this.entryTitle() ? `${this.i18n.moderation_reject_title()}: ${this.entryTitle()}` : this.i18n.moderation_reject_title());
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.moderation_reject() } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData().note.trim(), 'confirm');
  }

  protected onFormDataChange(formData: UhuReviewNote): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set({ note: '' });
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0); // fresh form clears stale Vest state
  }
}
