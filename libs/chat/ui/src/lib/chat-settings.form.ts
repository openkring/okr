import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonNote, IonRow } from '@ionic/angular';

import { ErrorNote, StringSelect, StringSelectI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import {
  CHAT_SETTINGS_CHAT_MODES, CHAT_SETTINGS_NOTIFY_TYPES, CHAT_SETTINGS_POST_POLICIES,
  ChatSettingsFormModel, MatrixChatI18n, chatSettingsValidations,
} from '@okr/chat-util';

/**
 * Formular «Chat-Einstellungen» einer versteckten Gruppe (Vereinschat, Support): wer schreiben darf,
 * wer benachrichtigt wird und, nur beim Support, ob jede Anfrage einen eigenen Raum bekommt.
 */
@Component({
  selector: 'okr-chat-settings-form',
  standalone: true,
  imports: [StringSelect, ErrorNote, IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonNote],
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
                @if (showChatMode()) {
                  <ion-col size="12">
                    <okr-string-select [i18n]="chatModeI18n()" [selectedString]="chatMode()"
                      (selectedStringChange)="onFieldChange('chatMode', $event)"
                      [stringList]="chatModeOptions" [labels]="chatModeLabels()" [readOnly]="false" />
                    <okr-error-note [errors]="chatModeErrors()" />
                    <ion-note class="ion-padding-horizontal" style="display:block">{{ i18n().settings_chatMode_stays() }}</ion-note>
                  </ion-col>
                }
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
  /** the support group only: the club chat has no per-request rooms */
  public readonly showChatMode = input(false);
  public readonly showForm = input(true); // toggled by the parent to reset Vest state on cancel

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // signal form — wraps formData with Vest validation
  protected readonly settingsForm = form(this.formData, (path) => validateVestTree(path, chatSettingsValidations as any));
  private readonly validationResult = vestErrors(this.settingsForm);
  protected readonly postPolicyErrors = computed(() => this.validationResult().getErrors('postPolicy'));
  protected readonly notifyTypeErrors = computed(() => this.validationResult().getErrors('notifyType'));
  protected readonly chatModeErrors = computed(() => this.validationResult().getErrors('chatMode'));

  constructor() {
    effect(() => this.valid.emit(this.settingsForm().valid()));
  }

  // fields
  protected readonly postPolicy = computed(() => this.formData()?.postPolicy ?? 'all');
  protected readonly notifyType = computed(() => this.formData()?.notifyType ?? 'memberOnly');
  protected readonly chatMode = computed(() => this.formData()?.chatMode ?? 'shared');
  protected readonly postPolicyOptions: string[] = [...CHAT_SETTINGS_POST_POLICIES];
  protected readonly notifyTypeOptions: string[] = [...CHAT_SETTINGS_NOTIFY_TYPES];
  protected readonly chatModeOptions: string[] = [...CHAT_SETTINGS_CHAT_MODES];

  // i18n
  protected readonly postPolicyI18n = computed(() => ({ name: 'postPolicy', label: this.i18n().settings_postPolicy_label(), helper: this.i18n().settings_postPolicy_helper() } as StringSelectI18n));
  protected readonly notifyTypeI18n = computed(() => ({ name: 'notifyType', label: this.i18n().settings_notifyType_label(), helper: this.i18n().settings_notifyType_helper() } as StringSelectI18n));
  protected readonly chatModeI18n = computed(() => ({ name: 'chatMode', label: this.i18n().settings_chatMode_label(), helper: this.i18n().settings_chatMode_helper() } as StringSelectI18n));
  protected readonly postPolicyLabels = computed(() => [this.i18n().settings_postPolicy_all(), this.i18n().settings_postPolicy_privileged()]);
  protected readonly notifyTypeLabels = computed(() => [this.i18n().settings_notifyType_memberOnly(), this.i18n().settings_notifyType_membersAndMatchingVisibility()]);
  protected readonly chatModeLabels = computed(() => [this.i18n().settings_chatMode_shared(), this.i18n().settings_chatMode_ask()]);

  protected onFieldChange(fieldName: keyof ChatSettingsFormModel, fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
