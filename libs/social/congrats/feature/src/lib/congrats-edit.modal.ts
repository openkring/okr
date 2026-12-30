import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { CongratsModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { AlertService, dismissOverlay } from '@okr/shared-util-angular';
import { getAvatarName, safeStructuredClone } from '@okr/shared-util-core';

import { cardFileOf, CongratsService, fileToBase64 } from '@okr/social-congrats-data-access';
import { CongratsForm } from '@okr/social-congrats-ui';
import { applyStarter, CONGRATS_I18N_KEYS, congratsFileType, CongratsStarter } from '@okr/social-congrats-util';

import { CongratsFilePicker } from './congrats-file-picker';
import { CongratsTipsModal } from './congrats-tips.modal';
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
  imports: [Header, ChangeConfirmation, CongratsFilePicker, CongratsForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-congrats-file-picker #picker (picked)="setFile($event)" />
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
          (fileSelect)="picker.open()"
          (fileRemove)="setFile(null)"
          (preview)="preview()"
          (tips)="showTips()"
          (starterSelect)="start($event)"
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
  protected readonly i18n = inject(I18nService).translateAll(CONGRATS_I18N_KEYS);

  public readonly card = input.required<CongratsModel>();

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

  protected setFile(file: File | null): void {
    this.formDirty.set(true);
    this.file.set(file);
  }

  protected async start(starter: CongratsStarter): Promise<void> {
    const data = this.formData();
    if (!data) return;
    if ((data.title || data.text) && !await this.alertService.confirm(this.i18n.starter_replace(), true)) return;
    this.formDirty.set(true);
    this.formData.set(applyStarter(data, starter, { title: this.i18n[`starter_${starter}_title`](), text: this.i18n[`starter_${starter}_text`]() }));
  }

  protected async showTips(): Promise<void> {
    const modal = await this.modalController.create({ component: CongratsTipsModal });
    await modal.present();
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
