import { Component, computed, input, linkedSignal, model } from '@angular/core';
import {
  IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonCol, IonGrid, IonItem, IonLabel, IonNote,
  IonRange, IonRow, IonSelect, IonSelectOption
} from '@ionic/angular';

import { BEFORE_AFTER_ORIENTATIONS, BeforeAfterConfig, BeforeAfterOrientation, ImageConfig, UserModel } from '@okr/shared-models';
import { ErrorNote, TextInput, TextInputI18n } from '@okr/shared-ui';
import { BEFORE_AFTER_LABEL_LENGTH, clampBeforeAfter, getFieldErrors, SectionErrors, SectionI18n } from '@okr/cms-section-util';
import type { ImageAudience } from '@okr/shared-util-core';

import { ImagesConfiguration } from './images-configuration';

/**
 * Configuration of a before/after section: the two pictures, the direction of the slider,
 * where it starts, and the optional captions on each picture.
 */
@Component({
  selector: 'okr-before-after-config',
  standalone: true,
  imports: [
    ErrorNote, TextInput, ImagesConfiguration,
    IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent, IonGrid, IonRow, IonCol,
    IonItem, IonLabel, IonNote, IonRange, IonSelect, IonSelectOption
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    ion-range { --knob-size: 20px; }
    .range-value { flex: none; min-width: 48px; text-align: end; font-size: 0.85rem; }
    .helper { display: block; padding: 0 16px 8px; font-size: 0.8rem; }
  `],
  template: `
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ i18n().beforeAfter_title() }}</ion-card-title>
        <ion-card-subtitle>{{ i18n().beforeAfter_subtitle() }}</ion-card-subtitle>
      </ion-card-header>
      <ion-card-content>
        <ion-grid>
          <ion-row>
            <ion-col size="12" size-md="6">
              <okr-images-config [images]="imagesOf(before())" (imagesChange)="onImageChange('before', $event)"
                [multiple]="false" [embedded]="true" [title]="i18n().beforeAfter_before_title()"
                [audience]="audience()" [storagePath]="storagePath()" [currentUser]="currentUser()" [readOnly]="readOnly()" [i18n]="i18n()" />
              <okr-error-note [errors]="errorsFor('beforeAfter.before')" />
            </ion-col>
            <ion-col size="12" size-md="6">
              <okr-images-config [images]="imagesOf(after())" (imagesChange)="onImageChange('after', $event)"
                [multiple]="false" [embedded]="true" [title]="i18n().beforeAfter_after_title()"
                [audience]="audience()" [storagePath]="storagePath()" [currentUser]="currentUser()" [readOnly]="readOnly()" [i18n]="i18n()" />
              <okr-error-note [errors]="errorsFor('beforeAfter.after')" />
            </ion-col>
          </ion-row>
          <ion-row>
            <ion-col size="12" size-md="6">
              <okr-text-input [i18n]="beforeLabelI18n()" [value]="beforeLabel()" (valueChange)="onFieldChange('beforeLabel', $event)"
                              [maxLength]="labelLength" [readOnly]="readOnly()" [showHelper]="true" />
              <okr-error-note [errors]="errorsFor('beforeAfter.beforeLabel')" />
            </ion-col>
            <ion-col size="12" size-md="6">
              <okr-text-input [i18n]="afterLabelI18n()" [value]="afterLabel()" (valueChange)="onFieldChange('afterLabel', $event)"
                              [maxLength]="labelLength" [readOnly]="readOnly()" [showHelper]="true" />
              <okr-error-note [errors]="errorsFor('beforeAfter.afterLabel')" />
            </ion-col>
          </ion-row>
          <ion-row>
            <ion-col size="12" size-md="6">
              <ion-select [label]="i18n().beforeAfter_orientation_label()" labelPlacement="stacked"
                          [value]="orientation()" [disabled]="readOnly()"
                          (ionChange)="onFieldChange('orientation', $event.detail.value)">
                @for (o of orientations; track o) {
                  <ion-select-option [value]="o">{{ orientationLabels()[o] }}</ion-select-option>
                }
              </ion-select>
              <okr-error-note [errors]="errorsFor('beforeAfter.orientation')" />
            </ion-col>
            <ion-col size="12" size-md="6">
              <ion-item lines="none">
                <ion-label position="stacked">{{ i18n().beforeAfter_start_label() }}</ion-label>
                <ion-range [min]="0" [max]="100" [step]="1" [value]="start()" [disabled]="readOnly()"
                           [attr.aria-label]="i18n().beforeAfter_start_label()"
                           (ionChange)="onFieldChange('start', clamp($event.detail.value))" />
                <span slot="end" class="range-value">{{ start() }} %</span>
              </ion-item>
              <ion-note class="helper">{{ i18n().beforeAfter_start_helper() }}</ion-note>
              <okr-error-note [errors]="errorsFor('beforeAfter.start')" />
            </ion-col>
          </ion-row>
        </ion-grid>
      </ion-card-content>
    </ion-card>
  `
})
export class BeforeAfterConfiguration {
  public formData = model.required<BeforeAfterConfig>();
  public readonly readOnly = input(true);
  public readonly i18n = input.required<SectionI18n>();
  public readonly storagePath = input.required<string>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly audience = input<ImageAudience>('public');
  /** vest field name -> messages of the running section suite (see section.form.ts) */
  public readonly errors = input<SectionErrors>({});

  protected readonly orientations = BEFORE_AFTER_ORIENTATIONS;
  protected readonly labelLength = BEFORE_AFTER_LABEL_LENGTH;

  protected before = computed(() => this.formData().before);
  protected after = computed(() => this.formData().after);
  protected orientation = linkedSignal<BeforeAfterOrientation>(() => this.formData().orientation ?? 'horizontal');
  protected start = linkedSignal(() => clampBeforeAfter(this.formData().start));
  protected beforeLabel = linkedSignal(() => this.formData().beforeLabel ?? '');
  protected afterLabel = linkedSignal(() => this.formData().afterLabel ?? '');

  protected orientationLabels = computed<Record<BeforeAfterOrientation, string>>(() => ({
    horizontal: this.i18n().beforeAfter_orientation_horizontal(),
    vertical: this.i18n().beforeAfter_orientation_vertical(),
  }));

  protected beforeLabelI18n = computed(() => ({
    name: 'beforeLabel',
    label: this.i18n().beforeAfter_beforeLabel_label(),
    placeholder: this.i18n().beforeAfter_beforeLabel_placeholder(),
    helper: this.i18n().beforeAfter_beforeLabel_helper(),
  } as TextInputI18n));

  protected afterLabelI18n = computed(() => ({
    name: 'afterLabel',
    label: this.i18n().beforeAfter_afterLabel_label(),
    placeholder: this.i18n().beforeAfter_afterLabel_placeholder(),
    helper: this.i18n().beforeAfter_afterLabel_helper(),
  } as TextInputI18n));

  protected imagesOf(image: ImageConfig | undefined): ImageConfig[] {
    return image?.url ? [image] : [];
  }

  protected clamp(value: unknown): number {
    return Math.round(clampBeforeAfter(typeof value === 'number' ? value : Number(value)));
  }

  protected onImageChange(field: 'before' | 'after', images: ImageConfig[]): void {
    const current = this.formData()[field];
    this.formData.update((vm) => ({ ...vm, [field]: images[0] ?? { ...current, url: '' } }));
  }

  protected onFieldChange(field: keyof BeforeAfterConfig, value: unknown): void {
    this.formData.update((vm) => ({ ...vm, [field]: value }));
  }

  /** messages of a single field, for the inline <okr-error-note> */
  protected errorsFor(field: string): string[] {
    return getFieldErrors(this.errors(), field);
  }
}
