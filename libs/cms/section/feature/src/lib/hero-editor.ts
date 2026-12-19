import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input, linkedSignal, model, output, signal, untracked } from '@angular/core';
import { IonButton, IonIcon, IonLabel, IonNote, IonSegment, IonSegmentButton } from '@ionic/angular';

import { historyKey, PlainEditable } from '@okr/cms-article-feature';
import { HeroPanel, HeroPanelPart, HeroScene, SECTION_PANEL_FIELDS, SectionPanel } from '@okr/cms-section-ui';
import {
  addHeroCta, ARTICLE_EDITOR_I18N_KEYS, createHistory, HERO_EDITOR_I18N_KEYS, HERO_MAX_CTAS, heroBackgroundStyle, heroCtasOf, heroHasCover,
  heroHasLogo, heroHeightCss, heroSceneOf, heroImgixParams, heroLogoStyle, heroObjectPosition, heroSectionValidations, journalHeroFieldsOf, missingPhotoUrl, moveHeroCtaForward, record, redo, restErrors,
  SECTION_I18N_KEYS, SECTION_IMAGE_PICKER, undo, withDisplayUrls, type ArticlePreviewDevice, type EditorHistory, type HeroEditorI18n, type SectionErrors,
} from '@okr/cms-section-util';
import { I18nService } from '@okr/shared-i18n';
import { CategoryListModel, HeroConfig, HeroSection, IMAGE_STYLE_SHAPE, LocationModel, SectionModel, UserModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorNote, Img, EditorPanelWidth, PanelWidthToggle } from '@okr/shared-ui';
import { fill, imageAudienceOf } from '@okr/shared-util-core';

import { HeroSectionComponent } from './hero-section';
import type { JournalEditContext } from './journal-edit-context';

type Selection = 'section' | HeroPanelPart;
type Device = Exclude<ArticlePreviewDevice, 'auto'>;
const DEVICES: readonly Device[] = ['mobile', 'tablet', 'desktop'];
const DEVICE_WIDTHS: Record<Device, string> = { mobile: '390px', tablet: '768px', desktop: '100%' };
/** the error names each part's panel shows at a field */
const PART_FIELDS: Record<HeroPanelPart, readonly string[]> = {
  overlay: ['overlay.'],
  cover: ['hero.', 'height', 'focus', 'gradient.', 'imgIxParams', 'variant', 'zoom.'],
  logo: ['logo.', 'width', 'border', 'borderRadius'],
  scene: ['scene.'],
  side: ['facts', 'facts[', 'factsLabel', 'sideImage.'],
  button: ['ctas'],
};
/** in the travel journal the cover panel shows fewer fields, so the errors of the others stand in the list */
const JOURNAL_COVER_FIELDS: readonly string[] = journalHeroFieldsOf('cover').map((field) => (field === 'hero' ? 'hero.' : field));

/**
 * The graphical editor of a hero section, as the button editor is one of a button: a toolbar (devices, undo, redo), the hero as readers
 * see it, and a panel. Title, subtitle and intro are typed in place in the white card (`okrPlainEditable`, as in an article). A click
 * on the background shows the cover settings, on the logo its settings, on a button that button, on the side panel beside the card
 * (facts list or picture, website) its settings (`okr-hero-panel`); «+ Titelbild», «+ Logo», «+ Seitenleiste» and «+ Button» add them. A click on the text shows the section's own settings (`okr-section-config part="appearance"`, shared by every
 * section type), tags and notes.
 *
 * In the travel journal (`journalMode`) the canvas is `okr-hero-section` as on the story page, with the footprint's lines over the
 * cover. A click on these lines shows the overlay settings, any other click the cover's; nothing is typed here.
 *
 * It edits `formData` of `SectionEditModal`, which saves (change confirmation) as for every other section. The undo history is its
 * own: every change is a step, typing into one field makes one step per pause. A change from outside (the modal's «Abbrechen») is a step too.
 */
