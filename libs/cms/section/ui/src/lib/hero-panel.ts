import { Component, computed, input, output, signal } from '@angular/core';
import { ImageAudience } from '@okr/shared-util-core';
import { IonButton, IonCard, IonCardContent, IonIcon, IonLabel, IonNote, IonSegment, IonSegmentButton } from '@ionic/angular';

import { IMAGE_MIMETYPES, NAME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { HERO_OVERLAY_DEFAULT, HERO_SCENE_LAYERS_MAX, HERO_VARIANTS, HeroConfig, HeroGradient, HeroSceneColors, HeroVariant, IMAGE_STYLE_SHAPE, ImageConfig, ImageStyle, isSameValue, LocationModel, SECTION_CTA_STYLES, SectionCta, SectionCtaStyle, SectionFact, UserModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Color, ErrorNote, NumberInput, NumberInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import {
  applyHeroCover, applyHeroHeight, applyHeroVariant, heroVariantOf, applyHeroLogo, applyHeroLogoShape, applyHeroLogoSize, getFieldErrors, HERO_DEFAULT_HEIGHT_PX, HERO_FOCUSES,
  HERO_FACTS_LABEL_LENGTH, HERO_HEIGHT_CHOICES, HERO_LOGO_SHAPES, HERO_SCENE_DEFAULT_COLORS, HERO_LOGO_SIZES, heroCtasOf, HeroEditorI18n, heroHasCover, heroHasLogo, HeroHeightChoice, heroHeightChoiceOf,
  HeroLogoShape, heroLogoShapeOf, HeroLogoSize, heroLogoSizeOf, removeHeroCta, SectionErrors, updateHeroCta, withHeroFacts, withHeroFocus, withHeroScene, withHeroSceneColor, withHeroSceneLayers,
} from '@okr/cms-section-util';

import { FactsEditor } from './facts-editor';
import { ImagesConfiguration } from './images-configuration';
import { heroSlotImages, slotErrors } from './hero-image-slot';
import { HeroOverlayConfiguration } from './hero-overlay-configuration';
import { HeroZoomPanel } from './hero-zoom-panel';

/** what of the hero the panel shows: the cover image, the text over it (travel journal only), the logo, the scene, the side panel or one of the buttons */
export type HeroPanelPart = 'cover' | 'overlay' | 'logo' | 'scene' | 'side' | 'button';
/** what the side panel beside the text shows: derived from the stored fields, never stored itself (spec 1.214 §5.3) */
type SideMode = 'none' | 'facts' | 'image';
const SIDE_MODES: readonly SideMode[] = ['none', 'facts', 'image'];
type Focus = NonNullable<HeroConfig['focus']>;

/** the band colours shown while a hero stores none: the app's primary and secondary colour */
function themeColor(name: 'primary' | 'secondary', fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--ion-color-${name}`).trim();
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? value : fallback;
}

/**
 * The settings of one part of a hero in the hero editor, shown while it is selected on the canvas:
 * - **cover**: the image, its height (S/M/L/whole screen) and focus; the gradient colours only while there is no image (only then the
 *   website draws them). Pixel height and extra imgix parameters behind «Für Fortgeschrittene».
 * - **logo**: the image, its size and shape; width, border and corner radius field by field behind «Anpassen».
 * - **side**: what stands beside the text (website): nothing, a facts list with its heading («Kurzprofil»), or a picture.
 * - **button** (`buttonIndex`): label, link and look; remove.
 * - **overlay** (travel journal only): the settings of the text over the cover (`okr-hero-overlay-config`).
 * With `journalMode` the cover shows only what the journal stores (`journalHeroFieldsOf`): the photo (from the journal's picker), height and focus.
 * Every choice writes the stored `HeroConfig` fields (`hero-presets.util.ts`), so readers draw as before. Every change sets `config` once.
 */
@Component({
  selector: 'okr-hero-panel',
  standalone: true,
  imports: [
    SvgIconPipe, Color, ErrorNote, FactsEditor, HeroOverlayConfiguration, HeroZoomPanel, ImagesConfiguration, NumberInput, TextInput,
    IonButton, IonCard, IonCardContent, IonIcon, IonLabel, IonNote, IonSegment, IonSegmentButton,
  ],
  styles: [`
    .field-label { display: block; margin: 14px 0 6px; font-size: 0.85rem; color: var(--ion-color-medium); }
    .field-label.first { margin-top: 0; }
    .note { display: block; margin-top: 6px; font-size: 0.85rem; }
    .choices { display: flex; flex-wrap: wrap; gap: 6px; }
    .choice { min-height: 32px; padding: 4px 12px; font: inherit; font-size: 0.85rem; color: var(--ion-text-color); background: transparent;
      border: 1px solid var(--ion-color-light-shade); border-radius: 16px; cursor: pointer; }
    .choice.current { border: 2px solid var(--ion-color-primary); padding: 3px 11px; color: var(--ion-color-primary); }
    .looks { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
    .look { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 8px 4px; font: inherit; font-size: 0.75rem;
      color: var(--ion-text-color); background: transparent; border: 1px solid var(--ion-color-light-shade); border-radius: 8px; cursor: pointer; }
    .look.current { border: 2px solid var(--ion-color-primary); padding: 7px 3px; }
    .sample { display: flex; align-items: center; justify-content: center; height: 28px; padding: 0 12px; border-radius: 4px; font-weight: 600; font-size: 0.8rem; }
    .sample.primary { background: var(--ion-color-primary); color: var(--ion-color-primary-contrast); }
    .sample.secondary { border: 1.5px solid var(--ion-color-secondary); color: var(--ion-color-secondary); }
    .colors { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    ion-segment-button { min-width: 0; --padding-start: 2px; --padding-end: 2px; text-transform: none; letter-spacing: 0; font-size: 0.85rem; }
    .custom { display: flex; align-items: center; justify-content: space-between; }
  `],
  template: `
    @let t = i18n();
    @switch (part()) {
      @case ('cover') {
        @if (!journalMode()) {
          <!-- the variants of the background: built from HERO_VARIANTS, so a new one appears here without an edit (an unknown one shows its name) -->
          <ion-card>
            <ion-card-content>
              <span class="field-label first">{{ t.hero_editor_variant_title() }}</span>
              <div class="choices" role="radiogroup" [attr.aria-label]="t.hero_editor_variant_title()">
                @for (v of variants; track v) {
                  <button type="button" class="choice" role="radio" [class.current]="v === variant()" [attr.aria-checked]="v === variant()" [disabled]="readOnly()" (click)="setVariant(v)">{{ variantLabels()[v] ?? v }}</button>
                }
              </div>
              <okr-error-note [errors]="errorsFor('variant')" />
            </ion-card-content>
          </ion-card>
          @if (variant() === 'zoom') {
            <okr-hero-zoom-panel [config]="config()" (configChange)="emit($event)" [locations]="locations()" [errors]="errors()" [readOnly]="readOnly()" [i18n]="t" />
          }
        }

        <ion-card>
          <ion-card-content>
            <okr-images-config [audience]="audience()" [images]="coverImages()" (imagesChange)="setCover($event)" [multiple]="false" [embedded]="true"
              [requirePicker]="journalMode()" [emptyText]="journalMode() ? t.journal_empty() : t.hero_empty()" [storagePath]="storagePath()" [currentUser]="currentUser()" [readOnly]="readOnly()" [i18n]="t" />
            <okr-error-note [errors]="coverErrors()" />

            <span class="field-label">{{ t.hero_height_label() }}</span>
            <div class="choices" role="radiogroup" [attr.aria-label]="t.hero_height_label()">
              @for (h of heightChoices; track h) {
                <button type="button" class="choice" role="radio" [class.current]="h === height()" [attr.aria-checked]="h === height()" [disabled]="readOnly()" (click)="setHeight(h)">{{ heightLabels()[h] }}</button>
              }
            </div>
            @if (height() === 'px') { <ion-note class="note">{{ t.hero_editor_height_own() }}</ion-note> }
            <okr-error-note [errors]="errorsFor('height')" />

            @if (hasCover() || journalMode()) {
              <span class="field-label">{{ t.hero_focus_label() }}</span>
              <ion-segment [value]="focus()" [disabled]="readOnly()" [attr.aria-label]="t.hero_focus_label()" (ionChange)="setFocus($event.detail.value)">
                @for (f of focuses; track f) { <ion-segment-button [value]="f"><ion-label>{{ focusLabels()[f] }}</ion-label></ion-segment-button> }
              </ion-segment>
              <ion-note class="note">{{ t.hero_focus_helper() }}</ion-note>
              <okr-error-note [errors]="errorsFor('focus')" />
            }
            <!-- the band of a hero without image: only then the website draws it, so only then it is offered (an invalid stored value always shows) -->
            @if (!journalMode() && (!hasCover() || gradientErrors().length > 0)) {
              <span class="field-label">{{ t.hero_editor_gradient_title() }}</span>
              <div class="colors">
                <okr-color [hexColor]="gradient().from" (hexColorChange)="setGradient('from', $event)" [label]="t.hero_gradient_from()" [readOnly]="readOnly()" />
                <okr-color [hexColor]="gradient().to" (hexColorChange)="setGradient('to', $event)" [label]="t.hero_gradient_to()" [readOnly]="readOnly()" />
              </div>
              <ion-note class="note">{{ t.hero_gradient_helper() }}</ion-note>
              <okr-error-note [errors]="gradientErrors()" />
            }
          </ion-card-content>
        </ion-card>

        @if (!journalMode()) {
          <ion-card>
            <ion-card-content class="custom">
              <ion-label>
                <strong>{{ t.hero_editor_advanced_title() }}</strong>
                <ion-note class="note">{{ t.hero_editor_advanced_helper() }}</ion-note>
              </ion-label>
              <ion-button fill="clear" size="small" [attr.aria-expanded]="advancedShown()" [attr.aria-label]="t.hero_editor_advanced_title()" (click)="advancedOpen.set(!advancedShown())">
                <ion-icon slot="icon-only" src="{{ (advancedShown() ? 'chevron-up' : 'chevron-down') | svgIcon }}" aria-hidden="true" />
              </ion-button>
            </ion-card-content>
            @if (advancedShown()) {
              <ion-card-content>
                <okr-number-input [i18n]="heightPxI18n()" [value]="heightPx()" (valueChange)="setHeightPx($event)"
                  [maxLength]="4" [integer]="true" [min]="1" [showHelper]="true" [readOnly]="readOnly()" />
                <okr-text-input [i18n]="imgixI18n()" [value]="style().imgIxParams" (valueChange)="setStyle('imgIxParams', $event)"
                  [maxLength]="200" [readOnly]="readOnly()" [showHelper]="true" />
                <okr-error-note [errors]="errorsFor('imgIxParams')" />
              </ion-card-content>
            }
          </ion-card>
        }
      }

      @case ('overlay') {
        <ion-card>
          <ion-card-content>
            <ion-note class="note">{{ t.hero_editor_journal_overlayNote() }}</ion-note>
            <okr-hero-overlay-config [config]="config()" (configChange)="setOverlay($event)" [stacked]="true"
              [readOnly]="readOnly()" [i18n]="t" [errors]="errors()" />
          </ion-card-content>
        </ion-card>
      }

      @case ('logo') {
        <ion-card>
          <ion-card-content>
            <okr-images-config [audience]="audience()" [images]="logoImages()" (imagesChange)="setLogo($event)" [multiple]="false" [embedded]="true"
              [emptyText]="t.hero_logo_empty()" [storagePath]="storagePath()" [currentUser]="currentUser()" [readOnly]="readOnly()" [i18n]="t" />
            <okr-error-note [errors]="logoErrors()" />

            @if (hasLogo()) {
              <span class="field-label">{{ t.hero_editor_logo_size_title() }}</span>
              <ion-segment [value]="logoSize() ?? ''" [disabled]="readOnly()" [attr.aria-label]="t.hero_editor_logo_size_title()" (ionChange)="setLogoSize($event.detail.value)">
                @for (s of logoSizes; track s) { <ion-segment-button [value]="s"><ion-label>{{ logoSizeLabels()[s] }}</ion-label></ion-segment-button> }
              </ion-segment>
              <span class="field-label">{{ t.hero_editor_logo_shape_title() }}</span>
              <ion-segment [value]="logoShape() ?? ''" [disabled]="readOnly()" [attr.aria-label]="t.hero_editor_logo_shape_title()" (ionChange)="setLogoShape($event.detail.value)">
                @for (s of logoShapes; track s) { <ion-segment-button [value]="s"><ion-label>{{ logoShapeLabels()[s] }}</ion-label></ion-segment-button> }
              </ion-segment>
              @if (!logoSize() || !logoShape()) { <ion-note class="note">{{ t.hero_editor_logo_own() }}</ion-note> }
            }
          </ion-card-content>
        </ion-card>

        @if (hasLogo() || logoStyleErrors().length > 0) {
          <ion-card>
            <ion-card-content class="custom">
              <ion-label>
                <strong>{{ t.hero_editor_logo_custom_title() }}</strong>
                <ion-note class="note">{{ t.hero_editor_logo_custom_helper() }}</ion-note>
              </ion-label>
              <ion-button fill="clear" size="small" [attr.aria-expanded]="logoCustomShown()" [attr.aria-label]="t.hero_editor_logo_custom_title()" (click)="logoCustomOpen.set(!logoCustomShown())">
                <ion-icon slot="icon-only" src="{{ (logoCustomShown() ? 'chevron-up' : 'chevron-down') | svgIcon }}" aria-hidden="true" />
              </ion-button>
            </ion-card-content>
            @if (logoCustomShown()) {
              <ion-card-content>
                <okr-text-input [i18n]="widthI18n()" [value]="style().width" (valueChange)="setStyle('width', $event)" [readOnly]="readOnly()" [showHelper]="true" />
                <okr-error-note [errors]="errorsFor('width')" />
                <okr-text-input [i18n]="borderI18n()" [value]="style().border" (valueChange)="setStyle('border', $event)" [readOnly]="readOnly()" [showHelper]="true" />
                <okr-error-note [errors]="errorsFor('border')" />
                <okr-text-input [i18n]="borderRadiusI18n()" [value]="style().borderRadius" (valueChange)="setStyle('borderRadius', $event)" [readOnly]="readOnly()" [showHelper]="true" />
                <okr-error-note [errors]="errorsFor('borderRadius')" />
              </ion-card-content>
            }
          </ion-card>
        }
      }

      @case ('scene') {
        <ion-card>
          <ion-card-content>
            <okr-images-config [audience]="audience()" [images]="sceneLayers()" (imagesChange)="setSceneLayers($event)" [multiple]="true" [embedded]="true"
              [max]="sceneMax" [mimeTypes]="sceneMimeTypes" [emptyText]="t.hero_scene_empty()" [storagePath]="storagePath()" [currentUser]="currentUser()"
              [readOnly]="readOnly()" [i18n]="t" />
            <okr-error-note [errors]="sceneLayerErrors()" />
            <ion-note class="note">{{ t.hero_scene_layersHint() }}</ion-note>

            @if (sceneLayers().length > 0) {
              <span class="field-label">{{ t.hero_scene_colorsTitle() }}</span>
              <div class="colors">
                @for (c of sceneColorKeys; track c) {
                  <div>
                    <okr-color [hexColor]="sceneColors()[c]" (hexColorChange)="setSceneColor(c, $event)" [label]="sceneColorLabels()[c]" [readOnly]="readOnly()" />
                    <okr-error-note [errors]="errorsFor('scene.colors.' + c)" />
                  </div>
                }
              </div>
              @if (!sceneColorsSet()) { <ion-note class="note">{{ t.hero_scene_colorsUnset() }}</ion-note> }
            }
          </ion-card-content>
        </ion-card>
        @if (!readOnly() && hasSceneKey()) {
          <ion-button expand="block" fill="clear" color="danger" (click)="removeScene()">
            <ion-icon slot="start" src="{{ 'trash' | svgIcon }}" aria-hidden="true" />{{ t.hero_scene_remove() }}
          </ion-button>
        }
      }

      @case ('side') {
        <ion-card>
          <ion-card-content>
            <span class="field-label first">{{ t.hero_side_label() }}</span>
            <div class="choices" role="radiogroup" [attr.aria-label]="t.hero_side_label()">
              @for (m of sideModes; track m) {
                <button type="button" class="choice" role="radio" [class.current]="m === sideMode()" [attr.aria-checked]="m === sideMode()" [disabled]="readOnly()" (click)="setSideMode(m)">{{ sideLabels()[m] }}</button>
              }
            </div>
            <ion-note class="note">{{ t.hero_side_helper() }}</ion-note>
          </ion-card-content>
        </ion-card>
        @if (sideMode() === 'facts') {
          <ion-card>
            <ion-card-content>
              <okr-text-input [i18n]="factsLabelI18n()" [value]="factsLabel()" (valueChange)="setFactsLabel($event)"
                [maxLength]="factsLabelLength" [readOnly]="readOnly()" [showHelper]="true" />
              <okr-error-note [errors]="errorsFor('factsLabel')" />
              <okr-facts-editor [facts]="facts()" (factsChange)="setFacts($event)" [readOnly]="readOnly()" [i18n]="t" [errors]="errors()" />
            </ion-card-content>
          </ion-card>
        }
        @if (sideMode() === 'image') {
          <ion-card>
            <ion-card-content>
              <okr-images-config [audience]="audience()" [images]="sideImages()" (imagesChange)="setSideImage($event)" [multiple]="false" [embedded]="true"
                [emptyText]="t.hero_sideImage_empty()" [storagePath]="storagePath()" [currentUser]="currentUser()" [readOnly]="readOnly()" [i18n]="t" />
              <okr-error-note [errors]="sideImageErrors()" />
            </ion-card-content>
          </ion-card>
        }
      }

      @case ('button') {
        @if (cta(); as cta) {
          <ion-card>
            <ion-card-content>
              <okr-text-input [i18n]="labelI18n()" [value]="cta.label ?? ''" (valueChange)="setCta({ label: $event })"
                [maxLength]="labelLength" [readOnly]="readOnly()" [showHelper]="true" />
              <okr-error-note [errors]="errorsFor('ctas[' + buttonIndex() + '].label')" />
              <okr-text-input [i18n]="urlI18n()" [value]="cta.url ?? ''" (valueChange)="setCta({ url: $event })"
                [maxLength]="urlLength" [readOnly]="readOnly()" [showHelper]="true" inputMode="url" />
              <okr-error-note [errors]="errorsFor('ctas[' + buttonIndex() + '].url')" />

              <span class="field-label">{{ t.cta_style_label() }}</span>
              <div class="looks" role="radiogroup" [attr.aria-label]="t.cta_style_label()">
                @for (s of ctaStyles; track s) {
                  <button type="button" class="look" role="radio" [class.current]="s === (cta.style ?? 'primary')" [attr.aria-checked]="s === (cta.style ?? 'primary')"
                    [disabled]="readOnly()" (click)="setCta({ style: s })">
                    <span [class]="'sample ' + s">Aa</span>{{ styleLabels()[s] }}
                  </button>
                }
              </div>
            </ion-card-content>
          </ion-card>
          @if (!readOnly()) {
            <ion-button expand="block" fill="clear" color="danger" (click)="removeCta()">
              <ion-icon slot="start" src="{{ 'trash' | svgIcon }}" aria-hidden="true" />{{ t.cta_remove() }}
            </ion-button>
          }
        }
      }
    }
  `,
})
export class HeroPanel {
  // inputs
  public readonly part = input.required<HeroPanelPart>();
  public readonly config = input.required<HeroConfig>();
  /** the button shown while `part` is 'button' */
  public readonly buttonIndex = input(0);
  public readonly storagePath = input.required<string>();
  public readonly currentUser = input<UserModel | undefined>();
  /** who sees the hero; passed to the image source picker (spec 1.200) */
  public readonly audience = input<ImageAudience>('public');
  /** the tenant's locations the zoom variant can fly to */
  public readonly locations = input<LocationModel[]>([]);
  public readonly errors = input<SectionErrors>({});
  public readonly readOnly = input(false);
  public readonly i18n = input.required<HeroEditorI18n>();
  /** travel journal (spec 1.233 §9.1): only the fields its change record carries, photos only from the journal's picker */
  public readonly journalMode = input(false);

  // outputs
  public readonly configChange = output<HeroConfig>();

  // constants for the template
  protected readonly heightChoices = HERO_HEIGHT_CHOICES.filter((choice) => choice !== 'px');
  protected readonly variants = HERO_VARIANTS;
  protected readonly focuses = HERO_FOCUSES;
  protected readonly logoSizes = HERO_LOGO_SIZES;
  protected readonly logoShapes = HERO_LOGO_SHAPES;
  protected readonly ctaStyles = SECTION_CTA_STYLES;
  /** kept in step with the caps the Vest suite and the former form use */
  protected readonly labelLength = NAME_LENGTH;
  protected readonly urlLength = URL_LENGTH;

  // variant
  protected readonly variant = computed(() => heroVariantOf(this.config()));
  /** a variant without a label here (added elsewhere) shows its own name */
  protected readonly variantLabels = computed<Partial<Record<HeroVariant, string>>>(() => ({
    image: this.i18n().hero_editor_variant_image(), zoom: this.i18n().hero_editor_variant_zoom(),
  }));

  // cover
  protected readonly coverImages = computed(() => heroSlotImages(this.config().hero));
  protected readonly coverErrors = computed(() => slotErrors(this.errors(), 'hero'));
  protected readonly hasCover = computed(() => heroHasCover(this.config()));
  protected readonly height = computed(() => heroHeightChoiceOf(this.config().height));
  protected readonly heightPx = computed(() => {
    const height = this.config().height;
    return typeof height === 'number' ? height : HERO_DEFAULT_HEIGHT_PX;
  });
  protected readonly focus = computed<Focus>(() => this.config().focus ?? 'center');
  private readonly defaultGradient: HeroGradient = { from: themeColor('primary', '#009d53'), to: themeColor('secondary', '#014da2') };
  protected readonly gradient = computed<HeroGradient>(() => this.config().gradient ?? this.defaultGradient);
  protected readonly gradientErrors = computed(() => ['gradient.from', 'gradient.to'].flatMap((field) => this.errorsFor(field)));
  protected readonly style = computed<ImageStyle>(() => ({ ...IMAGE_STYLE_SHAPE, ...(this.config().imageStyle ?? {}) }));
  protected readonly advancedOpen = signal(false);
  /** open by itself while a pixel height is stored or its fields hold an error: what is set or wrong is never hidden */
  protected readonly advancedShown = computed(() => this.advancedOpen() || this.height() === 'px' || this.errorsFor('imgIxParams').length > 0);

  // logo
  protected readonly logoImages = computed(() => heroSlotImages(this.config().logo));
  protected readonly logoErrors = computed(() => slotErrors(this.errors(), 'logo'));
  protected readonly hasLogo = computed(() => heroHasLogo(this.config()));
  protected readonly logoSize = computed(() => heroLogoSizeOf(this.config()));
  protected readonly logoShape = computed(() => heroLogoShapeOf(this.config()));
  protected readonly logoStyleErrors = computed(() => ['width', 'border', 'borderRadius'].flatMap((field) => this.errorsFor(field)));
  protected readonly logoCustomOpen = signal(false);
  protected readonly logoCustomShown = computed(() => this.logoCustomOpen() || this.logoStyleErrors().length > 0);

  // scene
  protected readonly sceneMax = HERO_SCENE_LAYERS_MAX;
  /** svg is for the layers of a scene only; every other image list keeps the usual types (heic included: a phone photo) */
  protected readonly sceneMimeTypes: readonly string[] = [...IMAGE_MIMETYPES, 'image/heic', 'image/heif', 'image/svg+xml'];
  protected readonly sceneColorKeys: readonly (keyof HeroSceneColors)[] = ['background', 'text', 'accent', 'accentText'];
  protected readonly sceneLayers = computed(() => this.config().scene?.layers ?? []);
  protected readonly hasSceneKey = computed(() => !!this.config().scene);
  protected readonly sceneColorsSet = computed(() => !!this.config().scene?.colors);
  /** the stored colours, else the ones a first change writes (all four at once) */
  protected readonly sceneColors = computed<HeroSceneColors>(() => this.config().scene?.colors ?? HERO_SCENE_DEFAULT_COLORS);
  protected readonly sceneLayerErrors = computed(() => Object.entries(this.errors()).filter(([key]) => key.startsWith('scene.layers')).flatMap(([, messages]) => messages));
  protected readonly sceneColorLabels = computed<Record<keyof HeroSceneColors, string>>(() => {
    const t = this.i18n();
    return { background: t.hero_scene_color_background(), text: t.hero_scene_color_text(), accent: t.hero_scene_color_accent(), accentText: t.hero_scene_color_accentText() };
  });

  // side panel: facts win when both are stored; with neither, the choice made stays shown
  protected readonly sideModes = SIDE_MODES;
  /** kept in step with the cap the Vest suite enforces on the facts heading */
  protected readonly factsLabelLength = HERO_FACTS_LABEL_LENGTH;
  protected readonly facts = computed<SectionFact[]>(() => this.config().facts ?? []);
  protected readonly factsLabel = computed(() => this.config().factsLabel ?? '');
  protected readonly sideImages = computed(() => heroSlotImages(this.config().sideImage));
  protected readonly sideImageErrors = computed(() => slotErrors(this.errors(), 'sideImage'));
  private readonly chosenSide = signal<SideMode>('none');
  protected readonly sideMode = computed<SideMode>(() => {
    if (this.facts().length > 0) return 'facts';
    if (this.sideImages().length > 0) return 'image';
    return this.chosenSide();
  });
  protected readonly sideLabels = computed<Record<SideMode, string>>(() => {
    const t = this.i18n();
    return { none: t.hero_side_none(), facts: t.hero_side_facts(), image: t.hero_side_image() };
  });
  protected readonly factsLabelI18n = computed<TextInputI18n>(() => ({
    name: 'factsLabel', label: this.i18n().hero_factsLabel_label(), placeholder: this.i18n().hero_factsLabel_placeholder(), helper: this.i18n().hero_factsLabel_helper(),
  }));

  // button
  protected readonly cta = computed<SectionCta | undefined>(() => heroCtasOf(this.config())[this.buttonIndex()]);

  // texts
  protected readonly heightLabels = computed<Record<HeroHeightChoice, string>>(() => {
    const t = this.i18n();
    return { default: t.hero_height_default(), S: t.hero_height_s(), M: t.hero_height_m(), L: t.hero_height_l(), full: t.hero_height_full(), px: t.hero_height_px() };
  });
  protected readonly focusLabels = computed<Record<Focus, string>>(() => {
    const t = this.i18n();
    return { center: t.hero_focus_center(), top: t.hero_focus_top(), bottom: t.hero_focus_bottom() };
  });
  protected readonly logoSizeLabels = computed<Record<HeroLogoSize, string>>(() => {
    const t = this.i18n();
    return { s: t.hero_editor_logo_size_s(), m: t.hero_editor_logo_size_m(), l: t.hero_editor_logo_size_l() };
  });
  protected readonly logoShapeLabels = computed<Record<HeroLogoShape, string>>(() => {
    const t = this.i18n();
    return { square: t.hero_editor_logo_shape_square(), rounded: t.hero_editor_logo_shape_rounded(), round: t.hero_editor_logo_shape_round() };
  });
  protected readonly styleLabels = computed<Record<SectionCtaStyle, string>>(() => ({
    primary: this.i18n().cta_style_primary(), secondary: this.i18n().cta_style_secondary(),
  }));
  protected readonly heightPxI18n = computed<NumberInputI18n>(() => ({
    name: 'heightPx', label: this.i18n().hero_heightPx_label(), placeholder: this.i18n().hero_heightPx_placeholder(), helper: this.i18n().hero_heightPx_helper(),
  }));
  protected readonly imgixI18n = computed<TextInputI18n>(() => ({
    name: 'imgIxParams', label: this.i18n().hero_imgix_label(), placeholder: this.i18n().hero_imgix_placeholder(), helper: this.i18n().hero_imgix_helper(),
  }));
  protected readonly widthI18n = computed<TextInputI18n>(() => ({
    name: 'width', label: this.i18n().width_label(), placeholder: this.i18n().width_placeholder(), helper: this.i18n().width_helper(),
  }));
  protected readonly borderI18n = computed<TextInputI18n>(() => ({
    name: 'border', label: this.i18n().border_label(), placeholder: this.i18n().border_placeholder(), helper: this.i18n().border_helper(),
  }));
  protected readonly borderRadiusI18n = computed<TextInputI18n>(() => ({
    name: 'borderRadius', label: this.i18n().borderRadius_label(), placeholder: this.i18n().borderRadius_placeholder(), helper: this.i18n().borderRadius_helper(),
  }));
  protected readonly labelI18n = computed<TextInputI18n>(() => ({
    name: 'ctaLabel', label: this.i18n().cta_label_label(), placeholder: this.i18n().cta_label_placeholder(), helper: this.i18n().cta_label_helper(),
  }));
  protected readonly urlI18n = computed<TextInputI18n>(() => ({
    name: 'ctaUrl', label: this.i18n().cta_url_label(), placeholder: this.i18n().cta_url_placeholder(), helper: this.i18n().cta_url_helper(),
  }));

  /************************************** changes *********************************************** */
  protected emit(next: HeroConfig): void {
    if (next !== this.config()) this.configChange.emit(next);
  }

  protected setVariant(variant: HeroVariant): void {
    if (variant !== this.variant()) this.emit(applyHeroVariant(this.config(), variant));
  }

  /** one image at most: a new upload replaces it, removing it leaves an empty image */
  protected setCover(images: ImageConfig[]): void {
    this.emit(applyHeroCover(this.config(), images[images.length - 1]));
  }

  protected setLogo(images: ImageConfig[]): void {
    this.emit(applyHeroLogo(this.config(), images[images.length - 1]));
  }

  protected setHeight(choice: HeroHeightChoice): void {
    if (choice !== this.height()) this.emit(applyHeroHeight(this.config(), choice));
  }

  protected setHeightPx(value: number): void {
    if (value !== this.config().height) this.emit({ ...this.config(), height: value });
  }

  protected setFocus(value: unknown): void {
    const focus = HERO_FOCUSES.find((f) => f === value);
    if (this.journalMode()) {
      if (focus && focus !== this.focus()) this.emit(withHeroFocus(this.config(), focus));
      return;
    }
    if (focus && focus !== this.config().focus) this.emit({ ...this.config(), focus });
  }

  /** a field that reports the value it already shows is no change: no undo step, no default stored */
  protected setOverlay(next: HeroConfig): void {
    if (!isSameValue(next.overlay, this.config().overlay ?? HERO_OVERLAY_DEFAULT)) this.emit(next);
  }

  protected setGradient(field: keyof HeroGradient, value: string): void {
    this.emit({ ...this.config(), gradient: { ...this.gradient(), [field]: value } });
  }

  protected setStyle(field: 'imgIxParams' | 'width' | 'border' | 'borderRadius', value: string): void {
    if (value !== this.style()[field]) this.emit({ ...this.config(), imageStyle: { ...this.style(), [field]: value } });
  }

  protected setLogoSize(value: unknown): void {
    const size = HERO_LOGO_SIZES.find((s) => s === value);
    if (size && size !== this.logoSize()) this.emit(applyHeroLogoSize(this.config(), size));
  }

  protected setLogoShape(value: unknown): void {
    const shape = HERO_LOGO_SHAPES.find((s) => s === value);
    if (shape && shape !== this.logoShape()) this.emit(applyHeroLogoShape(this.config(), shape));
  }

  protected setSceneLayers(layers: ImageConfig[]): void {
    this.emit(withHeroSceneLayers(this.config(), layers));
  }

  protected setSceneColor(key: keyof HeroSceneColors, value: string): void {
    if (value !== this.sceneColors()[key] || !this.sceneColorsSet()) this.emit(withHeroSceneColor(this.config(), key, value));
  }

  protected removeScene(): void {
    this.emit(withHeroScene(this.config(), undefined));
  }

  /** the side panel shows one thing: choosing one clears the other */
  protected setSideMode(mode: SideMode): void {
    if (this.readOnly() || mode === this.sideMode()) return;
    this.chosenSide.set(mode);
    const next = { ...this.config() };
    if (mode !== 'facts') { delete next.facts; delete next.factsLabel; delete next.factsLabelI18n; }
    if (mode !== 'image') delete next.sideImage;
    // nothing removed (a choice made before anything is stored): no change, no undo step
    if (Object.keys(next).length !== Object.keys(this.config()).length) this.emit(next);
  }

  /** an emptied list is removed with its heading, so the stored section holds no empty `facts` and no orphan label */
  protected setFacts(facts: SectionFact[]): void {
    this.emit(withHeroFacts(this.config(), facts));
  }

  protected setFactsLabel(value: string): void {
    if (value === this.factsLabel()) return;
    const { factsLabel: _removed, ...rest } = this.config();   // eslint-disable-line @typescript-eslint/no-unused-vars
    this.emit(value ? { ...rest, factsLabel: value } : rest);
  }

  /** one picture at most; removing it removes the key (an empty image would fail its own validation) */
  protected setSideImage(images: ImageConfig[]): void {
    const { sideImage: _removed, ...rest } = this.config();   // eslint-disable-line @typescript-eslint/no-unused-vars
    const image = images[images.length - 1];
    this.emit(image ? { ...rest, sideImage: image } : rest);
  }

  protected setCta(patch: Partial<SectionCta>): void {
    this.emit(updateHeroCta(this.config(), this.buttonIndex(), patch));
  }

  protected removeCta(): void {
    this.emit(removeHeroCta(this.config(), this.buttonIndex()));
  }

  /** messages of a single field, for the inline <okr-error-note> */
  protected errorsFor(field: string): string[] {
    return getFieldErrors(this.errors(), field);
  }
}
