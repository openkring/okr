import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { UHU_I18N_KEYS, UhuI18n } from '@okr/social-uhu-util';

import { UhuRatingForm, UhuRatingFormModel } from './uhu-rating.form';

/** No stars preselected: the requester picks a value (the suite requires 1..5), so the bar shows only then. */
const newRating = (): UhuRatingFormModel => ({ stars: 0, text: '' });

/** Rates a helper: stars and an optional comment, the anonymity hint above. Dismisses with `{ stars, text }` and role 'confirm'. */
@Component({
  selector: 'okr-uhu-rating-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Header, ChangeConfirmation, UhuRatingForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.action_rate() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-uhu-rating-form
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
export class UhuRatingModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(UHU_I18N_KEYS) as UhuI18n;

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = signal<UhuRatingFormModel>(newRating());
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.action_rate() } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    const { stars, text } = this.formData();
    await dismissOverlay(this.modalController, { stars, text: text.trim() }, 'confirm');
  }

  protected onFormDataChange(formData: UhuRatingFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(newRating());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
