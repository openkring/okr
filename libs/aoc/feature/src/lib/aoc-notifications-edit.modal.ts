import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { NOTIFICATION_SOURCES, NotificationSettings, NotificationSource, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { EditorSaveRun } from '@okr/shared-util-angular';
import { UserNotificationForm } from '@okr/user-ui';
import { convertUserToNotificationForm, USER_I18N_KEYS, UserI18n } from '@okr/user-util';

/**
 * How one user is notified, edited by an admin (spec 1.241 §10): the same form as in the user editor.
 * Injects no store: AocNotificationsStore opens it and passes the save.
 */
@Component({
  selector: 'okr-aoc-notifications-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, UserNotificationForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: name() }" [isModal]="true" [showCloseButton]="!saveRun.isLocked()" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (showForm()) {
        <okr-user-notification-form [i18n]="i18n" [formData]="formData()" (formDataChange)="formData.set($event)"
          [sources]="sources()" [readOnly]="saveRun.isSaving()"
          (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
      }
    </ion-content>
  `,
})
export class AocNotificationsEditModal {
  protected readonly i18n = inject(I18nService).translateAll(USER_I18N_KEYS) as UserI18n;

  // inputs
  /** the user as stored when the modal was opened */
  public readonly user = input.required<UserModel>();
  public readonly name = input.required<string>();
  /** the sources this tenant uses (visibleNotificationSources) */
  public readonly sources = input<readonly NotificationSource[]>(NOTIFICATION_SOURCES);
  /** `false` = not saved, the error was shown; the modal stays open with the input */
  public readonly saveSettings = input.required<(edited: NotificationSettings) => Promise<boolean>>();

  // signals
  /** seeded once: `user` is set by the opener and never follows the live list */
  protected readonly formData = linkedSignal(() => convertUserToNotificationForm(this.user()));
  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly showForm = signal(true);
  protected readonly saveRun = new EditorSaveRun();

  // derived
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty() && !this.saveRun.isSaving());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save() } as ChangeConfirmationI18n));

  /******************************* actions *************************************** */
  protected async save(): Promise<void> {
    await this.saveRun.run(() => this.saveSettings()(this.formData().notifications));
  }

  protected cancel(): void {
    this.formDirty.set(false);
    this.formData.set(convertUserToNotificationForm(this.user()));
    // re-mount the form so that its field state starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
