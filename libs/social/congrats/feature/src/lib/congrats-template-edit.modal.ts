import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { CONGRATS_VARIANTS, CongratsModel, CongratsTemplateModel, CongratsVariant } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { AlertService, dismissOverlay } from '@okr/shared-util-angular';
import { fillCongratsText, safeStructuredClone } from '@okr/shared-util-core';

import { cardFileOf, CongratsTemplateService, fileToBase64 } from '@okr/social-congrats-data-access';
import { CongratsTemplateForm } from '@okr/social-congrats-ui';
import { CardFile, CONGRATS_I18N_KEYS, congratsFileType } from '@okr/social-congrats-util';

import { CongratsFilePicker } from './congrats-file-picker';
import { CongratsTipsModal } from './congrats-tips.modal';
import { CongratsViewModal } from './congrats-view.modal';

/** The drawings that changed: a new one, or null = removed. */
export type CongratsTemplateFiles = Partial<Record<CongratsVariant, File | null>>;

export interface CongratsTemplateEdit {
  template: CongratsTemplateModel;
  files: CongratsTemplateFiles;
}

/** A content admin designs the birthday card of the app. Does not inject the store (no store-DI contract). */
@Component({
  selector: 'okr-congrats-template-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, CongratsFilePicker, CongratsTemplateForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.template_birthday() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-congrats-file-picker #picker (picked)="setFile(pickingFor, $event)" />
      @if (formData(); as data) {
        <okr-congrats-template-form
          [i18n]="i18n"
          [formData]="data"
          (formDataChange)="formData.set($event)"
          [fileNames]="fileNames()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
          (fileSelect)="pickingFor = $event; picker.open()"
          (fileRemove)="setFile($event, null)"
          (preview)="preview($event)"
          (tips)="showTips()"
        />
      }
    </ion-content>
  `,
})
export class CongratsTemplateEditModal {
  private readonly modalController = inject(ModalController);
  private readonly alertService = inject(AlertService);
  private readonly templateService = inject(CongratsTemplateService);
  protected readonly i18n = inject(I18nService).translateAll(CONGRATS_I18N_KEYS);

  public readonly template = input.required<CongratsTemplateModel>();

  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly showForm = signal(true);
  protected readonly formData = linkedSignal(() => safeStructuredClone(this.template()));
  protected readonly files = signal<CongratsTemplateFiles>({});
  /** the drawing the open file dialog is for */
  protected pickingFor: CongratsVariant = 'default';

  protected readonly fileNames = computed(() => Object.fromEntries(CONGRATS_VARIANTS.map(variant => {
    const file = this.files()[variant];
    return [variant, file === undefined ? (this.template().files?.[variant]?.fileName ?? '') : (file?.name ?? '')];
  })) as Record<CongratsVariant, string>);
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save() } as ChangeConfirmationI18n));

  protected setFile(variant: CongratsVariant, file: File | null): void {
    this.formDirty.set(true);
    this.files.update(files => ({ ...files, [variant]: file }));
  }

  /** The card as a member would get it, with a sample name. */
  protected async preview(variant: CongratsVariant): Promise<void> {
    const data = this.formData();
    if (!data) return;
    try {
      const person = { firstName: variant === 'male' ? 'Peter' : 'Anna', gender: variant };
      const { design, sound, linkUrl, linkLabel } = data;
      const card: CongratsModel = {
        ...new CongratsModel(data.tenants[0]), authorName: data.senderName, recipientName: person.firstName, design, sound, linkUrl, linkLabel,
        title: fillCongratsText(data.title, person), text: fillCongratsText(data.text, person),
      };
      const file = await this.cardFile(this.fileNames()[variant] ? variant : 'default');
      const modal = await this.modalController.create({ component: CongratsViewModal, componentProps: { card, file }, cssClass: 'modal-fullscreen' });
      await modal.present();
    } catch (e) {
      console.error('CongratsTemplateEditModal.preview', e);
      void this.alertService.showToast(this.i18n.open_error());
    }
  }

  private async cardFile(variant: CongratsVariant): Promise<CardFile | undefined> {
    const picked = this.files()[variant];
    if (picked) return cardFileOf(congratsFileType(picked), await fileToBase64(picked));
    if (picked === null || !this.template().files?.[variant]) return undefined;
    return this.templateService.readFile(this.template().okey, variant);
  }

  protected async showTips(): Promise<void> {
    const modal = await this.modalController.create({ component: CongratsTipsModal });
    await modal.present();
  }

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, { template: this.formData(), files: this.files() } as CongratsTemplateEdit, 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.files.set({});
    this.formData.set(safeStructuredClone(this.template()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