@Component({
  selector: 'okr-hero-editor',
  standalone: true,
  imports: [
    PanelWidthToggle, ErrorNote, HeroPanel, HeroScene, HeroSectionComponent, Img, PlainEditable, SectionPanel, NgTemplateOutlet, SvgIconPipe,
    IonButton, IonIcon, IonLabel, IonNote, IonSegment, IonSegmentButton,
  ],
  host: { '(document:keydown)': 'onKeydown($event)' },
  styles: [`
    :host { display: flex; flex-direction: column; height: 100%; }
    .bar { flex: none; display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 8px; border-bottom: 1px solid var(--ion-color-light-shade); }
    .bar ion-segment { flex: none; width: 300px; min-height: 36px; }
    .bar ion-segment-button { min-height: 34px; min-width: 0; --padding-start: 4px; --padding-end: 4px; }
    .bar ion-button { flex: none; margin: 0; }
    .work { flex: 1; min-height: 0; display: flex; }
    .canvas { flex: 1; min-width: 0; overflow: auto; padding: 16px; background: var(--ion-color-light); }
    .page { margin: 0 auto; transition: max-width 0.2s ease; }
    /* as okr-hero-section draws it */
    .hero-wrap { position: relative; }
    .hero { position: relative; overflow: hidden; display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 16px; padding: 24px 0; border-radius: 4px;
      cursor: pointer; outline: 1px dashed transparent; outline-offset: -1px; }
    .hero:hover { outline-color: color-mix(in srgb, var(--ion-color-primary) 50%, transparent); }
    .hero.selected { outline: 3px solid var(--ion-color-primary); outline-offset: -3px; }
    .hero-image { position: absolute; inset: 0; display: block; padding: 0; z-index: 1; }
    :host ::ng-deep .hero-image .image-container,
    :host ::ng-deep .hero-image img { width: 100% !important; height: 100% !important; object-fit: cover !important; object-position: var(--hero-focus, 50% 50%) !important; opacity: 0.85; }
    .band { position: absolute; inset: 0; z-index: 1; }
    /* the travel journal's hero: okr-hero-section itself, its parts only marked; nothing in it can be pressed */
    .journal-hero { position: relative; border-radius: 4px; cursor: pointer; outline: 1px dashed transparent; outline-offset: 2px; }
    .journal-hero:hover { outline-color: color-mix(in srgb, var(--ion-color-primary) 50%, transparent); }
    .journal-hero.selected { outline: 3px solid var(--ion-color-primary); }
    .journal-hero .band { z-index: 0; }
    .journal-hero okr-hero-section { display: block; }
    .journal-hero ::ng-deep ion-button { pointer-events: none; }
    .journal-hero.overlay-selected ::ng-deep .hero-overlay > * { outline: 2px solid var(--ion-color-primary); outline-offset: 2px; border-radius: 4px; }
    .journal-text.selected { border: 2px solid var(--ion-color-primary); padding: 3px 9px; }
    /* a scene hero as okr-hero-section draws it: the colours on the hero, the text and buttons on it, the layers along the bottom */
    .hero.scene { padding-bottom: 8vw; box-sizing: border-box; }
    .hero.scene .card { background: transparent; color: var(--scene-text, inherit); }
    .hero.scene .intro-above { color: inherit; }
    .hero.scene ion-button { --background: var(--scene-accent, var(--ion-color-primary)); --color: var(--scene-accent-text, var(--ion-color-primary-contrast)); --border-color: var(--scene-accent, var(--ion-color-primary)); }
    .hero.scene ion-button[fill='outline'] { --background: transparent; --color: var(--scene-accent, var(--ion-color-primary)); }
    .scene-strip { position: absolute; left: 8px; bottom: 8px; z-index: 6; display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; font: inherit; font-size: 0.8rem;
      color: var(--ion-color-dark); background: color-mix(in srgb, #fff 85%, transparent); border: 1px dashed var(--ion-color-medium); border-radius: 6px; cursor: pointer; }
    .scene-strip.selected { border: 2px solid var(--ion-color-primary); padding: 3px 9px; }
    .scene-add { margin: 8px 4px 0; }
    .card { position: relative; z-index: 5; background: #fff; color: #222; padding: 20px; border-radius: 10px; width: 90%; max-width: 600px; text-align: center; cursor: default; }
    .logo-cell { display: block; width: 50%; max-width: 300px; margin: 0 auto 8px; border-radius: 6px; padding: 2px; cursor: pointer; outline: 1px dashed transparent; }
    .logo-cell:hover { outline-color: color-mix(in srgb, var(--ion-color-primary) 50%, transparent); }
    .logo-cell.selected { outline: 2px solid var(--ion-color-primary); }
    .add { display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; font: inherit; font-size: 0.8rem; color: var(--ion-color-medium);
      background: transparent; border: 1px dashed var(--ion-color-medium); border-radius: 6px; cursor: pointer; }
    .add ion-icon { font-size: 14px; }
    .intro-above { margin: 0 0 4px; font-size: 0.8rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--ion-color-secondary); }
    .title { font-size: 2rem; }
    .subtitle { font-size: 1.2rem; }
    .intro-below { margin: 6px 0 0; font-size: 1rem; opacity: 0.8; white-space: pre-line; }
    [okrPlainEditable] { display: block; min-height: 1.2em; border-radius: 4px; outline: none; cursor: text; }
    [okrPlainEditable]:hover { box-shadow: 0 0 0 1px color-mix(in srgb, var(--ion-color-primary) 40%, transparent); }
    [okrPlainEditable]:focus { box-shadow: 0 0 0 2px var(--ion-color-primary); }
    [okrPlainEditable].empty::before { content: attr(data-placeholder); opacity: 0.45; pointer-events: none; }
    .chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px; margin-top: 8px; font-size: 0.85rem; opacity: 0.7; }
    .ctas { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 8px; margin-top: 12px; }
    .cta { position: relative; border-radius: 6px; padding: 2px; outline: 1px dashed transparent; }
    .cta:hover { outline-color: color-mix(in srgb, var(--ion-color-primary) 50%, transparent); }
    .cta.selected { outline: 2px solid var(--ion-color-primary); }
    .cta ion-button { margin: 0; pointer-events: none; }
    .cta .empty { font-style: italic; opacity: 0.7; }
    /* the side panel beside the card, as the website draws it: a facts list or a picture */
    .side { position: relative; z-index: 5; width: 90%; max-width: 320px; padding: 16px 18px; border-radius: 10px; text-align: start; cursor: pointer;
      color: #fff; background: color-mix(in srgb, #000 35%, transparent); border: 1px solid color-mix(in srgb, #fff 25%, transparent); outline: 1px dashed transparent; }
    .side:hover { outline-color: color-mix(in srgb, var(--ion-color-primary) 50%, transparent); }
    .side.selected { outline: 3px solid var(--ion-color-primary); outline-offset: 2px; }
    .side dl { margin: 0; }
    .side dt { margin-top: 10px; font-size: 0.7rem; letter-spacing: 0.12em; text-transform: uppercase; opacity: 0.7; }
    .side dt:first-child { margin-top: 0; }
    .side dd { margin: 2px 0 0; font-size: 0.95rem; }
    .side.picture { padding: 4px; max-width: 200px; }
    .side-add { position: relative; z-index: 5; }
    .hero .side-add { color: #fff; border-color: color-mix(in srgb, #fff 70%, transparent); background: color-mix(in srgb, #000 25%, transparent); }
    .hint { display: block; margin: 12px 4px 0; font-size: 0.85rem; }
    .panel { flex: none; width: 360px; overflow: auto; overscroll-behavior: contain; padding-bottom: 24px; border-inline-start: 1px solid var(--ion-color-light-shade); background: var(--ion-background-color, #fff); }
    /* the settings panel at half the width (okr-panel-width-toggle), side by side only */
    @media (width >= 1024px) { .panel.wide { width: 50%; } }
    .panel-head { display: flex; align-items: center; gap: 4px; padding: 12px 16px 0; }
    .panel-head h2 { flex: 1; margin: 0; font-size: 1.1rem; font-weight: 600; }
    .rest { padding: 0 16px; }
    @media (width < 1024px) {
      .work { flex-direction: column; }
      .canvas { flex: 1 1 0; }
      .panel { flex: 0 1 auto; width: auto; max-height: 45%; border-inline-start: 0; border-top: 1px solid var(--ion-color-light-shade); }
      .bar ion-segment { display: none; }
    }
  `],
  template: `
    @let t = i18n;
    <div class="bar">
      <ion-segment [value]="device()" [attr.aria-label]="t.article_editor_device_label()" (ionChange)="chooseDevice($event.detail.value)">
        @for (name of devices; track name) { <ion-segment-button [value]="name"><ion-label>{{ deviceLabels()[name] }}</ion-label></ion-segment-button> }
      </ion-segment>
      <ion-button fill="clear" size="small" [disabled]="history().past.length === 0" [title]="t.article_editor_undo()" [attr.aria-label]="t.article_editor_undo()" (click)="step('undo')">
        <ion-icon slot="icon-only" src="{{ 'undo' | svgIcon }}" aria-hidden="true" />
      </ion-button>
      <ion-button fill="clear" size="small" [disabled]="history().future.length === 0" [title]="t.article_editor_redo()" [attr.aria-label]="t.article_editor_redo()" (click)="step('redo')">
        <ion-icon slot="icon-only" src="{{ 'redo' | svgIcon }}" aria-hidden="true" />
      </ion-button>
      <okr-panel-width-toggle [widenLabel]="t.article_editor_panel_widen()" [narrowLabel]="t.article_editor_panel_narrow()" />
    </div>
    <div class="work">
      <div class="canvas">
        <div class="page" [style.max-width]="deviceWidth()">
          @if (journalMode()) {
            <!-- the hero as the story page draws it; nothing in it is typed or opened here, a click only selects -->
            <div class="journal-hero" role="button" tabindex="0" [class.selected]="selected() === 'cover'" [class.overlay-selected]="selected() === 'overlay'"
              [attr.aria-label]="t.hero_editor_canvas_cover()" [attr.aria-pressed]="selected() === 'cover'" (click)="selectJournalPart($event)" (keydown.enter)="onHeroEnter($event)">
              @if (!hasJournalCover()) { <div class="band" [style.background]="band()"></div> }
              <okr-hero-section [section]="shownSection()" [overlayText]="journal()?.overlayText" [chipIcon]="journal()?.chipIcon" />
            </div>
            <!-- always offered: with every line switched off there is no text left to click on -->
            <button type="button" class="add scene-add journal-text" [class.selected]="selected() === 'overlay'" [attr.aria-pressed]="selected() === 'overlay'" (click)="select('overlay')">
              {{ t.hero_editor_journal_overlay() }}
            </button>
          } @else {
            <div class="hero-wrap">
              <div class="hero" role="button" tabindex="0" [class.selected]="selected() === 'cover'" [class.scene]="!!scene()" [style.min-height]="heightCss()" [style.--hero-focus]="objectPosition()"
                [style.background-color]="scene()?.colors?.background ?? null" [style.--scene-text]="scene()?.colors?.text ?? null"
                [style.--scene-accent]="scene()?.colors?.accent ?? null" [style.--scene-accent-text]="scene()?.colors?.accentText ?? null"
                [attr.aria-label]="t.hero_editor_canvas_cover()" [attr.aria-pressed]="selected() === 'cover'" (click)="selectBackground()" (keydown.enter)="onHeroEnter($event)">
                @if (scene(); as scene) {
                  <okr-hero-scene [layers]="scene.layers" />
                } @else if (hasCover()) {
                  <okr-img class="hero-image" [image]="config().hero" [imageStyle]="coverStyle()" />
                } @else {
                  <div class="band" [style.background]="band()"></div>
                }
                <div class="card" (click)="$event.stopPropagation()">
                  @if (hasLogo()) {
                    <div class="logo-cell" role="button" tabindex="0" [class.selected]="selected() === 'logo'" [attr.aria-label]="t.hero_editor_canvas_logo()"
                      [attr.aria-pressed]="selected() === 'logo'" (click)="select('logo')" (keydown.enter)="select('logo')">
                      <okr-img [image]="config().logo" [imageStyle]="logoStyle()" />
                    </div>
                  } @else {
                    <button type="button" class="add" (click)="select('logo')"><ion-icon src="{{ 'add' | svgIcon }}" aria-hidden="true" />{{ t.hero_editor_canvas_addLogo() }}</button>
                  }
                  @if (introPosition() === 'above') {
                    <p class="intro-above" okrPlainEditable [value]="section().intro ?? ''" [placeholder]="t.article_editor_canvas_introPlaceholder()" (valueChange)="setText('intro', $event)" (focusin)="select('section')"></p>
                  }
                  <div class="title" okrPlainEditable [value]="section().title ?? ''" [placeholder]="t.article_editor_canvas_titlePlaceholder()" (valueChange)="setText('title', $event)" (focusin)="select('section')"></div>
                  <div class="subtitle" okrPlainEditable [value]="section().subTitle ?? ''" [placeholder]="t.article_editor_canvas_subTitlePlaceholder()" (valueChange)="setText('subTitle', $event)" (focusin)="select('section')"></div>
                  @if (introPosition() !== 'above') {
                    <p class="intro-below" okrPlainEditable [multiline]="true" [value]="section().intro ?? ''" [placeholder]="t.article_editor_canvas_introPlaceholder()" (valueChange)="setText('intro', $event)" (focusin)="select('section')"></p>
                  }
                  <!-- facts of the travel journal: written there, shown here as readers see them -->
                  @if (chips().length > 0) {
                    <div class="chips">@for (chip of chips(); track $index) { <span>{{ chip }}</span> }</div>
                  }
                  <div class="ctas">
                    @for (cta of ctas(); track $index; let i = $index) {
                      <div class="cta" role="button" tabindex="0" [class.selected]="isButton(i)" [attr.aria-label]="buttonName(i)" [attr.aria-pressed]="isButton(i)"
                        (click)="selectButton(i)" (keydown.enter)="selectButton(i)">
                        <ion-button [color]="cta.style === 'secondary' ? 'secondary' : 'primary'" [fill]="cta.style === 'secondary' ? 'outline' : 'solid'" tabindex="-1">
                          @if (cta.label.trim()) { {{ cta.label }} } @else { <span class="empty">{{ t.hero_editor_canvas_buttonPlaceholder() }}</span> }
                        </ion-button>
                      </div>
                    }
                    @if (ctas().length < maxCtas) {
                      <button type="button" class="add" (click)="addButton()"><ion-icon src="{{ 'add' | svgIcon }}" aria-hidden="true" />{{ t.cta_add() }}</button>
                    }
                  </div>
                </div>
                <!-- beside the card: the facts list («Kurzprofil») or a picture; not in the travel journal (its facts are the chips) -->
                @if (chips().length === 0) {
                  @if (facts().length > 0) {
                    <div class="side" role="button" tabindex="0" [class.selected]="selected() === 'side'" [attr.aria-label]="t.hero_editor_canvas_side()"
                      [attr.aria-pressed]="selected() === 'side'" (click)="selectSide($event)" (keydown.enter)="selectSide($event)">
                      <dl>
                        @for (fact of facts(); track $index) { <dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd> }
                      </dl>
                    </div>
                  } @else if (hasSideImage()) {
                    <div class="side picture" role="button" tabindex="0" [class.selected]="selected() === 'side'" [attr.aria-label]="t.hero_editor_canvas_side()"
                      [attr.aria-pressed]="selected() === 'side'" (click)="selectSide($event)" (keydown.enter)="selectSide($event)">
                      <okr-img [image]="config().sideImage!" [imageStyle]="logoStyle()" />
                    </div>
                  } @else {
                    <button type="button" class="add side-add" (click)="selectSide($event)"><ion-icon src="{{ 'add' | svgIcon }}" aria-hidden="true" />{{ t.hero_editor_canvas_addSide() }}</button>
                  }
                }
              </div>
              @if (scene()) {
                <button type="button" class="scene-strip" [class.selected]="selected() === 'scene'" [attr.aria-label]="t.hero_editor_canvas_scene()"
                [attr.aria-pressed]="selected() === 'scene'" (click)="select('scene')">{{ t.hero_editor_panel_scene() }}</button>
              }
            </div>
            <ion-note class="hint">{{ t.hero_editor_canvas_hint() }}</ion-note>
            @if (!scene() && !hasCover()) {
              <button type="button" class="add scene-add" (click)="select('cover')">
                <ion-icon src="{{ 'add' | svgIcon }}" aria-hidden="true" />{{ t.hero_editor_canvas_addCover() }}
              </button>
            }
            @if (!scene()) {
              <button type="button" class="add scene-add" [class.selected]="selected() === 'scene'" (click)="select('scene')">
                <ion-icon src="{{ 'add' | svgIcon }}" aria-hidden="true" />{{ t.hero_editor_canvas_addScene() }}
              </button>
            }
          }
        </div>
      </div>

      <div class="panel" [class.wide]="panelWidth.wide()" role="region" [attr.aria-label]="t.hero_editor_panel_label()">
        @if (panelPart(); as part) {
          <div class="panel-head">
            <!-- the journal's hero has no settings of its own section to go back to -->
            @if (!journalMode()) {
              <ion-button fill="clear" size="small" [title]="t.hero_editor_panel_back()" [attr.aria-label]="t.hero_editor_panel_back()" (click)="select('section')">
                <ion-icon slot="icon-only" src="{{ 'arrow-back' | svgIcon }}" aria-hidden="true" />
              </ion-button>
            }
            <h2>{{ panelTitle() }}</h2>
            @if (selected() === 'button' && buttonIndex() > 0) {
              <ion-button fill="clear" size="small" (click)="moveButtonForward()">{{ t.hero_editor_button_forward() }}</ion-button>
            }
          </div>
          <ng-container [ngTemplateOutlet]="restErrors" />
          <okr-hero-panel [part]="part" [config]="config()" (configChange)="setConfig($event)" [buttonIndex]="buttonIndex()"
            [storagePath]="storagePath()" [currentUser]="currentUser()" [audience]="imageAudience()" [locations]="locations()" [errors]="errors()" [readOnly]="false" [i18n]="t" [journalMode]="journalMode()" />
        } @else {
          <okr-section-panel [title]="panelTitle()" [section]="section()" (sectionChange)="setSection($event)" [(showDetails)]="sectionDetails"
            [currentUser]="currentUser()" [roles]="roles()" [states]="states()" [allTags]="allTags()" [i18n]="t" [errors]="errors()" [journalMode]="journalMode()">
            <ng-container ngProjectAs="[okrPanelErrors]"><ng-container [ngTemplateOutlet]="restErrors" /></ng-container>
          </okr-section-panel>
        }
        <ng-template #restErrors>
          <!-- errors that no field of this panel shows, so that a missing save banner is never unexplained -->
          @if (rest().length > 0) {
            <div class="rest">
              <ion-note>{{ t.hero_editor_panel_errors() }}</ion-note>
              @for (error of rest(); track error.field) { <okr-error-note [errors]="error.messages" /> }
            </div>
          }
        </ng-template>
      </div>
    </div>
  `,
})
export class HeroEditor {
  protected readonly panelWidth = inject(EditorPanelWidth);
  private readonly i18nService = inject(I18nService);
  /** the journal's photos; provided by the journal only */
  private readonly picker = inject(SECTION_IMAGE_PICKER, { optional: true });

