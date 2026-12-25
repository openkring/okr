import { Component, computed, effect, input, model, output } from "@angular/core";
import { form } from "@angular/forms/signals";
import { IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle } from "@ionic/angular";

import { NOTIFICATION_SOURCES, NotificationSettings, NotificationSource, UserModel } from "@okr/shared-models";
import { ErrorNote, NotificationSettingsTable } from "@okr/shared-ui";
import { validateVestTree, vestErrors } from "@okr/shared-util-angular";
import { coerceBoolean, withChatForInvoice } from "@okr/shared-util-core";

import { UserI18n, UserNotificationFormModel, userNotificationFormValidations } from "@okr/user-util";

@Component({
  selector: 'okr-user-notification-form',
  standalone: true,
  imports: [
    ErrorNote, NotificationSettingsTable,
    IonCard, IonCardHeader, IonCardContent, IonCardTitle, IonCardSubtitle
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    <form novalidate>
      <ion-card>
        <ion-card-header>
          <ion-card-title>{{ i18n().notification_title() }}</ion-card-title>
          <ion-card-subtitle>{{ i18n().notification_description() }}</ion-card-subtitle>
        </ion-card-header>
        <ion-card-content class="ion-no-padding">
          <okr-notification-settings [value]="formData().notifications" (valueChange)="onSettingsChange($event)" [sources]="shownSources()" [readOnly]="isReadOnly()" />
          <okr-error-note [errors]="notificationsErrors()" />
        </ion-card-content>
      </ion-card>
    </form>
  `
})
export class UserNotificationForm {
  public readonly i18n = input.required<UserI18n>();
  public formData = model.required<UserNotificationFormModel>();
  public currentUser = input<UserModel | undefined>();
  /** the sources this tenant uses (visibleNotificationSources) */
  public readonly sources = input<readonly NotificationSource[]>(NOTIFICATION_SOURCES);
  public readonly readOnly = input(true);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  // signals
  public dirty = output<boolean>();
  public valid = output<boolean>();

  // validation and errors
  protected readonly notificationForm = form(this.formData, (path) => validateVestTree(path, userNotificationFormValidations));
  private readonly validationResult = vestErrors(this.notificationForm);
  protected readonly notificationsErrors = computed(() => this.validationResult().getErrors('notifications'));

  protected readonly shownSources = computed(() => withChatForInvoice(this.sources(), this.formData().notifications));

  constructor() {
    effect(() => this.valid.emit(this.notificationForm().valid()));
  }

  protected onSettingsChange(notifications: NotificationSettings): void {
    this.dirty.emit(true);
    this.formData.set({ notifications });
  }
}
