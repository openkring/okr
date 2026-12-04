import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonNote, IonRow } from '@ionic/angular';

import { COMMENT_LENGTH, NAME_LENGTH } from '@okr/shared-constants';
import { UhuChannel, UhuHelperModel } from '@okr/shared-models';
import { Checkbox, CheckboxGroup, ErrorNote, TextareaInput, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, DateFormat, getTodayStr } from '@okr/shared-util-core';
import { UHU_INTRO_MAX, UhuI18n, uhuHelperValidations } from '@okr/social-uhu-util';

const LANGUAGES = ['de', 'fr', 'it', 'en', 'es'];
const CHANNELS: UhuChannel[] = ['chat', 'call', 'email', 'external'];

/**
 * The helper profile (spec 1.188 §6.1, §14.6) without counters and without compensation (phase C).
 * A 1LS profile shows the UHU rules; accepting them sets `conductAcceptedAt`. The admin's default 2LS
 * profile shows the opt-out, which sets `isPaused`.
 */
@Component({
  selector: 'okr-uhu-helper-form',
  standalone: true,
  imports: [TextInput, TextareaInput, Checkbox, CheckboxGroup, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonNote],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} } .rules p { margin: 4px 0; }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="displayNameI18n()" [value]="displayName()" (valueChange)="onFieldChange('displayName', $event)"
                    [autofocus]="true" [maxLength]="nameLength" [readOnly]="isReadOnly()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="availabilityI18n()" [value]="availability()" (valueChange)="onFieldChange('availability', $event)"
                    [maxLength]="commentLength" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-textarea-input [i18n]="introI18n()" [value]="intro()" (valueChange)="onFieldChange('intro', $event)"
                    [errors]="introErrors()" [maxLength]="introLength" [rows]="4" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-checkbox-group [i18n]="{ name: 'topicKeys', label: i18n().profile_topics() }" [stringList]="topics()"
                    [labels]="topicLabels()" [selectedStrings]="topicKeys()" (selectedStringsChange)="onFieldChange('topicKeys', $event)"
                    [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="topicKeysErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox-group [i18n]="{ name: 'languages', label: i18n().profile_languages() }" [stringList]="languageList"
                    [labels]="languageLabels()" [selectedStrings]="languages()" (selectedStringsChange)="onFieldChange('languages', $event)"
                    [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-checkbox-group [i18n]="{ name: 'channels', label: i18n().profile_channels() }" [stringList]="channelList"
                    [labels]="channelLabels()" [selectedStrings]="channels()" (selectedStringsChange)="onFieldChange('channels', $event)"
                    [readOnly]="isReadOnly()" />
                </ion-col>
                @if (offersExternal()) {
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="externalLabelI18n()" [value]="externalChannelLabel()"
                      (valueChange)="onFieldChange('externalChannelLabel', $event)" [maxLength]="nameLength" [readOnly]="isReadOnly()" />
                  </ion-col>
                }
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="{ name: 'showClub', label: i18n().profile_show_club(), helper: '' }" [checked]="showClub()"
                    (checkedChange)="onFieldChange('showClub', $event)" [readOnly]="isReadOnly()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="{ name: 'isPaused', label: pauseLabel(), helper: '' }" [checked]="isPaused()"
                    (checkedChange)="onFieldChange('isPaused', $event)" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              @if (needsConduct()) {
                <ion-row>
                  <ion-col size="12" class="rules">
                    <ion-note>
                      <strong>{{ i18n().rules_title() }}</strong>
                      <p>{{ i18n().rules_confidential() }}</p>
                      <p>{{ i18n().rules_no_recording() }}</p>
                      <p>{{ i18n().rules_no_passwords() }}</p>
                      <p>{{ i18n().rules_no_guarantee() }}</p>
                      <p>{{ i18n().conduct_no_ads() }}</p>
                    </ion-note>
                    <okr-checkbox [i18n]="{ name: 'conductAcceptedAt', label: i18n().rules_accept(), helper: '' }" [checked]="conductAccepted()"
                      (checkedChange)="onConductChange($event)" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="conductErrors()" />
                  </ion-col>
                </ion-row>
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class UhuHelperForm {
  // inputs
  public readonly i18n = input.required<UhuI18n>();
  public formData = model.required<UhuHelperModel>();
  /** topic keys and their labels (parallel arrays) the helper can choose from */
  public readonly topics = input<string[]>([]);
  public readonly topicLabels = input<string[]>([]);
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly helperForm = form(this.formData, (path) => validateVestTree(path, uhuHelperValidations as any));
  private readonly validationResult = vestErrors(this.helperForm);

  constructor() {
    effect(() => this.valid.emit(this.helperForm().valid()));
  }

  /** kept in step with the caps the Vest suite and the model enforce */
  protected readonly introLength = UHU_INTRO_MAX;
  protected readonly nameLength = NAME_LENGTH;
  protected readonly commentLength = COMMENT_LENGTH;
  protected readonly languageList = LANGUAGES;
  protected readonly channelList: string[] = CHANNELS;

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly displayName = computed(() => this.formData()?.displayName ?? '');
  protected readonly availability = computed(() => this.formData()?.availability ?? '');
  protected readonly intro = computed(() => this.formData()?.intro ?? '');
  protected readonly topicKeys = computed(() => this.formData()?.topicKeys ?? []);
  protected readonly languages = computed(() => this.formData()?.languages ?? []);
  protected readonly channels = computed<string[]>(() => this.formData()?.channels ?? []);
  protected readonly externalChannelLabel = computed(() => this.formData()?.externalChannelLabel ?? '');
  protected readonly showClub = computed(() => this.formData()?.showClub ?? false);
  protected readonly isPaused = computed(() => this.formData()?.isPaused ?? false);
  protected readonly conductAccepted = computed(() => (this.formData()?.conductAcceptedAt ?? '') !== '');
  protected readonly offersExternal = computed(() => this.channels().includes('external'));
  protected readonly needsConduct = computed(() => this.formData()?.level === '1ls');
  /** the admin's default 2LS profile shows the opt-out instead of the holiday pause */
  protected readonly pauseLabel = computed(() => (this.formData()?.isDefault2ls ? this.i18n().profile_opt_out() : this.i18n().profile_pause()));

  protected readonly languageLabels = computed(() => [
    this.i18n().language_de(), this.i18n().language_fr(), this.i18n().language_it(), this.i18n().language_en(), this.i18n().language_es(),
  ]);
  protected readonly channelLabels = computed(() => [
    this.i18n().channel_chat(), this.i18n().channel_call(), this.i18n().channel_email(), this.i18n().channel_external(),
  ]);

  protected readonly introErrors = computed(() => this.validationResult().getErrors('intro'));
  protected readonly topicKeysErrors = computed(() => this.validationResult().getErrors('topicKeys'));
  protected readonly conductErrors = computed(() => this.validationResult().getErrors('conductAcceptedAt'));

  protected readonly displayNameI18n = computed(() => ({
    name: 'displayName', label: this.i18n().profile_display_name(), placeholder: '', helper: '',
  } as TextInputI18n));
  protected readonly availabilityI18n = computed(() => ({
    name: 'availability', label: this.i18n().profile_availability(), placeholder: '', helper: '',
  } as TextInputI18n));
  protected readonly externalLabelI18n = computed(() => ({
    name: 'externalChannelLabel', label: this.i18n().profile_external_label(), placeholder: '', helper: '',
  } as TextInputI18n));
  protected readonly introI18n = computed(() => ({ name: 'intro', label: this.i18n().profile_intro(), placeholder: '' }));

  protected onFieldChange(fieldName: keyof UhuHelperModel, fieldValue: string | string[] | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected onConductChange(accepted: boolean): void {
    this.onFieldChange('conductAcceptedAt', accepted ? getTodayStr(DateFormat.StoreDateTime) : '');
  }
}
