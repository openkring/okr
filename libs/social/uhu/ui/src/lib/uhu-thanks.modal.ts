import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { UHU_I18N_KEYS, UhuI18n } from '@okr/social-uhu-util';

import { UhuThanksForm, UhuThanksFormModel } from './uhu-thanks.form';

/** Says thanks with an optional note (≤ 200). Dismisses with the note (string) and role 'confirm'. */
@Component({
  selector: 'okr-uhu-thanks-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Header, ChangeConfirmation, UhuThanksForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.action_thank() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" [showCancel]="formDirty()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-uhu-thanks-form
        [formData]="formData()"
        (formDataChange)="onFormDataChange($event)"
        [i18n]="i18n"
        [showForm]="showForm()"
        (dirty)="formDirty.set($event)"
        (valid)="formValid.set($event)"
      />
    </ion-content>
  `,
})
export class UhuThanksModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(UHU_I18N_KEYS) as UhuI18n;

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = signal<UhuThanksFormModel>({ note: '' });
  protected showForm = signal(true);

  // opens prefilled with a valid choice (no note), so the bar shows from the start
  protected showConfirmation = computed(() => this.formValid());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.action_thank() } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData().note.trim(), 'confirm');
  }

  protected onFormDataChange(formData: UhuThanksFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set({ note: '' });
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
