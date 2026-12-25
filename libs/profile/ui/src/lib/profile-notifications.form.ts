import { Component, computed, effect, input, model, output } from "@angular/core";
import { form } from "@angular/forms/signals";
import { IonAccordion, IonItem, IonLabel } from "@ionic/angular";

import { NOTIFICATION_SOURCES, NotificationSettings, NotificationSource } from "@okr/shared-models";
import { ErrorNote, NotificationSettingsTable } from "@okr/shared-ui";
import { validateVestTree, vestErrors } from "@okr/shared-util-angular";
import { coerceBoolean, withChatForInvoice } from "@okr/shared-util-core";
import { ProfileI18n, profileNotificationsValidations } from "@okr/profile-util";

/**
 * Spec 1.241 §10 — «Benachrichtigungen»: how the member is notified, per source. No submit button: the
 * change-confirmation of the profile saves it, apart from the user (`UserService.saveNotifications`).
 */
@Component({
  selector: 'okr-profile-notifications-accordion',
  standalone: true,
  imports: [IonAccordion, IonItem, IonLabel, ErrorNote, NotificationSettingsTable],
  template: `
  <ion-accordion toggle-icon-slot="start" value="profile-notifications">
    <ion-item slot="header" [color]="color()">
        <ion-label>{{ i18n().notifications_title() }}</ion-label>
    </ion-item>
    <div slot="content">
      @if (showForm()) {
        <form novalidate>
          <ion-item lines="none">
            <ion-label class="ion-text-wrap">{{ i18n().notifications_description() }}</ion-label>
          </ion-item>
          <okr-notification-settings [value]="formData()" (valueChange)="onSettingsChange($event)" [sources]="shownSources()" [readOnly]="isReadOnly()" />
          <okr-error-note [errors]="notificationsErrors()" />
        </form>
      }
    </div>
  </ion-accordion>
  `,
})
export class ProfileNotificationsAccordion {
  // inputs
  public readonly i18n = input.required<ProfileI18n>();
  /** the full map, seeded once by the parent (notificationSettingsOf) */
  public formData = model.required<NotificationSettings>();
  /** the sources this tenant uses (visibleNotificationSources) */
  public readonly sources = input<readonly NotificationSource[]>(NOTIFICATION_SOURCES);
  public readonly showForm = input<boolean>(true);   // toggled by the parent to reset the form
  public readonly color = input('primary');          // color of the accordion header
  public readonly readOnly = input<boolean>(true);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly notificationsForm = form(this.formData, (path) => validateVestTree(path, profileNotificationsValidations));
  private readonly validationResult = vestErrors(this.notificationsForm);
  protected readonly notificationsErrors = computed(() => this.validationResult().getErrors('notifications'));

  protected readonly shownSources = computed(() => withChatForInvoice(this.sources(), this.formData()));

  constructor() {
    effect(() => this.valid.emit(this.notificationsForm().valid()));
  }

  /******************************* actions *************************************** */
  protected onSettingsChange(settings: NotificationSettings): void {
    this.dirty.emit(true);
    this.formData.set(settings);
  }
}
