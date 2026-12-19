import { Component, computed, input, output } from '@angular/core';
import { IonCol, IonRow, IonSelect, IonSelectOption } from '@ionic/angular';

import { HERO_OVERLAY_DEFAULT, HeroConfig, HeroOverlay } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, Color, ErrorNote, NumberInput, NumberInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import {
  getFieldErrors, HERO_OVERLAY_DARKENING_MAX, HERO_OVERLAY_FONT_SIZES, HERO_OVERLAY_LABEL_LENGTH, HERO_OVERLAY_POSITIONS, SectionErrors, SectionI18n,
} from '@okr/cms-section-util';

/**
 * The text laid over the cover of a travel journal hero: which lines show, an own label, position, size, colour and darkening.
 * Used by the form (`okr-hero-config`) and the panel of the hero editor (`okr-hero-panel`). An absent overlay shows its defaults;
 * nothing is stored until a field changes.
 */
@Component({
  selector: 'okr-hero-overlay-config',
  standalone: true,
  imports: [Checkbox, Color, ErrorNote, NumberInput, TextInput, IonRow, IonCol, IonSelect, IonSelectOption],
  styles: [`:host { display: block; }`],
  template: `
    <ion-row>
      <ion-col size="12" [sizeMd]="columnSize()">
        <okr-checkbox [i18n]="showI18n().title" [checked]="overlay().title" (checkedChange)="onChange('title', $event)" [readOnly]="readOnly()" />
      </ion-col>
      <ion-col size="12" [sizeMd]="columnSize()">
        <okr-checkbox [i18n]="showI18n().subtitle" [checked]="overlay().subtitle" (checkedChange)="onChange('subtitle', $event)" [readOnly]="readOnly()" />
      </ion-col>
      <ion-col size="12" [sizeMd]="columnSize()">
        <okr-checkbox [i18n]="showI18n().coords" [checked]="overlay().coords" (checkedChange)="onChange('coords', $event)" [readOnly]="readOnly()" />
      </ion-col>
      <ion-col size="12" [sizeMd]="columnSize()">
        <okr-checkbox [i18n]="showI18n().weather" [checked]="overlay().weather" (checkedChange)="onChange('weather', $event)" [readOnly]="readOnly()" />
      </ion-col>
      <ion-col size="12">
        <okr-text-input [i18n]="textI18n()" [value]="overlay().label" (valueChange)="onChange('label', $event)"
                        [maxLength]="labelLength" [readOnly]="readOnly()" [showHelper]="true" />
        <okr-error-note [errors]="errorsFor('overlay.label')" />
      </ion-col>
      <ion-col size="12" [sizeMd]="columnSize()">
        <ion-select [label]="i18n().hero_position_label()" labelPlacement="stacked" [value]="overlay().position"
                    [disabled]="readOnly()" (ionChange)="onChange('position', $event.detail.value)">
          @for (p of positions; track p) {
            <ion-select-option [value]="p">{{ positionLabels()[p] }}</ion-select-option>
          }
        </ion-select>
        <okr-error-note [errors]="errorsFor('overlay.position')" />
      </ion-col>
      <ion-col size="12" [sizeMd]="columnSize()">
        <ion-select [label]="i18n().hero_fontSize_label()" labelPlacement="stacked" [value]="overlay().fontSize"
                    [disabled]="readOnly()" (ionChange)="onChange('fontSize', $event.detail.value)">
          @for (s of fontSizes; track s) {
            <ion-select-option [value]="s">{{ fontSizeLabels()[s] }}</ion-select-option>
          }
        </ion-select>
        <okr-error-note [errors]="errorsFor('overlay.fontSize')" />
      </ion-col>
      <ion-col size="12" [sizeMd]="columnSize()">
        <okr-color [hexColor]="overlay().color" (hexColorChange)="onChange('color', $event)"
                   [label]="i18n().hero_color()" [readOnly]="readOnly()" />
        <okr-error-note [errors]="errorsFor('overlay.color')" />
      </ion-col>
      <ion-col size="12" [sizeMd]="columnSize()">
        <okr-number-input [i18n]="darkeningI18n()" [value]="overlay().darkening" (valueChange)="onChange('darkening', $event)"
                          [maxLength]="2" [integer]="true" [min]="0" [max]="darkeningMax" [showHelper]="true" [readOnly]="readOnly()" />
        <okr-error-note [errors]="errorsFor('overlay.darkening')" />
      </ion-col>
    </ion-row>
  `,
})
export class HeroOverlayConfiguration {
  // inputs
  public readonly config = input.required<HeroConfig>();
  /** vest field name -> messages of the running section suite */
  public readonly errors = input<SectionErrors>({});
  public readonly readOnly = input(true);
  /** one field per row, for a narrow side panel; else two from the md breakpoint up */
  public readonly stacked = input(false);
  public readonly i18n = input.required<SectionI18n>();

  // outputs
  public readonly configChange = output<HeroConfig>();

  protected readonly positions = HERO_OVERLAY_POSITIONS;
  protected readonly fontSizes = HERO_OVERLAY_FONT_SIZES;
  protected readonly labelLength = HERO_OVERLAY_LABEL_LENGTH;
  protected readonly darkeningMax = HERO_OVERLAY_DARKENING_MAX;

  protected readonly overlay = computed<HeroOverlay>(() => this.config().overlay ?? HERO_OVERLAY_DEFAULT);
  protected readonly columnSize = computed(() => (this.stacked() ? '12' : '6'));

  // labels
  protected readonly textI18n = computed(() => ({
    name: 'overlayLabel', label: this.i18n().hero_text_label(), placeholder: this.i18n().hero_text_placeholder(), helper: this.i18n().hero_text_helper(),
  } as TextInputI18n));
  protected readonly darkeningI18n = computed(() => ({
    name: 'darkening', label: this.i18n().hero_darkening_label(), placeholder: this.i18n().hero_darkening_placeholder(), helper: this.i18n().hero_darkening_helper(),
  } as NumberInputI18n));
  protected readonly showI18n = computed(() => ({
    title: { name: 'showTitle', label: this.i18n().hero_show_title(), helper: '' } as CheckboxI18n,
    subtitle: { name: 'showSubtitle', label: this.i18n().hero_show_subtitle(), helper: '' } as CheckboxI18n,
    coords: { name: 'showCoords', label: this.i18n().hero_show_coords(), helper: '' } as CheckboxI18n,
    weather: { name: 'showWeather', label: this.i18n().hero_show_weather(), helper: '' } as CheckboxI18n,
  }));
  protected readonly positionLabels = computed<Record<HeroOverlay['position'], string>>(() => ({
    'bottom-left': this.i18n().hero_position_bottomLeft(),
    'bottom-center': this.i18n().hero_position_bottomCenter(),
    'center': this.i18n().hero_position_center(),
    'top-left': this.i18n().hero_position_topLeft(),
  }));
  protected readonly fontSizeLabels = computed<Record<HeroOverlay['fontSize'], string>>(() => ({
    S: this.i18n().hero_fontSize_s(), M: this.i18n().hero_fontSize_m(), L: this.i18n().hero_fontSize_l(),
  }));

  protected onChange<K extends keyof HeroOverlay>(field: K, value: HeroOverlay[K]): void {
    this.configChange.emit({ ...this.config(), overlay: { ...this.overlay(), [field]: value } });
  }

  /** messages of a single field, for the inline <okr-error-note> */
  protected errorsFor(field: string): string[] {
    return getFieldErrors(this.errors(), field);
  }
}
