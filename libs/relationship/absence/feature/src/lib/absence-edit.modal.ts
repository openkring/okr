import { Component, computed, DestroyRef, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController, ToastController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay, showToast } from '@okr/shared-util-angular';

import { AbsenceService } from '@okr/relationship-absence-data-access';
import { AbsenceForm } from '@okr/relationship-absence-ui';
import { ABSENCE_I18N_KEYS, AbsenceFormModel, AbsenceI18n, applyAbsenceForm, toAbsenceForm } from '@okr/relationship-absence-util';

/** What the modal answers with role 'confirm'. */
export interface AbsenceEditResult {
  /** as saved, with its okey */
  absence: AbsenceModel;
  /** the person asked to decline their events of these days */
  declineEvents: boolean;
}

/**
 * Enters or changes an absence. Saves it itself and dismisses with an `AbsenceEditResult`; without a connection or
 * after a failed write it stays open. Lives in the feature lib because it injects the data-access service. No store is
 * injected here — `AbsenceStore` opens this modal, importing it back would be circular.
 */
@Component({
  selector: 'okr-absence-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, AbsenceForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-absence-form
        [formData]="formData()"
        (formDataChange)="onFormDataChange($event)"
        [i18n]="i18n"
        [isNew]="isNew()"
        [today]="today()"
        [canDecline]="canDecline()"
        [readOnly]="isSaving()"
        [showForm]="showForm()"
        (dirty)="formDirty.set($event)"
        (valid)="formValid.set($event)"
      />
    </ion-content>
  `,
})
export class AbsenceEditModal {
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly destroyRef = inject(DestroyRef);
  private readonly absenceService = inject(AbsenceService);
  protected readonly i18n = inject(I18nService).translateAll(ABSENCE_I18N_KEYS) as AbsenceI18n;

  // inputs
  public readonly absence = input.required<AbsenceModel>();
  public readonly isNew = input.required<boolean>();
  public readonly canDecline = input.required<boolean>();

  // signals
  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected formData = linkedSignal(() => toAbsenceForm(this.absence()));
  protected showForm = signal(true);
  protected isSaving = signal(false);

  // derived
  protected readonly today = this.absenceService.today;
  protected readonly title = computed(() => this.isNew() ? this.i18n.add() : this.i18n.edit());
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty() && !this.isSaving());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.title() } as ChangeConfirmationI18n));

  /******************************* actions *************************************** */
  public async save(): Promise<void> {
    if (this.isSaving()) return;
    this.isSaving.set(true);
    try {
      // offline, Firestore would keep the write waiting and never answer
      if (navigator.onLine === false) {
        await showToast(this.toastController, this.i18n.save_offline());
        return;
      }
      const form = this.formData();
      const absence = applyAbsenceForm(this.absence(), form);
      const okey = this.isNew()
        ? await this.absenceService.create(absence, this.i18n.save_error())
        : await this.absenceService.update(absence, this.i18n.save_error());
      if (!okey) return; // the service has shown save_error
      if (this.destroyRef.destroyed) return; // closed meanwhile: a dismiss would hit whatever is open now
      const result: AbsenceEditResult = { absence: { ...absence, okey }, declineEvents: this.canDecline() && form.declineEvents };
      await dismissOverlay(this.modalController, result, 'confirm');
    } finally {
      this.isSaving.set(false);
    }
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(toAbsenceForm(this.absence()));
    // re-mount the form so its field state (touched, error notes) starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFormDataChange(formData: AbsenceFormModel): void {
    this.formData.set(formData);
  }
}