  // inputs
  public readonly formData = model.required<HeroSection>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly roles = input.required<CategoryListModel>();
  public readonly states = input.required<CategoryListModel>();
  public readonly allTags = input('');
  public readonly tenantId = input.required<string>();
  /** the tenant's locations the zoom variant can fly to */
  public readonly locations = input<LocationModel[]>([]);
  /** travel journal (spec 1.233 §9.1): the story page's hero on the canvas, only cover and overlay settings in the panel */
  public readonly journalMode = input(false);
  /** travel journal: the footprint's lines, the weather icon and the text of a photo that is not here yet */
  public readonly journal = input<JournalEditContext | undefined>();

  // outputs
  public readonly valid = output<boolean>();

  protected readonly i18n = this.i18nService.translateAll({ ...SECTION_I18N_KEYS, ...ARTICLE_EDITOR_I18N_KEYS, ...HERO_EDITOR_I18N_KEYS }) as HeroEditorI18n;
  protected readonly devices = DEVICES;
  protected readonly maxCtas = HERO_MAX_CTAS;

  // the section
  protected readonly section = computed(() => this.formData());
  protected readonly imageAudience = computed(() => imageAudienceOf(this.section().roleNeeded));
  protected readonly config = computed<HeroConfig>(() => this.section().properties);
  protected readonly storagePath = computed(() => `tenant/${this.tenantId()}/section/${this.section().okey}`);
  protected readonly introPosition = computed(() => this.section().introPosition ?? 'below');
  protected readonly hasCover = computed(() => heroHasCover(this.config()));
  /** journal: the section the canvas draws, with the photo's url filled in. Never edited and never in the history. */
  protected readonly shownSection = computed<HeroSection>(() =>
    withDisplayUrls(this.section(), (image) => this.picker?.displayUrl(image) || missingPhotoUrl(this.journal()?.missingPhoto ?? '')));
  protected readonly hasJournalCover = computed(() => heroHasCover(this.shownSection().properties));
  protected readonly hasLogo = computed(() => heroHasLogo(this.config()));
  /** the stored scene (at least one layer); the canvas draws it instead of the cover */
  protected readonly scene = computed(() => heroSceneOf(this.config()));
  protected readonly ctas = computed(() => heroCtasOf(this.config()));
  protected readonly chips = computed(() => this.config().chips ?? []);
  /** the side panel: facts win over the picture, as on the website; a value shows its markdown links as their text */
  protected readonly facts = computed(() => (this.config().facts ?? []).map((fact) => ({
    label: fact.label, value: (fact.value ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'),
  })));
  protected readonly hasSideImage = computed(() => !!this.config().sideImage?.url);
  protected readonly imageStyle = computed(() => this.config().imageStyle ?? IMAGE_STYLE_SHAPE);
  protected readonly coverStyle = computed(() => heroBackgroundStyle(this.imageStyle(), heroImgixParams(this.config())));
  protected readonly logoStyle = computed(() => heroLogoStyle(this.imageStyle()));
  protected readonly heightCss = computed(() => heroHeightCss(this.config().height));
  protected readonly objectPosition = computed(() => this.config().focus ? heroObjectPosition(this.config().focus) : null);
  /** the band the website draws without a cover: primary / secondary until colours are stored */
  protected readonly band = computed(() => {
    const gradient = this.config().gradient;
    const from = gradient?.from ?? 'var(--ion-color-primary)';
    const to = gradient?.to ?? 'var(--ion-color-secondary)';
    return `linear-gradient(90deg, ${from}, ${to})`;
  });

  // selection, devices
  /** the journal's hero has no section settings, so it starts with the cover */
  protected readonly selected = linkedSignal<Selection>(() => (this.journalMode() ? 'cover' : 'section'));
  protected readonly selectedButton = signal(0);
  /** the button shown; a removed one falls back to the section (see constructor) */
  protected readonly buttonIndex = computed(() => Math.min(this.selectedButton(), Math.max(this.ctas().length - 1, 0)));
  protected readonly panelPart = computed<HeroPanelPart | undefined>(() => {
    const selected = this.selected();
    if (selected === 'section') return undefined;
    if (selected === 'button' && this.ctas().length === 0) return undefined;
    return selected;
  });
  protected readonly device = signal<Device>('desktop');
  protected readonly deviceWidth = computed(() => DEVICE_WIDTHS[this.device()]);
  protected readonly deviceLabels = computed<Record<Device, string>>(() => ({
    mobile: this.i18n.article_editor_device_mobile(), tablet: this.i18n.article_editor_device_tablet(), desktop: this.i18n.article_editor_device_desktop(),
  }));
  protected readonly panelTitle = computed(() => {
    switch (this.panelPart()) {
      case 'cover': return this.i18n.hero_editor_panel_cover();
      case 'overlay': return this.i18n.hero_editor_journal_overlay();
      case 'logo': return this.i18n.hero_editor_panel_logo();
      case 'scene': return this.i18n.hero_editor_panel_scene();
      case 'side': return this.i18n.hero_segment_side();
      case 'button': return this.buttonName(this.buttonIndex());
      default: return this.i18n.hero_editor_panel_section();
    }
  });

  // errors: one run of the suite for canvas and panels
  private readonly result = computed(() => heroSectionValidations(this.section()));
  protected readonly errors = computed(() => this.result().getErrors() as SectionErrors);
  protected readonly rest = computed(() => {
    const part = this.panelPart();
    const shown = this.journalMode() && part === 'cover' ? JOURNAL_COVER_FIELDS : part ? PART_FIELDS[part] : SECTION_PANEL_FIELDS;
    return restErrors(this.errors(), shown);
  });

  /** the toggle in the head of «Abschnitt»: off when the editor opens */
  protected readonly sectionDetails = signal(false);

  // undo history
  /** starts with the first value of `formData` (a model has none while the component is created) */
  protected readonly history = signal<EditorHistory<HeroSection | undefined>>(createHistory<HeroSection | undefined>(undefined));

  constructor() {
    effect(() => this.valid.emit(this.result().isValid()));
    // a change from outside (the modal's «Abbrechen») is a step that can be undone
    effect(() => {
      const current = this.formData();
      untracked(() => {
        const history = this.history();
        if (history.present === undefined) this.history.set(createHistory<HeroSection | undefined>(current));
        else if (current !== history.present) this.history.set(record(history, current));
      });
    });
  }

  /************************************** changes *********************************************** */
  /** `tag`: typing into the same field within a pause makes one step */
  private change(next: HeroSection, tag?: string): void {
    this.history.update((h) => record(h, next, { tag }));
    this.formData.set(next);
  }

  protected setSection(section: SectionModel): void {
    if (section !== this.section()) this.change(section as HeroSection, 'section');
  }

  protected setText(field: 'title' | 'subTitle' | 'intro', value: string): void {
    if (value !== (this.section()[field] ?? '')) this.change({ ...this.section(), [field]: value }, field);
  }

  protected setConfig(config: HeroConfig): void {
    this.change({ ...this.section(), properties: config }, 'hero');
  }

  protected addButton(): void {
    const next = addHeroCta(this.config());
    if (next === this.config()) return;
    this.setConfig(next);
    this.selectButton(heroCtasOf(next).length - 1);
  }

  protected moveButtonForward(): void {
    const index = this.buttonIndex();
    this.setConfig(moveHeroCtaForward(this.config(), index));
    this.selectedButton.set(index - 1);
  }

  protected step(direction: 'undo' | 'redo'): void {
    const next = direction === 'undo' ? undo(this.history()) : redo(this.history());
    if (next === this.history() || next.present === undefined) return;
    this.history.set(next);
    this.formData.set(next.present);
  }

  /** Cmd/Ctrl+Z and the like, except in a field (canvas text or panel), which keeps its own. */
  protected onKeydown(event: KeyboardEvent): void {
    const key = historyKey(event);
    if (!key || event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, ion-input, ion-textarea, ion-select, [contenteditable]')) return;
    event.preventDefault();
    this.step(key);
  }

  protected select(selection: Selection): void {
    this.selected.set(selection);
  }

  protected selectButton(index: number): void {
    this.selectedButton.set(index);
    this.selected.set('button');
  }

  /** the side panel sits on the hero: a click on it is not one on the background */
  protected selectSide(event: Event): void {
    event.stopPropagation();
    this.select('side');
  }

  /** journal: a click on the text over the photo selects the overlay, any other click the cover */
  protected selectJournalPart(event: Event): void {
    const onText = (event.target as HTMLElement | null)?.closest('.overlay-title, .overlay-subtitle, .overlay-chips');
    this.select(onText ? 'overlay' : 'cover');
  }

  /** Enter on the hero itself selects what a click on it does; on the text or a button inside it, it is theirs */
  protected onHeroEnter(event: Event): void {
    if (event.target !== event.currentTarget) return;
    if (this.journalMode()) this.select('cover'); // a stored scene has no settings in the journal
    else this.selectBackground();
  }

  /** the background of a scene hero is its scene (the cover is ignored while a scene has layers), else the cover */
  protected selectBackground(): void {
    this.select(this.scene() ? 'scene' : 'cover');
  }

  protected isButton(index: number): boolean {
    return this.panelPart() === 'button' && this.buttonIndex() === index;
  }

  protected buttonName(index: number): string {
    return fill(this.i18n.cta_button(), { n: index + 1 });
  }

  protected chooseDevice(value: unknown): void {
    const device = DEVICES.find((d) => d === value);
    if (device) this.device.set(device);
  }

}
