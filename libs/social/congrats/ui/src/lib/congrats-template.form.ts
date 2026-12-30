import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonNote, IonRow } from '@ionic/angular';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, SHORT_NAME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { CONGRATS_DESIGNS, CONGRATS_SOUNDS, CONGRATS_VARIANTS, CongratsTemplateModel, CongratsVariant } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import {
  Checkbox, CheckboxI18n, ErrorNote, StringSelect, StringSelectI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n,
} from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';

import { CongratsI18n, congratsTemplateValidations } from '@okr/social-congrats-util';

type TemplateField = 'isActive' | 'senderName' | 'title' | 'text' | 'design' | 'sound' | 'linkUrl' | 'linkLabel';

/** The birthday card of an app: one text for everybody, a drawing for women, for men and for everybody else. */
@Component({
  selector: 'okr-congrats-template-form',
  standalone: true,
  imports: [
    SvgIconPipe, Checkbox, ErrorNote, StringSelect, TextInput, TextareaInput,
    IonButton, IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonNote, IonRow,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-item lines="none">
          <ion-label class="ion-text-wrap"><ion-note>{{ i18n().template_hint() }}</ion-note></ion-label>
          <ion-button slot="end" fill="clear" [attr.aria-label]="i18n().tips_title()" (click)="tips.emit()">
            <ion-icon slot="icon-only" src="{{ 'help-circle' | svgIcon }}" />
          </ion-button>
        </ion-item>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [i18n]="isActiveI18n()" [toggle]="true" [showHelper]="true" [checked]="formData().isActive"
                    (checkedChange)="onFieldChange('isActive', $event)" [readOnly]="false" />
                </ion-col>
                <ion-col size="12">
                  <okr-text-input [i18n]="senderNameI18n()" [value]="formData().senderName" (valueChange)="onFieldChange('senderName', $event)"
                    [maxLength]="shortNameLength" [readOnly]="false" />
                  <okr-error-note [errors]="senderNameErrors()" />
                </ion-col>
                <ion-col size="12">
                  <okr-text-input [i18n]="titleI18n()" [value]="formData().title" (valueChange)="onFieldChange('title', $event)"
                    [maxLength]="longNameLength" [readOnly]="false" />
                  <okr-error-note [errors]="titleErrors()" />
                </ion-col>
                <ion-col size="12">
                  <okr-textarea-input variant="card" [i18n]="textI18n()" [value]="formData().text" (valueChange)="onFieldChange('text', $event)"
                    [maxLength]="descriptionLength" [readOnly]="false" [errors]="textErrors()" />
                  <ion-item lines="none"><ion-label class="ion-text-wrap"><ion-note>{{ i18n().template_text_helper() }}</ion-note></ion-label></ion-item>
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
                @for (variant of variants; track variant) {
                  <ion-col size="12">
                    <ion-item lines="none">
                      <ion-label>
                        {{ fileLabels()[variant] }}
                        <p>{{ fileNames()[variant] || i18n().file_none() }}</p>
                      </ion-label>
                      <ion-button slot="end" fill="clear" [attr.aria-label]="i18n().file_select()" (click)="fileSelect.emit(variant)">
                        <ion-icon slot="icon-only" src="{{ 'upload' | svgIcon }}" />
                      </ion-button>
                      @if (fileNames()[variant]) {
                        <ion-button slot="end" fill="clear" [attr.aria-label]="i18n().file_remove()" (click)="fileRemove.emit(variant)">
                          <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
                        </ion-button>
                      }
                    </ion-item>
                  </ion-col>
                }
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
                @for (variant of previews; track variant) {
                  <ion-col size="12" size-md="6">
                    <ion-button expand="block" fill="outline" (click)="preview.emit(variant)">
                      <ion-icon slot="start" src="{{ 'eye-on' | svgIcon }}" />
                      {{ previewLabels()[variant] }}
                    </ion-button>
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
export class CongratsTemplateForm {
  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly longNameLength = LONG_NAME_LENGTH;
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  protected readonly urlLength = URL_LENGTH;
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly designs = [...CONGRATS_DESIGNS];
  protected readonly sounds = [...CONGRATS_SOUNDS];
  protected readonly variants = CONGRATS_VARIANTS;
  protected readonly previews = ['female', 'male'] as const;

  public readonly i18n = input.required<CongratsI18n>();
  public formData = model.required<CongratsTemplateModel>();
  /** the drawings as they will be saved: the stored ones or those just picked */
  public readonly fileNames = input<Partial<Record<CongratsVariant, string>>>({});
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();
  public readonly fileSelect = output<CongratsVariant>();
  public readonly fileRemove = output<CongratsVariant>();
  public readonly preview = output<CongratsVariant>();
  public readonly tips = output<void>();

  // The suite needs '', '', which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: CongratsTemplateModel) => congratsTemplateValidations(model, '', '');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly templateForm = form(this.formData, (path) => validateVestTree(path, this.suiteWithContext as any));

  private readonly validationResult = vestErrors(this.templateForm);
  protected readonly senderNameErrors = computed(() => this.validationResult().getErrors('senderName'));
  protected readonly titleErrors = computed(() => this.validationResult().getErrors('title'));
  protected readonly textErrors = computed(() => this.validationResult().getErrors('text'));
  protected readonly linkUrlErrors = computed(() => this.validationResult().getErrors('linkUrl'));
  protected readonly linkLabelErrors = computed(() => this.validationResult().getErrors('linkLabel'));

  constructor() {
    effect(() => this.valid.emit(this.templateForm().valid()));
  }

  protected readonly fileLabels = computed((): Record<CongratsVariant, string> => ({
    female: this.i18n().template_file_female(), male: this.i18n().template_file_male(), default: this.i18n().template_file_default(),
  }));
  protected readonly previewLabels = computed(() => ({ female: this.i18n().template_preview_female(), male: this.i18n().template_preview_male() }));
  protected readonly designLabels = computed(() => CONGRATS_DESIGNS.map(d => this.i18n()[`design_${d}`]()));
  protected readonly soundLabels = computed(() => CONGRATS_SOUNDS.map(s => this.i18n()[`sound_${s}`]()));

  protected readonly isActiveI18n = computed(() => ({
    name: 'isActive', label: this.i18n().template_isActive_label(), helper: this.i18n().template_isActive_helper(),
  } as CheckboxI18n));
  protected readonly senderNameI18n = computed(() => ({
    name: 'senderName', label: this.i18n().template_senderName_label(), placeholder: this.i18n().template_senderName_placeholder(),
  } as TextInputI18n));
  protected readonly titleI18n = computed(() => ({
    name: 'title', label: this.i18n().title_label(), placeholder: this.i18n().template_title_placeholder(),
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

  protected onFieldChange(field: TemplateField, value: string | boolean): void {
    if (this.formData()[field] === value) return;
    this.dirty.emit(true);
    this.formData.update(template => ({ ...template, [field]: value }));
  }
}
