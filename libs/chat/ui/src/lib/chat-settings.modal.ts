import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { ChatSettingsFormModel, MatrixChatI18n } from '@okr/chat-util';

import { ChatSettingsForm } from './chat-settings.form';

/**
 * «Chat-Einstellungen» einer versteckten Gruppe: dismisses with the edited settings (role `confirm`);
 * the caller writes them to the group. The labels come from the chat store (`store.i18n`).
 */
@Component({
  selector: 'okr-chat-settings-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, ChatSettingsForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: i18n().settings_header() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-chat-settings-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n()"
          [showChatMode]="showChatMode()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class ChatSettingsModal {
  private readonly modalController = inject(ModalController);

  public readonly i18n = input.required<MatrixChatI18n>();
  /** The current settings of the group. */
  public readonly settings = input.required<ChatSettingsFormModel>();
  public readonly showChatMode = input(false);

  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected showForm = signal(true);
  protected readonly formData = linkedSignal<ChatSettingsFormModel>(() => ({ ...this.settings() }));

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n().cancel(),
    save: this.i18n().save(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set({ ...this.settings() });
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);   // fresh form → clears stale Vest state
  }

  protected onFormDataChange(formData: ChatSettingsFormModel): void {
    this.formData.set(formData);
  }
}
