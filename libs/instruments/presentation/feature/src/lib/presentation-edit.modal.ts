import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { PresentationModel, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { coerceBoolean, safeStructuredClone } from '@okr/shared-util-core';

import { PresentationForm } from '@okr/instruments-presentation-ui';
import { PRESENTATION_I18N_KEYS, PresentationI18n } from '@okr/instruments-presentation-util';

/**
 * Create / settings modal of a presentation (name, description, publishing, auto-advance, background, tags).
 * The canvas itself is edited on the editor page. Edits a clone and returns it via `dismiss(data, 'confirm')`;
 * the store persists. It does not inject the store (store↔modal import).
 */
@Component({
  selector: 'okr-presentation-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, PresentationForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-presentation-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [currentUser]="currentUser()"
          [tenantId]="appStore.tenantId()"
          [allTags]="allTags()"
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
export class PresentationEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly appStore = inject(AppStore);
  protected readonly i18n = inject(I18nService).translateAll(PRESENTATION_I18N_KEYS) as PresentationI18n;

  public readonly presentation = input.required<PresentationModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly readOnly = input(true);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  protected formDirty = signal(false);
  protected formValid = signal(false);
  public formData = linkedSignal(() => safeStructuredClone(this.presentation()));
  protected showForm = signal(true);

  protected readonly allTags = computed(() => this.appStore.getTags('presentation'));
  protected readonly headerTitle = computed(() =>
    this.presentation().okey ? this.i18n.settings_label() : this.i18n.create_label());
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
    this.formData.set(safeStructuredClone(this.presentation()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFormDataChange(formData: PresentationModel): void {
    this.formData.set(formData);
  }
}
