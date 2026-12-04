import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonNote, IonRow } from '@ionic/angular';

import { UhuChannel, UhuRequestModel } from '@okr/shared-models';
import { Checkbox, CheckboxGroup, ErrorNote, StringSelect, TextareaInput, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import { UHU_DESCRIPTION_MAX, UHU_TITLE_MAX, UhuI18n, uhuRequestValidations } from '@okr/social-uhu-util';

/**
 * A request for help (spec 1.188 §14.3): topic (preset from the search), title, description, the channels
 * the helper offers, and the two consents. The names notice (O11) sits above the fields.
 * «Meinen Verein anzeigen» stores the requester's club tenant in `requesterTenant`, or '' when unticked.
 */
@Component({
  selector: 'okr-uhu-request-form',
  standalone: true,
  imports: [TextInput, TextareaInput, Checkbox, CheckboxGroup, StringSelect, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonNote],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} } .notice { display: block; padding: 8px 16px; }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-note class="notice">{{ i18n().names_notice() }}</ion-note>
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="{ name: 'topicKey', label: i18n().request_topic() }" [stringList]="topics()"
                    [labels]="topicLabels()" [selectedString]="topicKey()" (selectedStringChange)="onFieldChange('topicKey', $event)"
                    [readOnly]="isReadOnly()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="titleI18n()" [value]="title()" (valueChange)="onFieldChange('title', $event)"
                    [autofocus]="true" [maxLength]="titleLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="titleErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-textarea-input [i18n]="descriptionI18n()" [value]="description()" (valueChange)="onFieldChange('description', $event)"
                    [errors]="descriptionErrors()" [maxLength]="descriptionLength" [rows]="5" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox-group [i18n]="{ name: 'preferredChannels', label: i18n().request_channels() }" [stringList]="offeredChannels()"
                    [labels]="channelLabels()" [selectedStrings]="preferredChannels()"
                    (selectedStringsChange)="onFieldChange('preferredChannels', $event)" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="{ name: 'allowsScreenSharing', label: i18n().allow_screen_sharing(), helper: '' }"
                    [checked]="allowsScreenSharing()" (checkedChange)="onFieldChange('allowsScreenSharing', $event)" [readOnly]="isReadOnly()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="{ name: 'showClub', label: i18n().show_club(), helper: '' }"
                    [checked]="showClub()" (checkedChange)="onShowClubChange($event)" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class UhuRequestForm {
  // inputs
  public readonly i18n = input.required<UhuI18n>();
  public formData = model.required<UhuRequestModel>();
  /** topic keys and their labels (parallel arrays) */
  public readonly topics = input<string[]>([]);
  public readonly topicLabels = input<string[]>([]);
  /** the channels the helper offers; only these can be preferred */
  public readonly helperChannels = input<UhuChannel[]>(['chat']);
  /** the requester's club tenant id, stored in `requesterTenant` when «Meinen Verein anzeigen» is ticked */
  public readonly requesterTenantId = input('');
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly requestForm = form(this.formData, (path) => validateVestTree(path, uhuRequestValidations as any));
  private readonly validationResult = vestErrors(this.requestForm);

  constructor() {
    effect(() => this.valid.emit(this.requestForm().valid()));
  }

  /** kept in step with the caps the Vest suite enforces */
  protected readonly titleLength = UHU_TITLE_MAX;
  protected readonly descriptionLength = UHU_DESCRIPTION_MAX;

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly topicKey = computed(() => this.formData()?.topicKey ?? '');
  protected readonly title = computed(() => this.formData()?.title ?? '');
  protected readonly description = computed(() => this.formData()?.description ?? '');
  protected readonly preferredChannels = computed<string[]>(() => this.formData()?.preferredChannels ?? []);
  protected readonly allowsScreenSharing = computed(() => this.formData()?.allowsScreenSharing ?? false);
  protected readonly showClub = computed(() => (this.formData()?.requesterTenant ?? '') !== '');
  protected readonly offeredChannels = computed<string[]>(() => this.helperChannels());
  protected readonly channelLabels = computed(() => this.helperChannels().map((c) => this.channelLabel(c)));

  protected readonly titleErrors = computed(() => this.validationResult().getErrors('title'));
  protected readonly descriptionErrors = computed(() => this.validationResult().getErrors('description'));

  protected readonly titleI18n = computed(() => ({
    name: 'title', label: this.i18n().request_summary(), placeholder: '', helper: '',
  } as TextInputI18n));
  protected readonly descriptionI18n = computed(() => ({ name: 'description', label: this.i18n().request_description(), placeholder: '' }));

  protected onFieldChange(fieldName: keyof UhuRequestModel, fieldValue: string | string[] | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected onShowClubChange(show: boolean): void {
    this.onFieldChange('requesterTenant', show ? this.requesterTenantId() : '');
  }

  private channelLabel(channel: UhuChannel): string {
    const i18n = this.i18n();
    switch (channel) {
      case 'chat': return i18n.channel_chat();
      case 'call': return i18n.channel_call();
      case 'email': return i18n.channel_email();
      default: return i18n.channel_external();
    }
  }
}
