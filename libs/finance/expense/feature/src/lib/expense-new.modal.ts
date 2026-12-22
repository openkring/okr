import { Component, computed, effect, inject, input, model, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import {
  ModalController, ToastController,
  IonContent,
} from '@ionic/angular';

import { captureMessage } from '@sentry/angular';

import { PersonModelName } from '@okr/shared-models';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';

import { UploadService } from '@okr/avatar-data-access';
import { AddressService } from '@okr/subject-address-data-access';

import { ExpenseFormValue } from '@okr/finance-expense-util';
import { ExpenseForm, ExpenseFormI18n } from '@okr/finance-expense-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { readFileIntoMemory } from '@okr/shared-util-core';
import { RECEIPT_MIMETYPES } from '@okr/shared-constants';
import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { ExpenseStore, MEMBER_NO_IBAN, UPLOAD_FAILED } from './expense.store';
import { PFX } from './scope';

/** The most receipts one expense takes. */
const MAX_RECEIPTS = 10;

@Component({
  selector: 'okr-expense-new-modal',
  standalone: true,
  imports: [
    Header, ChangeConfirmation, ExpenseForm,
    IonContent,
  ],
  providers: [ExpenseStore],
  template: `
    <okr-header [i18n]="{ title: i18n.title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()"
        (cancelClicked)="dismiss()" (saveClicked)="onSubmit()" />
    }
    <ion-content>
      @if (store.submitStep() !== 'idle') {
        <p style="text-align:center; padding: 8px;">{{ store.submitLabel() }}</p>
      } @else if (files().length === 0) {
        <p style="text-align:center; padding: 8px; color: var(--ion-color-medium);">{{ i18n.receipt_hint() }}</p>
      }
      <okr-expense-form
        [i18n]="formI18n"
        [favoriteIban]="favoriteIban()"
        [allowMember]="allowMember()"
        [(formData)]="formValue"
        [(files)]="files"
        [maxFiles]="maxReceipts"
        (pickFiles)="onPickFiles()"
        (dirty)="formDirty.set($event)"
        (valid)="isValid.set($event)"
      />
    </ion-content>
  `,
})
export class ExpenseNewModal {
  protected readonly store = inject(ExpenseStore);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly uploadService = inject(UploadService);
  private readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });
  private readonly addressService = inject(AddressService);
  private readonly appStore = inject(AppStore);
  private readonly i18nService = inject(I18nService);

  protected readonly i18n = this.i18nService.translateAll({
    title:          PFX + 'new.title',
    cancel:         PFX + 'new.cancel',
    save:           PFX + 'new.save',
    receipt_hint:   PFX + 'new.receiptHint',
    abstract_label: PFX + 'field.abstract',
    amount_label:   PFX + 'field.amount',
    currency_label: PFX + 'field.currency',
    transfer_label: PFX + 'field.transfer.label',
    transfer_me:    PFX + 'field.transfer.me',
    transfer_issuer: PFX + 'field.transfer.issuer',
    transfer_member: PFX + 'field.transfer.member',
    member_label:   PFX + 'field.member.label',
    member_select:  PFX + 'field.member.select',
    member_iban_hint: PFX + 'field.member.ibanHint',
    iban_label:     PFX + 'field.iban.label',
    iban_on:        PFX + 'field.iban.on',
    iban_profile_hint: PFX + 'field.iban.profileHint',
    iban_change:    PFX + 'field.iban.change',
    note_label:     PFX + 'field.note',
    belege_label:   PFX + 'field.belege.label',
    belege_pick:    PFX + 'field.belege.pick',
    toast_success:  PFX + 'submit.done',
    toast_error:    PFX + 'submit.error',
    toast_member_no_iban: PFX + 'submit.memberNoIban',
    toast_upload_failed: PFX + 'submit.uploadFailed',
    toast_file_unreadable: PFX + 'new.fileUnreadable',
  });

  /** Offer 'an Mitglied' — set by the list only on expense/all (treasurers). */
  public readonly allowMember = input(false);

  protected formValue = model<ExpenseFormValue>({
    abstract: '', amountCHF: 0, currency: 'CHF', transferTo: 'me', iban: '', memberKey: '', memberName: '', accountKey: '', costCenterId: '', note: '',
  });
  protected files = model<File[]>([]);
  protected readonly isValid = signal(false);
  protected readonly formDirty = signal(false);

  private readonly ibansResource = rxResource({
    stream: () => {
      // Bank-account addresses are linked to the person via 'person.<key>' (modelType-prefixed).
      const parentKey = `${PersonModelName}.${this.appStore.currentUser()?.personKey ?? ''}`;
      return this.addressService.listBankAccounts(parentKey);
    },
  });

  /** The user's favorite bank-account IBAN, or '' if none is stored. */
  protected readonly favoriteIban = computed(() =>
    (this.ibansResource.value() ?? []).find(a => a.isFavorite)?.iban ?? ''
  );

  // The Vest suite already requires a valid IBAN when transferTo='me', so isValid() covers it.
  protected readonly showConfirmation = computed(() =>
    this.isValid() && this.formDirty() && this.files().length > 0 && this.store.canSubmit()
  );

  protected readonly changeConfirmationI18n = computed<ChangeConfirmationI18n>(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.save(),
  }));

  protected readonly formI18n: ExpenseFormI18n = {
    abstract_label:   this.i18n.abstract_label,
    amount_label:     this.i18n.amount_label,
    currency_label:   this.i18n.currency_label,
    transfer_label:   this.i18n.transfer_label,
    transfer_me:      this.i18n.transfer_me,
    transfer_issuer:  this.i18n.transfer_issuer,
    transfer_member:  this.i18n.transfer_member,
    member_label:     this.i18n.member_label,
    member_select:    this.i18n.member_select,
    member_iban_hint: this.i18n.member_iban_hint,
    iban_label:       this.i18n.iban_label,
    iban_on:          this.i18n.iban_on,
    iban_profile_hint: this.i18n.iban_profile_hint,
    iban_change:      this.i18n.iban_change,
    note_label:       this.i18n.note_label,
    belege_label:     this.i18n.belege_label,
    belege_pick:      this.i18n.belege_pick,
  };

  protected readonly maxReceipts = MAX_RECEIPTS;
  private ibanPrefilled = false;

  constructor() {
    // Seed the form's IBAN with the user's favorite once it loads, so it is used for
    // validation/submission. Seed ONCE only — otherwise a resource re-emit would overwrite
    // an IBAN the user deliberately changed via "Andere IBAN verwenden".
    effect(() => {
      const fav = this.favoriteIban();
      if (fav && !this.ibanPrefilled) {
        this.ibanPrefilled = true;
        this.formValue.update(v => ({ ...v, iban: fav }));
      }
    });
  }

  protected async onPickFiles(): Promise<void> {
    // one picker for file dialog, gallery and camera; the plain file pick stays where the picker is not provided.
    // No await before the call: the file dialog must open inside the tap's user activation (Safari).
    const files = this.filePicker
      ? await this.filePicker.pickFiles({ preset: 'receipt', multiple: true, max: MAX_RECEIPTS - this.files().length })
      : await this.uploadService.pickMultipleFiles(RECEIPT_MIMETYPES);
    const picked = await this.readPicked(files);
    if (picked.length > 0) {
      this.formDirty.set(true);
      this.files.update(fs => [...fs, ...picked].slice(0, MAX_RECEIPTS));
    }
  }

  /**
   * The picked files with their bytes in memory. The form is submitted a minute or more after the
   * picking, and an iOS file handle may be dead by then (SCS-C0): an unreadable file is refused here,
   * before an expense exists.
   */
  private async readPicked(picked: File[]): Promise<File[]> {
    const readable: File[] = [];
    for (const file of picked) {
      try {
        readable.push(await readFileIntoMemory(file));
      } catch (ex) {
        captureMessage('Picked receipt is unreadable', {
          level: 'warning',
          extra: { fileSize: file.size, fileType: file.type || '(empty)', message: ex instanceof Error ? ex.message : String(ex) },
        });
        await this.showError(this.i18n.toast_file_unreadable().replace('{name}', file.name));
      }
    }
    return readable;
  }

  protected async onSubmit(): Promise<void> {
    this.store.resetSubmit();
    await this.store.submit(this.formValue(), this.files());

    if (this.store.submitStep() === 'done') {
      const toast = await this.toastController.create({
        message: this.i18n.toast_success(),
        duration: 3000,
        color: 'success',
      });
      await toast.present();
      await dismissOverlay(this.modalController, null, 'confirm');
    } else if (this.store.submitStep() === 'error') {
      await this.showError(this.submitErrorText());
    }
  }

  private submitErrorText(): string {
    switch (this.store.submitError()) {
      case MEMBER_NO_IBAN: return this.i18n.toast_member_no_iban();
      case UPLOAD_FAILED:  return this.i18n.toast_upload_failed();
      default:             return this.i18n.toast_error();
    }
  }

  private async showError(message: string): Promise<void> {
    const toast = await this.toastController.create({ message, duration: 6000, color: 'danger' });
    await toast.present();
  }

  protected async dismiss(): Promise<void> {
    await dismissOverlay(this.modalController, null, 'cancel');
  }
}
