import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { PresentationStop } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { coerceBoolean, safeStructuredClone } from '@okr/shared-util-core';

import { PresentationStopForm } from '@okr/instruments-presentation-ui';
import { PRESENTATION_I18N_KEYS, PresentationI18n } from '@okr/instruments-presentation-util';

/**
 * Per-stop editor: edits a clone of one stop of the path (transition, duration, easing, via overview, dwell
 * time, presenter notes). Returns the edited stop via `dismiss(stop, 'confirm')`; the header's trash icon
 * dismisses with role `'delete'` and the store removes the stop from the path.
 */
@Component({
  selector: 'okr-presentation-stop-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, PresentationStopForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true"
      [actionIcon]="isReadOnly() ? '' : 'trash'" [actionTitle]="i18n.delete()" (actionClicked)="remove()" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-presentation-stop-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [showForm]="showForm()"
          [readOnly]="isReadOnly()"
          [i18n]="i18n"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class PresentationStopEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(PRESENTATION_I18N_KEYS) as PresentationI18n;

  public readonly stop = input.required<PresentationStop>();
  public readonly readOnly = input(false);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  protected formDirty = signal(false);
  protected formValid = signal(false);
  public formData = linkedSignal(() => safeStructuredClone(this.stop()));
  protected showForm = signal(true);

  protected readonly headerTitle = computed(() => {
    switch (this.stop().kind) {
      case 'item': return this.i18n.stopKind_item();
      case 'viewport': return this.i18n.stopKind_viewport();
      case 'overview': return this.i18n.stopKind_overview();
    }
  });
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.changeConfirmation_cancel(),
    save: this.i18n.changeConfirmation_ok(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.stop()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  public async remove(): Promise<void> {
    if (this.isReadOnly()) return;
    await dismissOverlay(this.modalController, null, 'delete');
  }

  protected onFormDataChange(formData: PresentationStop): void {
    this.formData.set(formData);
  }
}
