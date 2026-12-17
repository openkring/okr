import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import {
  newSecurityEventNoteFormModel, SECURITY_EVENT_PAGE_I18N_KEYS, SecurityEventNoteFormModel, SecurityEventPageI18n,
} from '@okr/security-event-util';

import { SecurityEventNoteForm } from './security-event-note.form';

/** Asks for a case-history note; dismisses with `{ note }` (trimmed) and role 'confirm'. */
@Component({
  selector: 'okr-security-event-note-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Header, ChangeConfirmation, SecurityEventNoteForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n.note_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-security-event-note-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class SecurityEventNoteModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store opens this modal, importing it back would be circular
  protected readonly i18n = inject(I18nService).translateAll(SECURITY_EVENT_PAGE_I18N_KEYS) as SecurityEventPageI18n;

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected readonly formData = signal<SecurityEventNoteFormModel>(newSecurityEventNoteFormModel());
  protected showForm = signal(true);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.note_save(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, { note: this.formData().note.trim() }, 'confirm');
  }

  protected onFormDataChange(formData: SecurityEventNoteFormModel): void {
    this.formData.set(formData);
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(newSecurityEventNoteFormModel());
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0); // fresh form → clears stale Vest state
  }
}
