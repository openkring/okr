import { Component, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { combineLatest, map, of } from 'rxjs';
import { Router } from '@angular/router';
import { NgTemplateOutlet } from '@angular/common';
import { IonIcon } from '@ionic/angular';

import { PageCollection, PageModel, TileItem, TilesSection } from '@okr/shared-models';
import { openSectionLink } from '@okr/cms-article-feature';
import { appFacts, AppFact, formatAppInline, formatAppInlineNoLinks, groupTiles, isSectionCtaUrl, tileColor, tileImageUrl, tilesColumns, validTiles, withTilesDefaults } from '@okr/cms-section-util';
import { AppStore } from '@okr/shared-feature';
import { FirestoreService } from '@okr/shared-data-access';
import { AvatarPipe } from '@okr/avatar-ui';
import { resourceParams } from '@okr/shared-util-angular';
import { ENV } from '@okr/shared-config';
import { ImgDirective } from '@okr/shared-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ColorsIonic } from '@okr/shared-categories';

/** a tile with a url is drawn as a button: its text may hold no link (no link inside a link, as tile.hbs on the website) */
function tileTextHtml(tile: Pick<TileItem, 'text' | 'url'>): string {
  return tile.url ? formatAppInlineNoLinks(tile.text) : formatAppInline(tile.text);
}

/**
 * A grid of tiles: stat tiles (big value + caption), cards (icon, title, text, optional link) or image
 * cards (a picture on top, spec 1.165 §10.1).
 * The items live inline in the section config. Above the grid: the subtitle as a line in the section
 * colour, the title and the intro. Only the plain German fields are shown here.
 */
@Component({
  selector: 'okr-tiles-section',
  standalone: true,
  imports: [NgTemplateOutlet, IonIcon, SvgIconPipe, ImgDirective, AvatarPipe],
  styles: [`
    :host { display: block; }
    /* TilesConfig.background: the whole section on a colour, the text white */
    :host(.on-bg) { background: var(--section-bg); color: #fff; padding: 16px; border-radius: 8px; }
    :host(.on-bg) .eyebrow, :host(.on-bg) .intro { color: #fff; opacity: 1; }
    h2 button.title-link { padding: 0px; border: 0px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; text-decoration: underline; text-underline-offset: 4px; text-decoration-thickness: 1px; }
    h2 button.title-link:hover { text-decoration-thickness: 2px; }
    /* layout 'logos': the pictures only, small and side by side */
    .grid.logos { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
    .grid.logos .tile { width: 96px; padding: 0px; background: transparent; height: auto; }
    .grid.logos .tile-image { aspect-ratio: 1; margin: 0px; border-radius: 4px; object-fit: cover; padding: 0px; background: transparent; }
    .eyebrow { margin: 0px 0px 4px 0px; font-size: 0.8rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent); }
    h2 { margin: 0px 0px 8px 0px; }
    .intro { margin: 0px 0px 16px 0px; opacity: 0.8; }
    .grid { display: grid; gap: 16px; grid-template-columns: 1fr; }
    .grid.stat { grid-template-columns: repeat(2, 1fr); }
    @media (width >= 768px) {
      .grid, .grid.stat { grid-template-columns: repeat(var(--cols, 3), 1fr); }
    }
    .tile { padding: 16px; border-radius: 8px; background: var(--ion-color-light); color: var(--ion-color-light-contrast); text-align: left; border: 0px; font: inherit; }
    .stat-tile { text-align: center; }
    .value { display: block; font-size: 2.2rem; font-weight: 700; line-height: 1.1; }
    .caption { display: block; margin-top: 4px; }
    .tone-primary { color: var(--ion-color-primary); }
    .tone-secondary { color: var(--ion-color-secondary); }
    /* a card is a column: icon on top, link pinned to the foot, so icons and links of a row line up */
    .card-tile { display: flex; flex-direction: column; align-items: flex-start; height: 100%; }
    .tile-image { display: block; width: 100%; aspect-ratio: 4 / 3; border-radius: 8px; margin-bottom: 12px; object-fit: cover; }
    .tile-image.contain { object-fit: contain; padding: 16px; background: var(--ion-color-light); }
    .icon-slot { display: block; width: 32px; height: 32px; margin-bottom: 8px; }
    .icon-slot ion-icon { width: 32px; height: 32px; }
    .tile h3 { margin: 0px 0px 4px 0px; font-size: 1.1rem; }
    .tile p { margin: 0px; }
    .link { display: inline-block; margin-top: auto; padding-top: 8px; font-weight: 600; }
    button.tile { cursor: pointer; width: 100%; }
    /* a group card in its own colour (TileItem.color): white text, the logo on the colour */
    .tile.colored { background: var(--tile-bg); color: #fff; }
    .tile.colored .tone-primary, .tile.colored .tone-secondary { color: #fff; }
    .tile.colored .tile-image.contain { background: transparent; }
    /* list layout: one row per tile, the picture left */
    /* collapsed logo strip (TilesConfig.collapse): the linked logo, an arrow, the picture-only tiles below */
    .collapse-head { display: flex; align-items: center; justify-content: center; gap: 12px; }
    .collapse-head img { display: block; width: 480px; max-width: calc(100vw - 112px); height: auto; }
    .collapse-head button { flex: none; width: 40px; height: 40px; border-radius: 50%; border: 1px solid var(--ion-color-medium); background: transparent; cursor: pointer; }
    .collapse-head ion-icon { width: 22px; height: 22px; }
    .collapse-head button.logo-link { width: auto; height: auto; border: 0px; border-radius: 0px; padding: 0px; }
    .grid.icons { gap: 8px; margin-top: 12px; grid-template-columns: repeat(3, 1fr); }
    @media (width >= 768px) { .grid.icons { grid-template-columns: repeat(var(--cols, 6), 1fr); } }
    .grid.icons .tile { padding: 0px; background: transparent; }
    .grid.icons .tile-image { aspect-ratio: 1; margin: 0px; border-radius: 4px; }
    .grid.list { grid-template-columns: 1fr !important; }
    .grid.list .card-tile { flex-direction: row; align-items: center; gap: 16px; }
    .grid.list .tile-image { width: 144px; flex: 0 0 144px; margin-bottom: 0; }
    @media (width <= 480px) { .grid.list .card-tile { flex-direction: column; align-items: flex-start; } .grid.list .tile-image { width: 100%; flex-basis: auto; } }
    /* spec 1.214 §5.4: kicker, subtitle, formatted text, chips, facts, wide tile, carousel */
    .kicker { margin: 0px 0px 4px 0px; font-size: 0.75rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; opacity: 0.75; }
    .tile-subtitle { margin: 0px 0px 6px 0px; opacity: 0.8; }
    .tile-text :is(p, ul, ol) { margin: 0px 0px 8px 0px; }
    .tile-text :is(p, ul, ol):last-child { margin-bottom: 0px; }
    .tile-text :is(ul, ol) { padding-left: 20px; }
    .tile-chips { display: flex; flex-wrap: wrap; gap: 4px; margin: 8px 0px 0px 0px; padding: 0px; list-style: none; }
    .tile-chips li { padding: 2px 10px; border: 1px solid currentColor; border-radius: 999px; font-size: 0.8rem; }
    .tile-facts { display: grid; gap: 4px 16px; grid-template-columns: auto 1fr; margin: 12px 0px 0px 0px; padding-top: 8px; border-top: 1px solid rgba(128, 128, 128, 0.35); width: 100%; }
    .tile-facts dt { opacity: 0.75; }
    .tile-facts dd { margin: 0px; }
    .tile-facts dd :is(p) { margin: 0px; }
    .tile-facts dd.emphasis { font-size: 1.4rem; font-weight: 700; line-height: 1.2; }
    .tile.wide { grid-column: 1 / -1; }
    .tile-image.dark-img { display: none; }
    @media (prefers-color-scheme: dark) {
      .tile-image.has-dark { display: none; }
      .tile-image.dark-img { display: block; }
    }
    .grid.carousel { display: flex; grid-template-columns: none; overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding-inline: 0px; padding-bottom: 8px; }
    .grid.carousel .tile { flex: 0 0 85%; scroll-snap-align: start; }
    @media (width >= 768px) { .grid.carousel .tile { flex-basis: calc((100% - (var(--cols, 3) - 1) * 16px) / var(--cols, 3)); } }
    .grid.carousel .tile.wide { grid-column: auto; }
    button.tile:focus-visible { outline: 2px solid var(--ion-color-primary); outline-offset: 2px; }
  `],
  host: { '[class.on-bg]': '!!background()', '[style.--section-bg]': 'background() || null' },
  template: `
    @if (section().intro && section().introPosition === 'above') { <p class="eyebrow" [style.--accent]="accent()">{{ section().intro }}</p> }
    @if (section().subTitle) { <p class="eyebrow" [style.--accent]="accent()">{{ section().subTitle }}</p> }
    @if (section().title) {
      @if (titleUrl(); as url) { <h2><button type="button" class="title-link" (click)="open(url)">{{ section().title }}</button></h2> }
      @else { <h2>{{ section().title }}</h2> }
    }
    @if (section().intro && section().introPosition !== 'above') { <p class="intro">{{ section().intro }}</p> }
    @if (collapse(); as c) {
      <div class="collapse-head">
        @if (c.url) {
          <button type="button" class="logo-link" (click)="open(c.url)"><img okrImg [src]="c.imageSrc" [alt]="c.label" /></button>
        } @else { <img okrImg [src]="c.imageSrc" [alt]="c.label" /> }
        <button type="button" [attr.aria-expanded]="expanded()" [attr.aria-label]="c.label" (click)="expanded.set(!expanded())">
          <ion-icon src="{{ (expanded() ? 'arrow-up' : 'arrow-down') | svgIcon }}" />
        </button>
      </div>
    }
    @if (!collapse() || expanded()) {
    <div class="grid" [class.stat]="variant() === 'stat'" [class.list]="layout() === 'list'" [class.icons]="!!collapse()" [class.logos]="logos()" [class.carousel]="carousel()" [style.--cols]="columns()"
         [attr.role]="carousel() ? 'region' : null" [attr.aria-label]="carousel() ? (section().title || null) : null" [attr.tabindex]="carousel() ? 0 : null">
      @for (item of items(); track $index) {
        @if (variant() === 'stat') {
          <div class="tile stat-tile">
            <span class="value" [class]="'tone-' + item.tone">{{ item.value }}</span>
            <span class="caption">{{ item.title }}</span>
          </div>
        } @else if (item.url) {
          <button type="button" class="tile card-tile" [class.wide]="item.wide === true" [class.colored]="!!item.color" [style.--tile-bg]="item.color || null" (click)="open(item.url)">
            <ng-container *ngTemplateOutlet="cardBody; context: { $implicit: item }" />
          </button>
        } @else {
          <div class="tile card-tile" [class.wide]="item.wide === true" [class.colored]="!!item.color" [style.--tile-bg]="item.color || null">
            <ng-container *ngTemplateOutlet="cardBody; context: { $implicit: item }" />
          </div>
        }
      }
    </div>
    }
    <ng-template #cardBody let-item>
      @if (item.avatarKey) {
        <img okrImg class="tile-image contain" [src]="item.avatarKey | avatar:'group'" alt="" />
      } @else if (item.imageSrc) {
        <img okrImg class="tile-image" [class.has-dark]="!!item.imageDarkSrc" [class.contain]="item.imageFit === 'contain'" [src]="item.imageSrc" [alt]="pictureOnly() ? item.title ?? '' : ''" [attr.title]="pictureOnly() ? item.title : null" />
        @if (item.imageDarkSrc) {
          <img okrImg class="tile-image dark-img" [class.contain]="item.imageFit === 'contain'" [src]="item.imageDarkSrc" [alt]="pictureOnly() ? item.title ?? '' : ''" [attr.title]="pictureOnly() ? item.title : null" />
        }
      }
      @if (pictureOnly()) { <!-- a logo strip tile shows its picture only --> } @else {
      <!-- the icon slot is kept on every card once one card has an icon, so the titles line up too -->
      @if (hasIcons()) {
        <span class="icon-slot">
          @if (item.icon) { <ion-icon [class]="'tone-' + item.tone" src="{{ item.icon | svgIcon }}" /> }
        </span>
      }
      @if (item.kicker) { <p class="kicker">{{ item.kicker }}</p> }
      @if (item.title) { <h3>{{ item.title }}</h3> }
      @if (item.subtitle) { <p class="tile-subtitle">{{ item.subtitle }}</p> }
      @if (item.textHtml) { <div class="tile-text" [innerHTML]="item.textHtml"></div> }
      @if (item.chips?.length) {
        <ul class="tile-chips">
          @for (chip of item.chips; track $index) { <li>{{ chip }}</li> }
        </ul>
      }
      @if (item.facts?.length) {
        <dl class="tile-facts">
          @for (fact of item.facts; track $index) {
            <dt>{{ fact.label }}</dt>
            <dd [class.emphasis]="fact.emphasis" [innerHTML]="fact.valueHtml"></dd>
          }
        </dl>
      }
      @if (item.url && item.linkLabel) { <span class="link" [class]="'tone-' + item.tone">{{ item.linkLabel }}</span> }
      }
    </ng-template>
  `
})
export class TilesSectionComponent {
  private readonly router = inject(Router);
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;
  private readonly appStore = inject(AppStore);
  private readonly firestoreService = inject(FirestoreService);

  // inputs
  public section = input.required<TilesSection>();

  // derived values
  protected readonly config = computed(() => withTilesDefaults(this.section().properties));
  protected readonly fromGroups = computed(() => this.config().source === 'groups');
  /** source 'folders': generated by the website from the album tree; the app shows no cards for it */
  protected readonly fromFolders = computed(() => this.config().source === 'folders');
  /** the collapsed logo strip (TilesConfig.collapse) with its picture resolved; undefined = none */
  protected readonly collapse = computed(() => {
    const c = this.config().collapse;
    const imageSrc = c ? tileImageUrl(c.imageUrl, 'contain', this.imgixBaseUrl) : '';
    return c && imageSrc ? { ...c, imageSrc } : undefined;
  });
  protected readonly expanded = signal(false);
  protected readonly layout = computed(() => this.config().layout ?? 'grid');
  /** layout 'logos': picture-only tiles side by side, whatever variant is stored */
  protected readonly logos = computed(() => this.layout() === 'logos' && !this.fromGroups() && !this.fromFolders());
  protected readonly variant = computed(() => this.fromGroups() || this.fromFolders() || this.logos() ? 'image' : this.config().variant);
  /** a tile shows its picture only (title as alt text and tooltip): the collapsed strip and the logos layout */
  protected readonly pictureOnly = computed(() => !!this.collapse() || this.logos());
  /** the link of the section title; '' = not linked */
  protected readonly titleUrl = computed(() => {
    const url = this.config().titleUrl?.trim() ?? '';
    return isSectionCtaUrl(url) ? url : '';
  });
  /** the section background (checked hex); '' = none */
  protected readonly background = computed(() => tileColor(this.config().background));

  /** source 'groups': the keys of the groups whose content page is public — one cached read per group page */
  private readonly groupKeys = computed(() => this.fromGroups()
    ? this.appStore.allGroups().filter((g) => !g.isArchived).map((g) => g.okey).sort()
    : []);
  private readonly publicGroupKeys = rxResource({
    params: resourceParams(() => ({ keys: this.groupKeys() })),
    stream: ({ params }) => params.keys.length === 0 ? of(new Set<string>()) : combineLatest(params.keys.map((key) =>
      this.firestoreService.readModel<PageModel>(PageCollection, `${key}_content`).pipe(
        map((page) => (page && page.isPrivate === false ? key : ''))))).pipe(map((keys) => new Set(keys.filter(Boolean)))),
  });
  protected readonly columns = computed(() => tilesColumns(this.config().columns));
  protected readonly carousel = computed(() => this.layout() === 'carousel' && !this.fromGroups());
  protected readonly items = computed((): (Omit<TileItem, 'facts'> & { imageSrc: string; imageDarkSrc?: string; avatarKey?: string; textHtml?: string; facts?: AppFact[] })[] => {
    if (this.fromFolders()) return [];
    if (this.fromGroups()) {
      const publicKeys = this.publicGroupKeys.value() ?? new Set<string>();
      return groupTiles(this.appStore.allGroups(), publicKeys, this.config().linkLabel).map((t) => ({ ...t, imageSrc: '', textHtml: tileTextHtml(t), facts: appFacts(t.facts) }));
    }
    return validTiles(this.config().items, this.variant()).map((i) => ({
      ...i,
      color: this.variant() === 'stat' ? '' : tileColor(i.color),
      imageSrc: this.variant() === 'image' ? tileImageUrl(i.imageUrl, i.imageFit, this.imgixBaseUrl) : '',
      imageDarkSrc: this.variant() === 'image' ? tileImageUrl(i.imageUrlDark, i.imageFit, this.imgixBaseUrl) : '',
      textHtml: tileTextHtml(i),
      facts: appFacts(i.facts),
    }));
  });
  protected readonly hasIcons = computed(() => this.items().some((i) => !!i.icon));
  /** the section colour as a css colour, for the subtitle line above the title */
  protected readonly accent = computed(() => `var(--ion-color-${ColorsIonic[this.section().color ?? 0]?.name ?? 'primary'})`);

  protected open(url: string | undefined): void {
    openSectionLink(this.router, url);
  }
}
