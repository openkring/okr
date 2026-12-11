import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import {
  IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonIcon, IonRow, IonSelect, IonSelectOption
} from '@ionic/angular';

import { SectionFact, TILE_IMAGE_FITS, TILE_TONES, TileImageFit, TileItem, TileTone, TileVariant } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, ErrorNote, IconInput, ImageUrlInput, ImageUrlInputI18n, TextareaInput, TextInput, TextInputI18n } from '@okr/shared-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import {
  getFieldAndItemErrors, SectionI18n, TILE_COLOR_LENGTH, TILE_IMAGE_URL_LENGTH, TILE_KICKER_LENGTH, TILE_LINK_LABEL_LENGTH, TILE_SUBTITLE_LENGTH, TILE_TEXT_LENGTH,
  TILE_TITLE_LENGTH, TILE_URL_LENGTH, TILE_VALUE_LENGTH, tileValidations
} from '@okr/cms-section-util';

import { ChipsEditor } from './chips-editor';
import { FactsEditor } from './facts-editor';

/**
 * The fields of one tile, grouped the way the tile is drawn: the tile itself (title and text, or value
 * and caption for a stat), its icon (name and colour) and its link (text and target). A stat tile has
 * no icon and no link, only its colour. Dumb form: the parent modal owns saving through its
 * change-confirmation banner. Only the plain German fields are edited — translations stay untouched.
 */
