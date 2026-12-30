import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonChip, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonNote, IonRow } from '@ionic/angular';

import { AvatarSelect } from '@okr/avatar-ui';
import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, SHORT_NAME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { AvatarInfo, CONGRATS_DESIGNS, CONGRATS_SOUNDS, CongratsModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import {
  DateInput, DateInputI18n, ErrorNote, StringSelect, StringSelectI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n,
} from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';

import { CONGRATS_STARTERS, CongratsI18n, CongratsStarter, congratsValidations } from '@okr/social-congrats-util';

type CongratsField = 'date' | 'title' | 'text' | 'design' | 'sound' | 'linkUrl' | 'linkLabel';

/** A celebration card as its author prepares it: for whom, when, what it says and how it looks and sounds. */
@Component({
  selector: 'okr-congrats-form',
  standalone: true,
  imports: [
    SvgIconPipe, AvatarSelect, DateInput, ErrorNote, StringSelect, TextInput, TextareaInput,
    IonButton, IonCard, IonCardContent, IonChip, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonNote, IonRow,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-item lines="none">
          <ion-label class="ion-text-wrap"><ion-note>{{ i18n().hint() }}</ion-note></ion-label>
          <ion-button slot="end" fill="clear" [attr.aria-label]="i18n().tips_title()" (click)="tips.emit()">
            <ion-icon slot="icon-only" src="{{ 'help-circle' | svgIcon }}" />
          </ion-button>
        </ion-item>
        @if (!formData().okey) {
          <ion-item lines="none">
            <ion-label class="ion-text-wrap">
              {{ i18n().starter_label() }}
              <div>
                @for (starter of starters(); track starter.key) {
                  <ion-chip (click)="starterSelect.emit(starter.key)">{{ starter.label }}</ion-chip>
                }
              </div>
            </ion-label>
          </ion-item>
        }
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-avatar-select name="recipient" [avatar]="recipient()" [title]="i18n().recipient_label()" [selectLabel]="i18n().recipient_select()"
                    [note]="i18n().recipient_note()" [readOnly]="false" (selectClicked)="recipientSelect.emit()" />
                  <okr-error-note [errors]="recipientErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="dateI18n()" [storeDate]="formData().date" (storeDateChange)="onFieldChange('date', $event)"
                    [minDate]="today" [readOnly]="false" />
                  <okr-error-note [errors]="dateErrors()" />
                </ion-col>
                <ion-col size="12">
                  <okr-text-input [i18n]="titleI18n()" [value]="formData().title" (valueChange)="onFieldChange('title', $event)"
                    [maxLength]="longNameLength" [readOnly]="false" />
                  <okr-error-note [errors]="titleErrors()" />
                </ion-col>
                <ion-col size="12">
                  <okr-textarea-input variant="card" [i18n]="textI18n()" [value]="formData().text" (valueChange)="onFieldChange('text', $event)"
                    [maxLength]="descriptionLength" [readOnly]="false" [errors]="textErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="designI18n()" [stringList]="designs" [labels]="designLabels()"
                    [selectedString]="formData().design" (selectedStringChange)="onFieldChange('design', $event)" [readOnly]="false" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="soundI18n()" [stringList]="sounds" [labels]="soundLabels()"
                    [selectedString]="formData().sound" (selectedStringChange)="onFieldChange('sound', $event)" [readOnly]="false" />
                </ion-col>
                <ion-col size="12">
                  <ion-item lines="none">
                    <ion-label>
                      {{ i18n().file_label() }}
                      <p>{{ fileName() || i18n().file_none() }}</p>
                    </ion-label>
                    <ion-button slot="end" fill="clear" [attr.aria-label]="i18n().file_select()" (click)="fileSelect.emit()">
                      <ion-icon slot="icon-only" src="{{ 'upload' | svgIcon }}" />
                    </ion-button>
                    @if (fileName()) {
                      <ion-button slot="end" fill="clear" [attr.aria-label]="i18n().file_remove()" (click)="fileRemove.emit()">
                        <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
                      </ion-button>
                    }
                  </ion-item>
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="linkUrlI18n()" [value]="formData().linkUrl" (valueChange)="onFieldChange('linkUrl', $event)"
                    [maxLength]="urlLength" [readOnly]="false" />
                  <okr-error-note [errors]="linkUrlErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="linkLabelI18n()" [value]="formData().linkLabel" (valueChange)="onFieldChange('linkLabel', $event)"
                    [maxLength]="shortNameLength" [readOnly]="false" />
                  <okr-error-note [errors]="linkLabelErrors()" />
                </ion-col>
                <ion-col size="12">
                  <ion-button expand="block" fill="outline" (click)="preview.emit()">
                    <ion-icon slot="start" src="{{ 'eye-on' | svgIcon }}" />
                    {{ i18n().preview() }}
                  </ion-button>
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class CongratsForm {
  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly longNameLength = LONG_NAME_LENGTH;
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  protected readonly urlLength = URL_LENGTH;
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly designs = [...CONGRATS_DESIGNS];
  protected readonly sounds = [...CONGRATS_SOUNDS];
  protected readonly today = getTodayStr(DateFormat.StoreDate);

  public readonly i18n = input.required<CongratsI18n>();
  public formData = model.required<CongratsModel>();
  /** the file as it will be saved: the stored one or the one just picked */
  public readonly fileName = input('');
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();
  public readonly recipientSelect = output<void>();
  public readonly fileSelect = output<void>();
  public readonly fileRemove = output<void>();
  public readonly preview = output<void>();
  public readonly tips = output<void>();
  public readonly starterSelect = output<CongratsStarter>();

  // The suite needs '', '', which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: CongratsModel) => congratsValidations(model, '', '');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly congratsForm = form(this.formData, (path) => validateVestTree(path, this.suiteWithContext as any));

  private readonly validationResult = vestErrors(this.congratsForm);
  protected readonly recipientErrors = computed(() => this.validationResult().getErrors('recipientKey'));
  protected readonly dateErrors = computed(() => this.validationResult().getErrors('date'));
  protected readonly titleErrors = computed(() => this.validationResult().getErrors('title'));
  protected readonly textErrors = computed(() => this.validationResult().getErrors('text'));
  protected readonly linkUrlErrors = computed(() => this.validationResult().getErrors('linkUrl'));
  protected readonly linkLabelErrors = computed(() => this.validationResult().getErrors('linkLabel'));

  constructor() {
    effect(() => this.valid.emit(this.congratsForm().valid()));
  }

  protected readonly recipient = computed<AvatarInfo | undefined>(() => {
    const { recipientKey, recipientName } = this.formData();
    if (!recipientKey) return undefined;
    return { key: recipientKey, name1: '', name2: recipientName, label: recipientName, modelType: 'person', type: '', subType: '' };
  });

  protected readonly starters = computed(() => CONGRATS_STARTERS.map(key => ({ key, label: this.i18n()[`starter_${key}_label`]() })));
  protected readonly designLabels = computed(() => CONGRATS_DESIGNS.map(d => this.i18n()[`design_${d}`]()));
  protected readonly soundLabels = computed(() => CONGRATS_SOUNDS.map(s => this.i18n()[`sound_${s}`]()));

  protected readonly dateI18n = computed(() => ({
    name: 'date', label: this.i18n().date_label(), placeholder: this.i18n().date_placeholder(), helper: this.i18n().date_helper(),
  } as DateInputI18n));
  protected readonly titleI18n = computed(() => ({
    name: 'title', label: this.i18n().title_label(), placeholder: this.i18n().title_placeholder(),
  } as TextInputI18n));
  protected readonly textI18n = computed(() => ({
    name: 'text', label: this.i18n().text_label(), placeholder: this.i18n().text_placeholder(),
  } as TextareaInputI18n));
  protected readonly designI18n = computed(() => ({ name: 'design', label: this.i18n().design_label() } as StringSelectI18n));
  protected readonly soundI18n = computed(() => ({ name: 'sound', label: this.i18n().sound_label() } as StringSelectI18n));
  protected readonly linkUrlI18n = computed(() => ({
    name: 'linkUrl', label: this.i18n().linkUrl_label(), placeholder: this.i18n().linkUrl_placeholder(),
  } as TextInputI18n));
  protected readonly linkLabelI18n = computed(() => ({
    name: 'linkLabel', label: this.i18n().linkLabel_label(), placeholder: this.i18n().linkLabel_placeholder(),
  } as TextInputI18n));

  protected onFieldChange(field: CongratsField, value: string): void {
    if (this.formData()[field] === value) return;
    this.dirty.emit(true);
    this.formData.update(card => ({ ...card, [field]: value }));
  }
}
