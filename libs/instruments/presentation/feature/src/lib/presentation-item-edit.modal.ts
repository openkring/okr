import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { PresentationItem } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { coerceBoolean, safeStructuredClone } from '@okr/shared-util-core';

import { PresentationItemForm } from '@okr/instruments-presentation-ui';
import { PRESENTATION_I18N_KEYS, PresentationI18n } from '@okr/instruments-presentation-util';

/**
 * Per-item editor: edits a clone of one canvas item (text, colour, rotation, position, size). Returns the edited
 * item via `dismiss(item, 'confirm')`; the header's trash icon dismisses with role `'delete'`, and the store then
 * removes the item together with its stops. The store writes onto the latest presentation.
 */
@Component({
  selector: 'okr-presentation-item-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, PresentationItemForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true"
      [actionIcon]="isReadOnly() ? '' : 'trash'" [actionTitle]="i18n.delete()" (actionClicked)="remove()" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-presentation-item-form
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
export class PresentationItemEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(PRESENTATION_I18N_KEYS) as PresentationI18n;

  public readonly item = input.required<PresentationItem>();
  public readonly readOnly = input(false);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  protected formDirty = signal(false);
  protected formValid = signal(false);
  public formData = linkedSignal(() => safeStructuredClone(this.item()));
  protected showForm = signal(true);

  protected readonly headerTitle = computed(() => {
    switch (this.item().kind) {
      case 'text': return this.i18n.kind_text();
      case 'image': return this.i18n.kind_image();
      case 'video': return this.i18n.kind_video();
      case 'document': return this.i18n.kind_document();
      case 'section': return this.i18n.kind_section();
      case 'frame': return this.i18n.kind_frame();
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
    this.formData.set(safeStructuredClone(this.item()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  public async remove(): Promise<void> {
    if (this.isReadOnly()) return;
    await dismissOverlay(this.modalController, null, 'delete');
  }

  protected onFormDataChange(formData: PresentationItem): void {
    this.formData.set(formData);
  }
}
