import { Component, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';

import { AlbumSectionComponent, ArticleSectionComponent, HeroSectionComponent, IframeSectionComponent } from '@okr/cms-section-feature';
import { I18nService } from '@okr/shared-i18n';
import {
  ALBUM_SECTION_SHAPE, AlbumSection, ARTICLE_SECTION_SHAPE, ArticleSection, HERO_SECTION_SHAPE, HeroSection, IFRAME_SECTION_SHAPE, IframeSection, MAP_SECTION_SHAPE, MapConfig, SectionModel,
} from '@okr/shared-models';
import { IMAGE_LINK_HANDLER, ImageLinkHandler, RouteBaseLayer, RouteMap } from '@okr/shared-ui';
import { GuestPageSection, GuestPageView } from '@okr/travel-journal-data-access';
import { guestBaseLayerId, guestBaseLayers, GuestLinkContext, guestSectionLinks, JOURNAL_I18N_KEYS, JournalI18n } from '@okr/travel-journal-util';

import { routeBaseLayers } from './journal-base-layers';

const SHAPES: Record<GuestPageSection['type'], SectionModel> = {
  hero: HERO_SECTION_SHAPE, article: ARTICLE_SECTION_SHAPE, album: ALBUM_SECTION_SHAPE, map: MAP_SECTION_SHAPE,
  iframe: IFRAME_SECTION_SHAPE,
};

/** The section of the server's answer as the CMS components draw it: the defaults of its type below what was sent. */
function sectionModel(section: GuestPageSection): SectionModel {
  const shape = SHAPES[section.type];
  const { key, content, properties, ...fields } = section;
  return {
    ...shape, ...fields, okey: key, name: key,
    content: { ...shape.content, ...content }, properties: { ...shape.properties, ...properties },
  } as unknown as SectionModel;
}

/** An image leads into the guest view (after `guestSectionLinks` every `/…` does) in this tab, elsewhere as `okr-img` does it. */
export function guestImageLinks(): ImageLinkHandler {
  const router = inject(Router);
  return (url) => {
    if (!url.startsWith('/')) return false;
    void router.navigateByUrl(url);
    return true;
  };
}

/** A guest link opens without reloading the page; a web link in a new tab, also one the section component drew itself. */
export function followGuestLink(event: MouseEvent, router: Router): void {
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  const href = link?.getAttribute('href') ?? '';
  if (!link || event.defaultPrevented) return;
  if (/^https?:/i.test(href)) {
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
  } else if (href.startsWith('/') && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    void router.navigateByUrl(href);
  }
}

interface GuestMap { center: [number, number]; zoom: number; baseLayers: RouteBaseLayer[]; selectedBaseId: string }

/**
 * An internal page as a guest reads it (spec 1.243): title and sections, drawn by the CMS section components — not by the
 * SectionDispatcher and not with the CMS map, which read Firestore; a guest has no account. The html goes through
 * Angular's sanitiser in the article section. Links are rewritten here and followed through the router.
 */
@Component({
  selector: 'okr-journal-guest-content',
  imports: [HeroSectionComponent, ArticleSectionComponent, AlbumSectionComponent, IframeSectionComponent, RouteMap],
  providers: [{ provide: IMAGE_LINK_HANDLER, useFactory: guestImageLinks }],
  host: { '(click)': 'followLink($event)' },
  styles: [`
    :host { display: block; max-width: 760px; margin: 0 auto; padding: 0 16px; }
    h2 { margin: 24px 0 4px; font-weight: 600; color: var(--site-brand); letter-spacing: -0.01em; }
    .sub { margin: 0 0 16px; color: var(--site-ink-soft); }
    .section { margin: 16px 0; }
    h3 { margin: 8px 16px 0; font-size: 1.2rem; font-weight: 600; }
    .intro { margin: 4px 16px; white-space: pre-line; color: var(--site-ink-soft); }
    .map { height: 320px; margin: 8px 16px; border-radius: 8px; overflow: hidden; position: relative; }
  `],
  template: `
    <h2>{{ page().title }}</h2>
    @if (page().subTitle; as subTitle) { <p class="sub">{{ subTitle }}</p> }
    @for (item of sections(); track item.model.okey) {
      <div class="section">
        @switch (item.type) {
          @case ('hero') { <okr-hero-section [section]="item.hero" /> }
          @case ('article') { <okr-article-section [section]="item.article" /> }
          @case ('iframe') { <okr-iframe-section [section]="item.iframe" /> }
          @default {
            @if (item.intro && item.introAbove) { <p class="intro">{{ item.intro }}</p> }
            @if (item.model.title) { <h3>{{ item.model.title }}</h3> }
            @if (item.model.subTitle) { <p class="intro">{{ item.model.subTitle }}</p> }
            @if (item.intro && !item.introAbove) { <p class="intro">{{ item.intro }}</p> }
            @if (item.map; as map) {
              <div class="map">
                <okr-route-map [center]="map.center" [zoom]="map.zoom" [baseLayers]="map.baseLayers" [selectedBaseId]="map.selectedBaseId"
                  [layerSwitchLabel]="i18n.layer_switch()" />
              </div>
            } @else if (item.type === 'album') {
              <!-- draws the images stored in the section; [explicitImages] would hide their names and the way to their pages -->
              <okr-album-section [section]="item.album" [showStyleSelect]="false" />
            }
          }
        }
      </div>
    }
  `,
})
export class JournalGuestContent {
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18nService).translateAll(JOURNAL_I18N_KEYS) as JournalI18n;

  public readonly page = input.required<GuestPageView>();
  public readonly links = input.required<GuestLinkContext>();

  protected readonly sections = computed(() => this.page().sections.map((section) => {
    const model = sectionModel(guestSectionLinks(section, this.links()));
    return {
      type: section.type, model, hero: model as HeroSection, article: model as ArticleSection, album: model as AlbumSection, iframe: model as IframeSection,
      intro: section.intro, introAbove: section.introPosition === 'above',
      map: section.type === 'map' ? this.mapOf(model.properties as unknown as MapConfig) : undefined,
    };
  }));

  /** The public base layers around the map's position (no Google: a guest has no session for it). */
  private mapOf(config: MapConfig): GuestMap | undefined {
    const { centerLatitude: lat, centerLongitude: lng, zoom, layer } = config;
    if (typeof lat !== 'number' || typeof lng !== 'number') return undefined;
    const options = guestBaseLayers([lng, lat, lng, lat]);
    return { center: [lat, lng], zoom, baseLayers: routeBaseLayers(options, this.i18n), selectedBaseId: guestBaseLayerId(options, layer) };
  }

  protected followLink(event: MouseEvent): void {
    followGuestLink(event, this.router);
  }
}
