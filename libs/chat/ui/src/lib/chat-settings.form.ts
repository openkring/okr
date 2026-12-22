import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { ErrorNote, StringSelect, StringSelectI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import {
  CHAT_SETTINGS_NOTIFY_TYPES, CHAT_SETTINGS_POST_POLICIES,
  ChatSettingsFormModel, MatrixChatI18n, chatSettingsValidations,
} from '@okr/chat-util';

/**
 * Formular «Chat-Einstellungen» einer versteckten Gruppe (Vereinschat, Support): wer schreiben darf und
 * wer benachrichtigt wird. Der Chat-Modus ist fest (Support immer mit eigenem Raum je Anfrage).
 */
@Component({
  selector: 'okr-chat-settings-form',
  standalone: true,
  imports: [StringSelect, ErrorNote, IonGrid, IonRow, IonCol, IonCard, IonCardContent],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-string-select [i18n]="postPolicyI18n()" [selectedString]="postPolicy()"
                    (selectedStringChange)="onFieldChange('postPolicy', $event)"
                    [stringList]="postPolicyOptions" [labels]="postPolicyLabels()" [readOnly]="false" />
                  <okr-error-note [errors]="postPolicyErrors()" />
                </ion-col>
                <ion-col size="12">
                  <okr-string-select [i18n]="notifyTypeI18n()" [selectedString]="notifyType()"
                    (selectedStringChange)="onFieldChange('notifyType', $event)"
                    [stringList]="notifyTypeOptions" [labels]="notifyTypeLabels()" [readOnly]="false" />
                  <okr-error-note [errors]="notifyTypeErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class ChatSettingsForm {
  // inputs
  public readonly i18n = input.required<MatrixChatI18n>();
  public formData = model.required<ChatSettingsFormModel>();
  public readonly showForm = input(true); // toggled by the parent to reset Vest state on cancel

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // signal form — wraps formData with Vest validation
  protected readonly settingsForm = form(this.formData, (path) => validateVestTree(path, chatSettingsValidations as any));
  private readonly validationResult = vestErrors(this.settingsForm);
  protected readonly postPolicyErrors = computed(() => this.validationResult().getErrors('postPolicy'));
  protected readonly notifyTypeErrors = computed(() => this.validationResult().getErrors('notifyType'));

  constructor() {
    effect(() => this.valid.emit(this.settingsForm().valid()));
  }

  // fields
  protected readonly postPolicy = computed(() => this.formData()?.postPolicy ?? 'all');
  protected readonly notifyType = computed(() => this.formData()?.notifyType ?? 'memberOnly');
  protected readonly postPolicyOptions: string[] = [...CHAT_SETTINGS_POST_POLICIES];
  protected readonly notifyTypeOptions: string[] = [...CHAT_SETTINGS_NOTIFY_TYPES];

  // i18n
  protected readonly postPolicyI18n = computed(() => ({ name: 'postPolicy', label: this.i18n().settings_postPolicy_label(), helper: this.i18n().settings_postPolicy_helper() } as StringSelectI18n));
  protected readonly notifyTypeI18n = computed(() => ({ name: 'notifyType', label: this.i18n().settings_notifyType_label(), helper: this.i18n().settings_notifyType_helper() } as StringSelectI18n));
  protected readonly postPolicyLabels = computed(() => [this.i18n().settings_postPolicy_all(), this.i18n().settings_postPolicy_privileged()]);
  protected readonly notifyTypeLabels = computed(() => [this.i18n().settings_notifyType_memberOnly(), this.i18n().settings_notifyType_membersAndMatchingVisibility()]);

  protected onFieldChange(fieldName: keyof ChatSettingsFormModel, fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
