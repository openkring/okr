import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { CongratsModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { AlertService, dismissOverlay } from '@okr/shared-util-angular';
import { getAvatarName, safeStructuredClone } from '@okr/shared-util-core';

import { cardFileOf, CongratsService, fileToBase64 } from '@okr/social-congrats-data-access';
import { CongratsForm } from '@okr/social-congrats-ui';
import { CONGRATS_I18N_KEYS, CONGRATS_MIME_TYPES, congratsFileType } from '@okr/social-congrats-util';

import { CongratsViewModal } from './congrats-view.modal';

/** What the author changed: the card, and its file when a new one was picked (null = removed). */
export interface CongratsEdit {
  card: CongratsModel;
  file: File | null | undefined;
}

/** The author prepares a card. Does not inject the store (no store-DI contract). */
@Component({
  selector: 'okr-congrats-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, CongratsForm, IonContent],
  styles: [`input[type="file"] { display: none; }`],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <input #picker type="file" [accept]="accept" (change)="onPicked($event)" />
      @if (formData(); as data) {
        <okr-congrats-form
          [i18n]="i18n"
          [formData]="data"
          (formDataChange)="formData.set($event)"
          [fileName]="fileName()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
          (recipientSelect)="selectRecipient()"
          (fileSelect)="chooseFile(picker)"
          (fileRemove)="setFile(null)"
          (preview)="preview()"
        />
      }
    </ion-content>
  `,
})
export class CongratsEditModal {
  private readonly modalController = inject(ModalController);
  private readonly modelSelectService = inject(ModelSelectService);
  private readonly alertService = inject(AlertService);
  private readonly congratsService = inject(CongratsService);
  private readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });
  protected readonly i18n = inject(I18nService).translateAll(CONGRATS_I18N_KEYS);

  public readonly card = input.required<CongratsModel>();

  protected readonly accept = [...CONGRATS_MIME_TYPES, '.html'].join(',');
  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly showForm = signal(true);
  protected readonly formData = linkedSignal(() => safeStructuredClone(this.card()));
  protected readonly file = signal<File | null | undefined>(undefined);

  protected readonly fileName = computed(() => {
    const file = this.file();
    return file === undefined ? this.card().fileName : (file?.name ?? '');
  });
  protected readonly title = computed(() => (this.card().okey ? this.i18n.edit_label() : this.i18n.create_label()));
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save() } as ChangeConfirmationI18n));

  protected async selectRecipient(): Promise<void> {
    const avatar = await this.modelSelectService.selectPersonAvatar();
    if (!avatar?.key) return;
    this.formDirty.set(true);
    this.formData.update(card => card && ({ ...card, recipientKey: avatar.key, recipientName: getAvatarName(avatar) }));
  }

  /** No `await` before the picker or the input opens: Safari. */
  protected chooseFile(picker: HTMLInputElement): void {
    if (!this.filePicker) {
      picker.click();
      return;
    }
    void this.filePicker.pickFiles({ preset: 'document', multiple: false, mimeTypes: CONGRATS_MIME_TYPES })
      .then(files => { if (files[0]) this.setFile(files[0]); })
      .catch((e: unknown) => {
        console.error('CongratsEditModal.chooseFile: picking a file failed', e);
        void this.alertService.showToast(this.i18n.file_invalid());
      });
  }

  protected onPicked(event: Event): void {
    const picker = event.target as HTMLInputElement;
    const picked = picker.files?.[0];
    picker.value = ''; // the same file may be picked again
    if (picked) this.setFile(picked);
  }

  protected setFile(file: File | null): void {
    if (file && !congratsFileType(file)) {
      void this.alertService.showToast(this.i18n.file_invalid());
      return;
    }
    this.formDirty.set(true);
    this.file.set(file);
  }

  /** The card as the recipient will see it, envelope and music included. */
  protected async preview(): Promise<void> {
    const card = this.formData();
    if (!card) return;
    try {
      const picked = this.file();
      const file = picked ? cardFileOf(congratsFileType(picked), await fileToBase64(picked))
        : picked === null ? undefined : await this.congratsService.readFile(this.card());
      const modal = await this.modalController.create({ component: CongratsViewModal, componentProps: { card, file }, cssClass: 'modal-fullscreen' });
      await modal.present();
    } catch (e) {
      console.error('CongratsEditModal.preview', e);
      void this.alertService.showToast(this.i18n.open_error());
    }
  }

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, { card: this.formData(), file: this.file() } as CongratsEdit, 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.file.set(undefined);
    this.formData.set(safeStructuredClone(this.card()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