@Component({
  selector: 'okr-tile-form',
  standalone: true,
  imports: [
    TextInput, TextareaInput, IconInput, ImageUrlInput, ErrorNote, Checkbox, SvgIconPipe, FactsEditor, ChipsEditor,
    IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonGrid, IonRow, IonCol, IonSelect, IonSelectOption, IonIcon,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    ion-card-title { display: flex; align-items: center; gap: 8px; font-size: 1.1rem; }
    ion-card-title ion-icon { width: 24px; height: 24px; }
    .tone-primary { color: var(--ion-color-primary); }
    .tone-secondary { color: var(--ion-color-secondary); }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-header>
            <ion-card-title>{{ i18n().tiles_group_tile() }}</ion-card-title>
          </ion-card-header>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                @if (variant() === 'stat') {
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="valueI18n()" [value]="value()" (valueChange)="onFieldChange('value', $event)"
                                    [autofocus]="true" [maxLength]="valueLength" [readOnly]="isReadOnly()" [showHelper]="true" />
                    <okr-error-note [errors]="valueErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="captionI18n()" [value]="title()" (valueChange)="onFieldChange('title', $event)"
                                    [maxLength]="titleLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="titleErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <ion-select [label]="i18n().tiles_tone_label()" labelPlacement="stacked" interface="popover"
                                [value]="tone()" [disabled]="isReadOnly()" (ionChange)="onFieldChange('tone', $event.detail.value)">
                      @for (t of tones; track t) {
                        <ion-select-option [value]="t">{{ toneLabels()[t] }}</ion-select-option>
                      }
                    </ion-select>
                    <okr-error-note [errors]="toneErrors()" />
                  </ion-col>
                } @else {
                  <ion-col size="12">
                    <okr-text-input [i18n]="kickerI18n()" [value]="kicker()" (valueChange)="onFieldChange('kicker', $event)"
                                    [maxLength]="kickerLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="kickerErrors()" />
                  </ion-col>
                  <ion-col size="12">
                    <okr-text-input [i18n]="itemTitleI18n()" [value]="title()" (valueChange)="onFieldChange('title', $event)"
                                    [autofocus]="true" [maxLength]="titleLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="titleErrors()" />
                  </ion-col>
                  <ion-col size="12">
                    <okr-text-input [i18n]="itemSubtitleI18n()" [value]="subtitle()" (valueChange)="onFieldChange('subtitle', $event)"
                                    [maxLength]="subtitleLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="subtitleErrors()" />
                  </ion-col>
                  <ion-col size="12">
                    <okr-textarea-input [i18n]="textI18n()" [value]="text()" (valueChange)="onFieldChange('text', $event)"
                                        [maxLength]="textLength" [showHelper]="true" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="textErrors()" />
                  </ion-col>
                  <ion-col size="12">
                    <okr-checkbox [i18n]="wideI18n()" [checked]="wide()" (checkedChange)="onWideChange($event)"
                                  [showHelper]="true" [readOnly]="isReadOnly()" />
                  </ion-col>
                }
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        @if (variant() === 'card') {
          <ion-card>
            <ion-card-header>
              <ion-card-title>
                {{ i18n().tiles_group_icon() }}
                @if (icon()) { <ion-icon [class]="'tone-' + tone()" src="{{ icon() | svgIcon }}" /> }
              </ion-card-title>
            </ion-card-header>
            <ion-card-content class="ion-no-padding">
              <ion-grid>
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-icon-input [i18n]="iconI18n()" [icon]="icon()" (iconChange)="onFieldChange('icon', $event)"
                                    (selectClicked)="iconSelectClicked.emit()" [readOnly]="isReadOnly()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <ion-select [label]="i18n().tiles_tone_label()" labelPlacement="stacked" interface="popover"
                                [value]="tone()" [disabled]="isReadOnly()" (ionChange)="onFieldChange('tone', $event.detail.value)">
                      @for (t of tones; track t) {
                        <ion-select-option [value]="t">{{ toneLabels()[t] }}</ion-select-option>
                      }
                    </ion-select>
                    <okr-error-note [errors]="toneErrors()" />
                  </ion-col>
                </ion-row>
              </ion-grid>
            </ion-card-content>
          </ion-card>
        }

        @if (variant() === 'image') {
          <ion-card>
            <ion-card-header>
              <ion-card-title>{{ i18n().tiles_group_image() }}</ion-card-title>
            </ion-card-header>
            <ion-card-content class="ion-no-padding">
              <ion-grid>
                <ion-row>
                  <ion-col size="12" size-md="8">
                    <okr-image-url-input [i18n]="imageUrlI18n()" [value]="imageUrl()" (valueChange)="onFieldChange('imageUrl', $event)"
                                         [maxLength]="imageUrlLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="imageUrlErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="8">
                    <okr-image-url-input [i18n]="imageUrlDarkI18n()" [value]="imageUrlDark()" (valueChange)="onFieldChange('imageUrlDark', $event)"
                                         [maxLength]="imageUrlLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="imageUrlDarkErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="4">
                    <ion-select [label]="i18n().tiles_imageFit_label()" labelPlacement="stacked" interface="popover"
                                [value]="imageFit()" [disabled]="isReadOnly()" (ionChange)="onFieldChange('imageFit', $event.detail.value)">
                      @for (f of imageFits; track f) {
                        <ion-select-option [value]="f">{{ imageFitLabels()[f] }}</ion-select-option>
                      }
                    </ion-select>
                  </ion-col>
                </ion-row>
              </ion-grid>
            </ion-card-content>
          </ion-card>
        }

        @if (variant() !== 'stat') {
          <ion-card>
            <ion-card-header>
              <ion-card-title>{{ i18n().tiles_group_link() }}</ion-card-title>
            </ion-card-header>
            <ion-card-content class="ion-no-padding">
              <ion-grid>
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="colorI18n()" [value]="color()" (valueChange)="onFieldChange('color', $event)"
                                    [maxLength]="colorLength" [readOnly]="isReadOnly()" [showHelper]="true" />
                    <okr-error-note [errors]="colorErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="linkLabelI18n()" [value]="linkLabel()" (valueChange)="onFieldChange('linkLabel', $event)"
                                    [maxLength]="linkLabelLength" [readOnly]="isReadOnly()" [showHelper]="true" />
                    <okr-error-note [errors]="linkLabelErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="urlI18n()" [value]="url()" (valueChange)="onFieldChange('url', $event)"
                                    [maxLength]="urlLength" [readOnly]="isReadOnly()" [showHelper]="true" inputMode="url" />
                    <okr-error-note [errors]="urlErrors()" />
                  </ion-col>
                </ion-row>
              </ion-grid>
            </ion-card-content>
          </ion-card>
        }

        @if (variant() !== 'stat') {
          <ion-card>
            <ion-card-header>
              <ion-card-title>{{ i18n().tiles_group_facts() }}</ion-card-title>
            </ion-card-header>
            <ion-card-content class="ion-no-padding">
              <okr-facts-editor [facts]="facts()" (factsChange)="onFactsChange($event)"
                                [readOnly]="isReadOnly()" [i18n]="i18n()" [errors]="allErrors()" />
            </ion-card-content>
          </ion-card>

          <!-- guarded, always last (building-forms rule 7) -->
          <okr-section-chips-editor [chips]="chips()" (chipsChange)="onChipsChange($event)"
                                    [readOnly]="isReadOnly()" [i18n]="i18n()" [errors]="chipsErrors()" />
        }
      </form>
    }
  `,
})
export class TileForm {
  // inputs
  public readonly i18n = input.required<SectionI18n>();
  public formData = model.required<TileItem>();
  public readonly variant = input.required<TileVariant>();
  public readonly readOnly = input(true);
  public readonly showForm = input(true);   // toggled by the parent to reset Vest state on cancel

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();
  public readonly iconSelectClicked = output<void>();

  // signal form — the suite needs the variant, which validateVestTree does not pass
  private readonly suiteWithContext = (model: TileItem) => tileValidations(model, this.variant());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly tileForm = form(this.formData, (path) => validateVestTree(path, this.suiteWithContext as any));
  // the error notes read the same run back off the form — the suite runs once per change
  private readonly validationResult = vestErrors(this.tileForm);

  constructor() {
    effect(() => this.valid.emit(this.tileForm().valid()));
  }

  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly valueLength = TILE_VALUE_LENGTH;
  protected readonly titleLength = TILE_TITLE_LENGTH;
  protected readonly kickerLength = TILE_KICKER_LENGTH;
  protected readonly subtitleLength = TILE_SUBTITLE_LENGTH;
  protected readonly textLength = TILE_TEXT_LENGTH;
  protected readonly linkLabelLength = TILE_LINK_LABEL_LENGTH;
  protected readonly colorLength = TILE_COLOR_LENGTH;
  protected readonly urlLength = TILE_URL_LENGTH;
  protected readonly imageUrlLength = TILE_IMAGE_URL_LENGTH;
  protected readonly tones = TILE_TONES;
  protected readonly imageFits = TILE_IMAGE_FITS;

  // fields
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly value = computed(() => this.formData()?.value ?? '');
  protected readonly title = computed(() => this.formData()?.title ?? '');
  protected readonly kicker = computed(() => this.formData()?.kicker ?? '');
  protected readonly subtitle = computed(() => this.formData()?.subtitle ?? '');
  protected readonly wide = computed(() => this.formData()?.wide === true);
  protected readonly imageUrlDark = computed(() => this.formData()?.imageUrlDark ?? '');
  protected readonly facts = computed(() => this.formData()?.facts ?? []);
  protected readonly chips = computed(() => this.formData()?.chips ?? []);
  protected readonly text = computed(() => this.formData()?.text ?? '');
  protected readonly icon = computed(() => this.formData()?.icon ?? '');
  protected readonly tone = computed<TileTone>(() => this.formData()?.tone ?? 'primary');
  protected readonly linkLabel = computed(() => this.formData()?.linkLabel ?? '');
  protected readonly color = computed(() => this.formData()?.color ?? '');
  protected readonly url = computed(() => this.formData()?.url ?? '');
  protected readonly imageUrl = computed(() => this.formData()?.imageUrl ?? '');
  protected readonly imageFit = computed<TileImageFit>(() => this.formData()?.imageFit ?? 'cover');

  // errors
  protected readonly valueErrors = computed(() => this.validationResult().getErrors('value'));
  protected readonly titleErrors = computed(() => this.validationResult().getErrors('title'));
  protected readonly textErrors = computed(() => this.validationResult().getErrors('text'));
  protected readonly toneErrors = computed(() => this.validationResult().getErrors('tone'));
  protected readonly linkLabelErrors = computed(() => this.validationResult().getErrors('linkLabel'));
  protected readonly colorErrors = computed(() => this.validationResult().getErrors('color'));
  protected readonly urlErrors = computed(() => this.validationResult().getErrors('url'));
  protected readonly imageUrlErrors = computed(() => this.validationResult().getErrors('imageUrl'));
  protected readonly imageUrlDarkErrors = computed(() => this.validationResult().getErrors('imageUrlDark'));
  protected readonly kickerErrors = computed(() => this.validationResult().getErrors('kicker'));
  protected readonly subtitleErrors = computed(() => this.validationResult().getErrors('subtitle'));
  /** all messages of the run, keyed by field: the facts editor reads `facts` and `facts[i].*` from it */
  protected readonly allErrors = computed(() => this.validationResult().getErrors());
  protected readonly chipsErrors = computed(() => getFieldAndItemErrors(this.allErrors(), 'chips'));

  // i18n
  protected readonly toneLabels = computed<Record<TileTone, string>>(() => ({
    primary: this.i18n().tiles_tone_primary(), secondary: this.i18n().tiles_tone_secondary(),
  }));
  protected readonly imageFitLabels = computed<Record<TileImageFit, string>>(() => ({
    cover: this.i18n().tiles_imageFit_cover(), contain: this.i18n().tiles_imageFit_contain(),
  }));
  protected readonly imageUrlI18n = computed(() => this.textI18nOf('imageUrl', 'tiles_image_label', 'tiles_image_placeholder', 'tiles_image_helper') as ImageUrlInputI18n);
  protected readonly valueI18n = computed(() => this.textI18nOf('value', 'tiles_value_label', 'tiles_value_placeholder', 'tiles_value_helper'));
  protected readonly captionI18n = computed(() => this.textI18nOf('title', 'tiles_caption_label', 'tiles_caption_placeholder'));
  protected readonly itemTitleI18n = computed(() => this.textI18nOf('title', 'tiles_itemTitle_label', 'tiles_itemTitle_placeholder'));
  protected readonly textI18n = computed(() => this.textI18nOf('text', 'tiles_text_label', 'tiles_text_placeholder', 'tiles_text_helper'));
  protected readonly kickerI18n = computed(() => this.textI18nOf('kicker', 'tiles_kicker_label', 'tiles_kicker_placeholder'));
  protected readonly itemSubtitleI18n = computed(() => this.textI18nOf('subtitle', 'tiles_itemSubtitle_label', 'tiles_itemSubtitle_placeholder'));
  protected readonly imageUrlDarkI18n = computed(() => this.textI18nOf('imageUrlDark', 'tiles_imageDark_label', 'tiles_imageDark_placeholder', 'tiles_imageDark_helper') as ImageUrlInputI18n);
  protected readonly wideI18n = computed((): CheckboxI18n => ({ name: 'wide', label: this.i18n().tiles_wide_label(), helper: this.i18n().tiles_wide_helper() }));
  protected readonly iconI18n = computed(() => this.textI18nOf('icon', 'tiles_icon_label', 'tiles_icon_placeholder', 'tiles_icon_helper'));
  protected readonly linkLabelI18n = computed(() => this.textI18nOf('linkLabel', 'tiles_linkLabel_label', 'tiles_linkLabel_placeholder', 'tiles_linkLabel_helper'));
  protected readonly colorI18n = computed(() => this.textI18nOf('color', 'tiles_tileColor_label', 'tiles_tileColor_label', 'tiles_tileColor_helper'));
  protected readonly urlI18n = computed(() => this.textI18nOf('url', 'tiles_url_label', 'tiles_url_placeholder', 'tiles_url_helper'));

  private textI18nOf(name: string, label: keyof SectionI18n, placeholder: keyof SectionI18n, helper?: keyof SectionI18n): TextInputI18n {
    const i = this.i18n();
    return { name, label: i[label](), placeholder: i[placeholder](), helper: helper ? i[helper]() : '' };
  }

  /** an emptied list is removed, so the stored tile holds no empty `facts` */
  protected onFactsChange(facts: SectionFact[]): void {
    this.dirty.emit(true);
    this.formData.update(({ facts: _removed, ...rest }) => (facts.length > 0 ? { ...rest, facts } : rest));   // eslint-disable-line @typescript-eslint/no-unused-vars
  }

  protected onChipsChange(chips: string[]): void {
    this.dirty.emit(true);
    this.formData.update(({ chips: _removed, ...rest }) => (chips.length > 0 ? { ...rest, chips } : rest));   // eslint-disable-line @typescript-eslint/no-unused-vars
  }

  /** off removes the key (absent = off), like the other switches of a section */
  protected onWideChange(wide: boolean): void {
    this.dirty.emit(true);
    this.formData.update(({ wide: _removed, ...rest }) => (wide ? { ...rest, wide: true } : rest));   // eslint-disable-line @typescript-eslint/no-unused-vars
  }

  protected onFieldChange(fieldName: keyof TileItem, fieldValue: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
