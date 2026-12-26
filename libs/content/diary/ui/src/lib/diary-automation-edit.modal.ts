import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { DiaryAutomation } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { safeStructuredClone } from '@okr/shared-util-core';

import { DiaryI18n } from '@okr/content-diary-util';
import { DiaryAutomationForm } from './diary-automation.form';

/** «Automatische Einträge» (spec 1.245). Dismisses with the edited settings and role 'confirm'. */
@Component({
  selector: 'okr-diary-automation-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, DiaryAutomationForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n().automation_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-diary-automation-form [formData]="formData()" (formDataChange)="onFormDataChange($event)"
        [i18n]="i18n()" [locale]="locale()" [showForm]="showForm()"
        (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
    </ion-content>
  `,
})
export class DiaryAutomationEditModal {
  private readonly modalController = inject(ModalController);

  // inputs — no store injected
  public readonly automation = input.required<DiaryAutomation>();
  public readonly i18n = input.required<DiaryI18n>();
  public readonly locale = input.required<string>();

  protected formDirty = signal(false);
  protected formValid = signal(false);
  public formData = linkedSignal(() => safeStructuredClone(this.automation()) as DiaryAutomation);
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n().cancel(), save: this.i18n().save(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.automation()) as DiaryAutomation);
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFormDataChange(formData: DiaryAutomation): void {
    this.formData.set(formData);
  }
}
