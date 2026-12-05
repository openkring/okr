import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { UhuLibraryEntryModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { safeStructuredClone } from '@okr/shared-util-core';
import { UHU_I18N_KEYS, UhuI18n } from '@okr/social-uhu-util';

import { UhuLibraryEntryForm } from './uhu-library-entry.form';

/**
 * Write or edit a library entry (spec 1.188 §10). Dismisses with the edited `UhuLibraryEntryModel` and role 'confirm'.
 * The feature layer never opens a hidden entry here.
 */
@Component({
  selector: 'okr-uhu-library-entry-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, UhuLibraryEntryForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-uhu-library-entry-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [topics]="topics()"
          [topicLabels]="topicLabels()"
          [canUploadVideo]="canUploadVideo()"
          [uploadVideo]="upload()"
          [videoFailed]="videoFailed() || uploadFailed()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class UhuLibraryEntryEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(UHU_I18N_KEYS) as UhuI18n;

  public readonly entry = input.required<UhuLibraryEntryModel>();
  /** topic keys and their labels (parallel arrays) */
  public readonly topics = input<string[]>([]);
  public readonly topicLabels = input<string[]>([]);
  /** true only for a saved entry */
  public readonly canUploadVideo = input(false);
  public readonly uploadVideo = input<((file: File) => Promise<string | undefined>) | undefined>();
  public readonly videoFailed = input(false);

  /**
   * componentProps reach the modal once, so the feature layer cannot flip `videoFailed` after the upload: the modal
   * follows the result of `uploadVideo` itself (undefined = failed; reset when the next upload starts).
   */
  private readonly uploadFailed = signal(false);
  protected readonly upload = computed(() => {
    const uploadVideo = this.uploadVideo();
    if (!uploadVideo) return undefined;
    return async (file: File): Promise<string | undefined> => {
      this.uploadFailed.set(false);
      const path = await uploadVideo(file);
      this.uploadFailed.set(!path);
      return path;
    };
  });

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal<UhuLibraryEntryModel | undefined>(() => safeStructuredClone(this.entry()));
  protected showForm = signal(true);

  protected readonly headerTitle = computed(() => (this.entry().title ? this.entry().title : this.i18n.entry_new()));
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save() } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  protected onFormDataChange(formData: UhuLibraryEntryModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.entry()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0); // fresh form clears stale Vest state
  }
}
