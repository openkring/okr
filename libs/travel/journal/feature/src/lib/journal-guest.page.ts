import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, input, signal, untracked, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { AlertController, IonContent, IonHeader, IonIcon, IonSpinner, ModalController, ToastController } from '@ionic/angular';

import { COMMENT_LIST_I18N_KEYS, CommentListI18n } from '@okr/comment-util';
import { ENV } from '@okr/shared-config';
import { SvgIconPipe } from '@okr/shared-pipes';
import { GoogleMapType, GoogleTiles } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { IMAGE_STYLE_SHAPE, ImageConfig, MapConfig, SectionFeedback, SectionModel } from '@okr/shared-models';
import { googleAttributionOf, IMAGE_LINK_HANDLER, ImgDirective, MapView, RouteMap, RouteOverlay, RoutePin, showImageSlider } from '@okr/shared-ui';
import { FlyoverMarker, FlyoverMode, FlyoverPlan, JournalCommentItem, JournalFlyover, JournalFooter, JournalGuestName, JournalGuestNameModal, openJournalIceberg } from '@okr/travel-journal-ui';
import { confirm } from '@okr/shared-util-angular';
import { fill, registerBundledIcons, sunTimesLine } from '@okr/shared-util-core';
import { GuestChangesView, GuestCommentView, GuestFeedbackView, GuestFootprintView, GuestJournalView, GuestPageView, GuestSectionView, guestErrorOf, JournalGuestService } from '@okr/travel-journal-data-access';
import {
  baseLayerOptions, BaseLayerOption, Bbox, boundsOf, CLOSING_MS, filledHero, guestBaseLayerId, guestBaseLayers, guestTrackData, GuestTrackInput, trackPointsOf, trackTileSources, FlyPoint, FlyTimeline, flyoverBounds, flyoverLayers, flyoverTimeline, footprintOverlayText, guestAvatarUrl, guestDeviceOf, GuestLinkContext, guestLinkRefused, guestPageError, guestSectionItems, guestSectionLinks, JOURNAL_I18N_KEYS, sameGuestLinks,
  GUEST_LIST_VIEW_KEY, GuestLayout, guestLayoutKey, guestLayoutOf, guestListViewOf, GuestListView, guestPageModel, guestStats, nextGuestLayout, imageTitle, JournalI18n, map3dPath, parentKeyOf, pickBaseLayer, transportIconOf, transportLabelsOf, travelDay, travelStartDate, weatherLine, weatherOf,
  GuestAlbumPhoto, guestAlbumPhotos, GuestBadge, guestBadgeOf, GuestFocus, guestUrlsExpired, GuestVisitCycle, sameFlight, sameGuestPhotos,
  Iceberg, USNIC_ICEBERGS_ATTRIBUTION,
} from '@okr/travel-journal-util';
import { weatherCodeToIcon, WEATHER_ICON_SET } from '@okr/weather-util';

import { routeBaseLayers } from './journal-base-layers';
import {
  FeedbackReaction, FeedbackText, FeedbackThread, IMAGE_ACTION, imageBadgesOf, imageParentKey, ImageThread, JournalFeedback, openImageSheet,
  sectionImages, toggledReaction,
} from './journal-feedback';
import { JOURNAL_ICONS } from './journal-icons';
import { guestBrowserId } from './journal-guest-browser';
import { JournalGuestAlbum } from './journal-guest-album';
import { JournalGuestAlbumButton } from './journal-guest-album-button';
import { JournalGuestBadge } from './journal-guest-badge';
import { followGuestLink, guestImageLinks, JournalGuestContent } from './journal-guest-content';
import { JournalGuestHistory } from './journal-guest-history';
import { JournalGuestPages } from './journal-guest-pages';
import { openJournalGuestSettings } from './journal-guest-settings.modal';
import { openJournalMap3d } from './journal-map3d-open';
import { GoogleTemplates, JournalGoogleSessions } from './journal-google-sessions';
import { JournalSection, JournalSectionMap, JournalSectionMapI18n, JournalSectionTrack } from './journal-section';

const browserOnline = (): boolean => typeof navigator === 'undefined' || navigator.onLine !== false;
const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** The layout transition (CSS below); the map keeps one size during it and is resized once, when it is over. */
const RESIZE_MS = 350;
/** Two columns need a wider screen; below it the column layouts show the map as a top row (CSS below). */
const COLUMNS_QUERY = '(min-width: 701px)';

/** The localStorage of the guest's browser; absent in SSR or when the browser refuses it. */
function guestStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** For computed values a reload of the view makes anew: map and album stay as they are while the content is the same. */
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const dayMonth = (date: string): string => (/^\d{8}$/.test(date) ? `${date.slice(6, 8)}.${date.slice(4, 6)}.` : '');

/** A server older than 1.154 phase 4 sends no switches and cannot take section feedback: nothing is offered then. */
/**
 * A guest sees the photos without a frame (1.234): no border, no rounded corners. The urls are signed imgix urls, so the
 * page cannot add imgix parameters; the photos keep the width of the column and their own proportions.
 */
function borderless(section: SectionModel): SectionModel {
  const properties = (section.properties ?? {}) as unknown as Record<string, unknown>;
  const style = { ...IMAGE_STYLE_SHAPE, ...((properties['imageStyle'] as object | undefined) ?? {}), border: 'none', borderRadius: '0' };
  return { ...section, properties: { ...properties, imageStyle: style } } as unknown as SectionModel;
}

const NO_FEEDBACK: SectionFeedback = { comments: false, reactions: false, imageComments: false, imageReactions: false };
const NO_THREAD: GuestFeedbackView = { reactions: [], comments: [] };

/** The image whose comments the guest opened from its sheet. */
interface OpenImage { sectionKey: string; image: ImageConfig; index: number }

/**
 * The journal for a guest (spec 1.113 §7, plan 7): opened with the personal link, no sign-in. Everything comes
 * from the `journalGuest` callable with the link code — published footprints, photos, and the reactions and
 * comments of every section and image (spec 1.154 §7) — and the guest reacts, comments and chooses their
 * notifications. Every write goes through `act` and reloads the view. `?mute=1` (the link in every message)
 * switches notifications off on opening.
 *
 * The map offers the online base layers (phase 4 design §2: Google when a Map Tiles session exists, swisstopo in
 * Switzerland, the world map). Guests download nothing, so the options come from the pure `baseLayerOptions` without
 * areas, and the Google sessions come from the same JournalGoogleSessions as in the author's JournalStore (which the
 * guest page does not use): offered after a successful Google request, dropped offline, proven again when the browser
 * is back online or the page visible again.
 *
 * Looks like the tenant's website, not like the app (spec 1.126 §2.1): fonts, colours and a plain header from the
 * app's `--okr-site-*` tokens (apps/<app>/src/theme/site-tokens.scss), each with the app theme as fallback.
 */
@Component({
  selector: 'okr-journal-guest-page',
  providers: [{ provide: IMAGE_LINK_HANDLER, useFactory: guestImageLinks }],
  imports: [IonHeader, IonContent, IonIcon, IonSpinner, ImgDirective, NgTemplateOutlet, RouteMap, JournalFeedback, JournalFooter, JournalGuestAlbum, JournalGuestAlbumButton, JournalGuestBadge, JournalGuestContent, JournalGuestPages, JournalSection, JournalFlyover, SvgIconPipe],
  styles: [`
    :host {
      --site-font: var(--okr-site-font, var(--ion-font-family));
      --site-paper: var(--okr-site-paper, var(--ion-background-color));
      --site-surface: var(--okr-site-surface, var(--ion-card-background, var(--ion-background-color)));
      --site-ink: var(--okr-site-ink, var(--ion-text-color));
      --site-ink-soft: var(--okr-site-ink-soft, var(--ion-color-medium));
      --site-line: var(--okr-site-line, var(--ion-color-light));
      --site-brand: var(--okr-site-brand, var(--ion-color-secondary));
      --site-accent: var(--okr-site-accent, var(--ion-color-primary));
      --site-radius: var(--okr-site-radius, 8px);
      --site-max-w: var(--okr-site-max-w, 860px);
      font-family: var(--site-font); color: var(--site-ink);
    }
    ion-header { box-shadow: none; }
    ion-header::after { display: none; }
    ion-content { --background: var(--site-paper); --color: var(--site-ink); font-family: var(--site-font); }
    .site-header { display: flex; align-items: center; gap: 12px; padding: 12px 16px; padding-top: calc(12px + var(--ion-safe-area-top, 0px));
      background: var(--site-surface); border-bottom: 1px solid var(--site-line); font-family: var(--site-font); }
    .site-header h1 { flex: 1; margin: 0; font-size: 1.15rem; font-weight: 600; color: var(--site-brand); letter-spacing: -0.01em; }
    .site-header button { background: none; border: none; padding: 6px 8px; font: inherit; font-weight: 500; color: var(--site-accent); cursor: pointer; }
    .site-header button:hover { text-decoration: underline; }
    .site-header .icon-button { display: grid; place-items: center; width: 40px; height: 40px; padding: 0; border-radius: 50%; font-size: 22px; }
    .site-header .icon-button:hover { text-decoration: none; background: var(--site-line); }
    .site-header .icon-button:focus-visible, .flight button:focus-visible, .toggle button:focus-visible, .card:focus-visible, .photo-card:focus-visible {
      outline: 3px solid var(--site-accent); outline-offset: 2px; }
    .center { text-align: center; padding: 48px 16px; color: var(--site-ink-soft); }
    .map { height: 40vh; min-height: 240px; }

    /*
     * the layouts (1.234): the map on the whole screen, the map as a top row (a third of the height) with the footprints
     * below, the footprints in a right or a left column. Map and footprints each have their own area, the footprints
     * scroll in theirs, so the map never covers them. Only full ↔ top animates (same tracks); the map keeps one size
     * meanwhile (.frozen), because MapLibre clears and redraws its canvas on every size change — that was the flicker.
     */
    .stage { display: grid; height: 100%; overflow: hidden; background: var(--site-paper); overflow-anchor: none;
      transition: grid-template-rows 350ms ease; }
    .stage.layout-full { grid-template-rows: 1fr 0fr; grid-template-columns: 1fr; }
    .stage.layout-top { grid-template-rows: 1fr 2fr; grid-template-columns: 1fr; }
    .stage.layout-right { grid-template-rows: 1fr; grid-template-columns: 3fr 2fr; }
    .stage.layout-left { grid-template-rows: 1fr; grid-template-columns: 2fr 3fr; }
    .stage.layout-left .flight { grid-column: 2; grid-row: 1; }
    .stage.layout-left .wrap { grid-column: 1; grid-row: 1; }
    .stage.layout-full .wrap { visibility: hidden; }
    @media (max-width: 700px) {
      .stage.layout-right, .stage.layout-left { grid-template-rows: 1fr 2fr; grid-template-columns: 1fr; }
      .stage.layout-left .flight { grid-column: 1; grid-row: 1; }
      .stage.layout-left .wrap { grid-column: 1; grid-row: 2; }
    }
    .flight { position: relative; min-height: 0; min-width: 0; overflow: hidden; background: #0b1d33; }
    .flight okr-journal-flyover { position: absolute; inset: 0; }
    .flight okr-journal-flyover.frozen { inset: auto; left: 50%; top: 50%; transform: translate(-50%, -50%); }
    .flight .chip { position: absolute; left: 12px; bottom: 12px; max-width: calc(100% - 80px); padding: 6px 12px; border-radius: 999px;
      background: rgba(11, 29, 51, .78); color: #fff; font-size: .85rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .flight .chip button { margin-left: 10px; padding: 0; border: 0; background: none; color: #ffb08a; font: inherit; cursor: pointer; }
    .flight .expand { position: absolute; right: 10px; bottom: 10px; width: 40px; height: 40px; border-radius: 50%; border: 0;
      background: rgba(255, 255, 255, .92); color: #10253d; display: grid; place-items: center; font-size: 22px; cursor: pointer;
      box-shadow: 0 1px 4px rgba(0, 0, 0, .35); }
    .plan-card { position: absolute; left: 12px; top: 12px; z-index: 2; max-width: min(320px, calc(100% - 80px)); padding: 10px 36px 10px 12px;
      border-radius: 10px; background: #fff; color: #10253d; box-shadow: 0 4px 16px rgba(0, 0, 0, .3); }
    .plan-card h3 { margin: 0; font-size: 1rem; }
    .plan-card p { margin: 4px 0 0; font-size: .85rem; color: #44576b; }
    .plan-card .plan-close { position: absolute; top: 4px; right: 4px; width: 28px; height: 28px; padding: 0; border: 0; background: none;
      color: inherit; font-size: 18px; cursor: pointer; }
    .layer-panel { position: absolute; top: 56px; right: 10px; z-index: 2; min-width: 180px; padding: 6px; border-radius: 10px;
      background: #fff; color: #10253d; box-shadow: 0 4px 16px rgba(0, 0, 0, .3); }
    .layer-panel button { display: block; width: 100%; padding: 8px 10px; border: 0; border-radius: 6px; background: none; text-align: left;
      font: inherit; color: inherit; cursor: pointer; }
    .layer-panel button:hover, .layer-panel button[aria-checked='true'] { background: #eef2f6; }
    .layer-panel button[aria-checked='true']::before { content: '✓ '; }
    @media (prefers-reduced-motion: reduce) {
      .stage { transition: none; }
    }

    .stage .wrap { min-height: 0; min-width: 0; max-width: none; margin: 0; overflow-y: auto; padding: 16px 20px 24px; }
    .stage .wrap > * { max-width: var(--site-max-w); margin-left: auto; margin-right: auto; }
    .stat, .photo-card, .card { background: var(--site-surface); border: 1px solid var(--site-line); border-radius: var(--site-radius); }
    .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 8px; }
    .stat { display: flex; flex-direction: column; align-items: center; padding: 10px 4px; }
    .stat b { font-size: 1.25rem; font-weight: 600; color: var(--site-brand); }
    .stat span { font-size: .8rem; color: var(--site-ink-soft); }
    .list-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .list-head .hello { flex: 1; }
    .toggle { display: inline-flex; border: 1px solid var(--site-line); border-radius: 999px; overflow: hidden; }
    .toggle button { padding: 6px 14px; border: 0; background: var(--site-surface); color: var(--site-ink-soft); font: inherit; font-size: .9rem; cursor: pointer; }
    .toggle button[aria-checked='true'] { background: var(--site-accent); color: #fff; }
    .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 16px; margin: 12px 0; }
    .photo-card { cursor: pointer; overflow: hidden; }
    .photo-card .photo { position: relative; aspect-ratio: 16 / 9; background: var(--site-line); }
    .photo-card .photo img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .photo-card .day { position: absolute; left: 10px; top: 10px; padding: 3px 10px; border-radius: 999px; background: rgba(11, 29, 51, .75);
      color: #fff; font-size: .8rem; }
    .photo-card .body { padding: 10px 12px 12px; }
    .photo-card h3 { margin: 0; font-size: 1rem; font-weight: 600; color: var(--site-ink); }
    .photo-card p { margin: 4px 0 0; font-size: .85rem; color: var(--site-ink-soft); }
    .photo-card p ion-icon.transport { font-size: 1rem; vertical-align: -0.15em; margin-right: 4px; }
    .next { margin: 20px 0 32px; padding: 12px 14px; border: 1px dashed var(--site-ink-soft); border-radius: var(--site-radius);
      color: var(--site-ink-soft); font-size: .95rem; }
    .wrap { max-width: var(--site-max-w); margin: 0 auto; padding: 8px 16px; }
    .hello { color: var(--site-ink-soft); font-size: 0.95rem; margin: 12px 0 4px; }
    .card { display: flex; gap: 12px; align-items: center; cursor: pointer; margin: 10px 0; padding: 12px; }
    .card:hover, .photo-card:hover { border-color: var(--site-accent); }
    .thumb { width: 72px; height: 72px; border-radius: 8px; object-fit: cover; background: var(--site-line); flex: none; }
    .card h3 { margin: 0 0 4px; font-size: 1rem; font-weight: 600; color: var(--site-ink); }
    .card p { margin: 0; font-size: 0.85rem; color: var(--site-ink-soft); }
    .story { max-width: 760px; margin: 0 auto; padding: 0 16px; }
    .story h2 { margin: 24px 0 4px; font-weight: 600; color: var(--site-brand); letter-spacing: -0.01em; }
    .story .facts { color: var(--site-ink-soft); font-size: 0.9rem; margin-bottom: 16px; }
    .block { margin: 16px 0; }
    .block .by { display: flex; align-items: center; gap: 6px; font-size: 0.8rem; color: var(--site-ink-soft); }
    .titled { display: flex; align-items: center; gap: 10px; }
    .avatar { width: 28px; height: 28px; border-radius: 50%; object-fit: cover; flex: none; background: var(--site-line, #ddd); }
    .titled h2, .titled h3 { margin: 0; }
    .block .by h3 { font-size: 1.15rem; font-weight: 600; color: var(--site-ink, inherit); }
    .site-header h1.titled { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .site-header h1.titled span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .site-header .icon-button:disabled { opacity: .35; cursor: default; }
  `],
  template: `
    <ion-header>
      <header class="site-header">
        @if (page() && view() && !error()) {
          <button type="button" (click)="history.toOverview(guestPath())">{{ i18n.guest_back() }}</button>
          <h1 tabindex="-1" [style.outline]="'none'">{{ pageTitle() }}</h1>
        } @else if (albumOpen() && !error()) {
          <button type="button" (click)="history.toOverview(guestPath())">{{ i18n.guest_back() }}</button>
          <h1 tabindex="-1" [style.outline]="'none'">{{ albumTitle() }}</h1>
        } @else if (selected(); as fp) {
          <button type="button" (click)="history.toOverview(guestPath())">{{ i18n.guest_back() }}</button>
          <button type="button" class="icon-button" [disabled]="!neighbours().prev" [attr.aria-label]="i18n.guest_prev()" [title]="i18n.guest_prev()"
            (click)="step(neighbours().prev)"><ion-icon src="{{ 'arrow-back-circle' | svgIcon }}" aria-hidden="true" /></button>
          <button type="button" class="icon-button" [disabled]="!neighbours().next" [attr.aria-label]="i18n.guest_next()" [title]="i18n.guest_next()"
            (click)="step(neighbours().next)"><ion-icon src="{{ 'arrow-forward-circle' | svgIcon }}" aria-hidden="true" /></button>
          <h1 class="titled"><img okrImg class="avatar" [src]="avatar(fp.authorAvatar)" alt="" /><span>{{ fp.title || i18n.untitled() }}</span></h1>
        } @else {
          <h1>{{ view()?.journal?.title || i18n.untitled() }}</h1>
        }
        @if (view()) {
          @if (overview() && timeline() && !expanded()) {
            <button type="button" class="icon-button" [attr.aria-label]="i18n.guest_layout()" [title]="i18n.guest_layout()" (click)="nextLayout()">
              <ion-icon src="{{ 'layout' | svgIcon }}" aria-hidden="true" />
            </button>
          }
          @if (overview() && expanded()) {
            <button type="button" class="icon-button" [attr.aria-label]="i18n.guest_map_close()" [title]="i18n.guest_map_close()" (click)="closeFull()">
              <ion-icon src="{{ 'cancel' | svgIcon }}" aria-hidden="true" />
            </button>
          } @else {
            <button type="button" class="icon-button" [attr.aria-label]="i18n.guest_settings()" [title]="i18n.guest_settings()" (click)="settings()">
              <ion-icon src="{{ 'settings' | svgIcon }}" aria-hidden="true" />
            </button>
          }
        }
      </header>
    </ion-header>
    <ion-content [scrollY]="!timeline() || !overview() || !view()">
      @if (error()) {
        <p class="center">{{ error() }}</p>
      } @else if (!view()) {
        <div class="center"><ion-spinner /><p>{{ i18n.guest_loading() }}</p></div>
      } @else if (page()) {
        @if (pageView(); as pageView) {
          <okr-journal-guest-content [page]="pageView" [links]="pageLinks()" />
        } @else {
          <div class="center"><ion-spinner /></div>
        }
      } @else if (albumOpen()) {
        <okr-journal-guest-album [photos]="photos()" />
      } @else if (selected(); as fp) {
        <div class="story" (click)="followLink($event)">
          @if (!hasHero()) {
            <div class="facts">{{ facts(fp) }}</div>
          }
          @for (item of sections(); track item.section.okey) {
            <div class="block">
              @if (!item.lead) {
                <!-- the author's photo on the line of the section's title; the title is drawn here, not by the section -->
                <div class="titled by"><img okrImg class="avatar" [src]="avatar(item.authorAvatar)" [alt]="item.authorName" [title]="item.authorName" />
                  @if (item.title) { <h3>{{ item.title }}</h3> }</div>
              }
              <okr-journal-section [section]="item.section" [clips]="item.clips" [overlayText]="item.overlayText" [chipIcon]="item.chipIcon"
                [notLoaded]="i18n.video_not_loaded()" [imageBadges]="item.badges"
                [map]="item.map" [track]="item.track" [mapI18n]="mapI18n()"
                [emitImageClicks]="item.feedback.imageComments || item.feedback.imageReactions" (imageSelected)="tapImage(item, $event)" />
              @if (item.feedback.comments || item.feedback.reactions || item.image) {
                <okr-journal-feedback [section]="item.thread" [feedback]="item.feedback" [image]="item.image" [busy]="sending()"
                  [i18n]="i18n" [commentI18n]="commentI18n" (reacted)="react($event)" (commented)="comment($event)"
                  (deleted)="deleteComment($event)" (imageClosed)="openImage.set(undefined)" />
              }
            </div>
          }
          @if (view()?.footer; as footer) { <okr-journal-footer [html]="footer" /> }
        </div>
      } @else {
        @if (timeline(); as timeline) {
          <div #stage class="stage" [class]="'stage layout-' + shownLayout()" (transitionend)="resized($event)">
          <div class="flight">
            @for (run of [replayRun()]; track run) {
              <okr-journal-flyover [timeline]="timeline" [layers]="flyLayers()" [i18n]="i18n" [embedded]="true" [mode]="flyMode()"
                [class.frozen]="!!frozen()" [style.width.px]="frozen()?.[0]" [style.height.px]="frozen()?.[1]"
                [plan]="model()?.plan" [focus]="focus()" [layerId]="flyLayerId()" [autoplay]="!flown()"
                [markers]="flyMarkers()" (markerClicked)="openIceberg($event)"
                (stopClicked)="open($event)" (planStopClicked)="planStopKey.set($event)" (layerRequested)="layerPanel.set(!layerPanel())" (flightEnded)="flightEnded()" />
            }
            @if (layerPanel()) {
              <div class="layer-panel" role="menu" [attr.aria-label]="i18n.layer_switch()">
                @for (layer of flyLayers(); track layer.id) {
                  <button type="button" role="menuitemradio" [attr.aria-checked]="layer.id === (flyLayerId() ?? flyLayers()[0]?.id)" (click)="chooseFlyLayer(layer.id)">{{ layer.label }}</button>
                }
                <button type="button" role="menuitemcheckbox" [attr.aria-checked]="icebergsOn()" (click)="toggleIcebergs()">{{ i18n.layer_icebergs() }}</button>
                @if (hasMap3d()) {
                  <button type="button" role="menuitem" (click)="openMap3d()">{{ i18n.map3d() }}</button>
                }
              </div>
            }
            @if (planStop(); as stop) {
              <div class="plan-card" role="dialog" [attr.aria-label]="stop.label">
                <button type="button" class="plan-close" [attr.aria-label]="i18n.guest_map_close()" (click)="planStopKey.set(undefined)">
                  <ion-icon src="{{ 'cancel' | svgIcon }}" aria-hidden="true" />
                </button>
                <h3>{{ stop.label }}</h3>
                @if (stop.detail) { <p>{{ stop.detail }}</p> }
              </div>
            }
            @if (!flown()) {
              <!-- the flight shows its own caption -->
            } @else if (flyMode() === 'banner' && nowLabel()) {
              <div class="chip">{{ nowLabel() }}</div>
            } @else {
              <div class="chip">{{ wholeTrip() }}<button type="button" (click)="replay()">{{ i18n.guest_replay() }}</button></div>
            }
            @if (shownLayout() !== 'full') {
              <button type="button" class="expand" [attr.aria-label]="i18n.guest_map_expand()" [title]="i18n.guest_map_expand()" (click)="openFull()">
                <ion-icon src="{{ 'chevron-expand' | svgIcon }}" aria-hidden="true" />
              </button>
            } @else {
              <button type="button" class="expand" [attr.aria-label]="i18n.guest_map_collapse()" [title]="i18n.guest_map_collapse()" (click)="collapse()">
                <ion-icon src="{{ 'chevron-collapse' | svgIcon }}" aria-hidden="true" />
              </button>
            }
          </div>
          <ng-container *ngTemplateOutlet="footprintList" />
          </div>
        } @else {
          @if (pins().length > 0) {
          <div class="map">
            <okr-route-map [route]="route()" [pins]="pins()" [baseLayers]="baseLayers()"
              [selectedBaseId]="selectedBaseId()" (selectedBaseIdChange)="chosenBaseId.set($event)"
              [layerSwitchLabel]="i18n.layer_switch()" [googleAttribution]="googleAttribution()"
              [overlays]="overlays()" (overlayToggled)="toggleIcebergs()" (markerClicked)="openIceberg($event)"
              (pinClicked)="open($event)" (viewChanged)="mapView.set($event)" (googleTileError)="renewGoogle($event)" />
          </div>
          }
          <ng-container *ngTemplateOutlet="footprintList" />
        }
      }
      <ng-template #footprintList>
          <div class="wrap">
            @if (stats(); as stats) {
              <div class="stats">
                <div class="stat"><b>{{ stats.days }}</b><span>{{ i18n.stats_days() }}</span></div>
                <div class="stat"><b>{{ stats.km }}</b><span>{{ i18n.stats_km() }}</span></div>
                <div class="stat"><b>{{ stats.footprints }}</b><span>{{ i18n.stats_footprints() }}</span></div>
                <div class="stat"><b>{{ stats.photos }}</b><span>{{ i18n.stats_photos() }}</span></div>
              </div>
            }
            <div class="list-head">
              <p class="hello">{{ hello() }}</p>
              @if (photos().length > 0) { <okr-journal-guest-album-button [text]="albumTitle()" (opened)="openAlbum()" /> }
              @if ((view()?.footprints ?? []).length > 0) {
                <div class="toggle" role="radiogroup" [attr.aria-label]="i18n.guest_view_label()" (keydown)="toggleKey($event)">
                  <button type="button" role="radio" [attr.aria-checked]="listView() === 'list'" [attr.tabindex]="listView() === 'list' ? 0 : -1"
                    (click)="setListView('list')">{{ i18n.guest_view_list() }}</button>
                  <button type="button" role="radio" [attr.aria-checked]="listView() === 'cards'" [attr.tabindex]="listView() === 'cards' ? 0 : -1"
                    (click)="setListView('cards')">{{ i18n.guest_view_cards() }}</button>
                </div>
              }
            </div>
            @if (listView() === 'cards') {
              <div class="cards">
                @for (fp of view()?.footprints ?? []; track fp.key) {
                  <div class="photo-card" role="button" tabindex="0" (click)="open(fp.key)" (keydown.enter)="open(fp.key)">
                    <div class="photo">
                      @if (thumbOf(fp); as thumb) { <img [src]="thumb" alt="" loading="lazy" /> }
                      @if (dayChip(fp); as chip) { <span class="day">{{ chip }}</span> }
                      @if (badgeOf(fp); as badge) { <okr-journal-guest-badge [kind]="badge" [text]="badgeText(badge)" [onPhoto]="true" /> }
                    </div>
                    <div class="body">
                      <div class="titled" [style.overflow-wrap]="'anywhere'"><img okrImg class="avatar" [src]="avatar(fp.authorAvatar)" alt="" /><h3>{{ fp.title || i18n.untitled() }}</h3></div>
                      <p>@if (transportIcon(fp); as icon) {<ion-icon class="transport" src="{{ icon | svgIcon }}" aria-hidden="true" />}{{ cardFacts(fp) }}</p>
                      <p>{{ counts(fp) }}</p>
                    </div>
                  </div>
                }
              </div>
            } @else {
              @for (fp of view()?.footprints ?? []; track fp.key) {
                <div class="card" role="button" tabindex="0" (click)="open(fp.key)" (keydown.enter)="open(fp.key)">
                  @if (thumbOf(fp); as thumb) { <img class="thumb" [src]="thumb" alt="" /> } @else { <div class="thumb"></div> }
                  <div>
                    <div class="titled" [style.overflow-wrap]="'anywhere'"><img okrImg class="avatar" [src]="avatar(fp.authorAvatar)" alt="" /><h3>{{ fp.title || i18n.untitled() }}</h3>
                      @if (badgeOf(fp); as badge) { <okr-journal-guest-badge [kind]="badge" [text]="badgeText(badge)" /> }</div>
                    <p>{{ facts(fp) }}</p>
                    <p>{{ counts(fp) }}</p>
                  </div>
                </div>
              }
            }
            @if ((view()?.footprints ?? []).length === 0) {
              <p class="center">{{ i18n.guest_empty() }}</p>
            }
            @if (nextPlanned(); as next) { <p class="next">{{ next }}</p> }
            @if (view()?.pages; as pages) {
              @if (pages.length > 0) { <okr-journal-guest-pages [title]="i18n.guest_more_title()" [pages]="pages" (opened)="openPage($event)" /> }
            }
          </div>
      </ng-template>
    </ion-content>
  `,
})
export class JournalGuestPage {
  private readonly guestService = inject(JournalGuestService);
  private readonly appStore = inject(AppStore);
  private readonly route$ = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly toastController = inject(ToastController);
  private readonly modalController = inject(ModalController);
  private readonly alertController = inject(AlertController);
  private readonly googleTiles = inject(GoogleTiles);
  private readonly i18nService = inject(I18nService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly googleKey = inject(ENV).services.gmapKey;
  private readonly flyover = viewChild(JournalFlyover);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly content = viewChild(IonContent);
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  protected readonly i18n = inject(I18nService).translateAll(JOURNAL_I18N_KEYS) as JournalI18n;
  protected readonly commentI18n = inject(I18nService).translateAll(COMMENT_LIST_I18N_KEYS) as CommentListI18n;
  protected readonly openImage = signal<OpenImage | undefined>(undefined);
  protected readonly sending = signal(false);

  public readonly journalKey = input.required<string>();
  public readonly code = input.required<string>();
  /** `?page=<key>`: an internal page of the journal's list (spec 1.243). A query parameter, so the browser's back button works. */
  public readonly page = input<string>();
  /** `?show=album`: all photos of the journey. `?page=` wins, and without photos the overview is shown. */
  public readonly show = input<string>();
  /** `?footprint=<key>`: an open footprint, in the address for the same reason. `?page=` and the album win. */
  public readonly footprint = input<string>();

  private readonly visits = new GuestVisitCycle<GuestJournalView>({
    load: () => this.fetchView(), shown: () => this.view(), show: (view) => this.showView(view), disturbs: (view) => this.disturbs(view),
    send: (action, footprintKey, marks) => this.report(action, footprintKey, marks),
  });
  private device?: { deviceId: string; os: string; browser: string };
  /** The journal is drawn, maybe in a tab nobody looks at yet. */
  private journalShown = false;

  // the base-layer switch: online options only (no downloads), the choice lasts while the page is open
  private readonly google = signal<GoogleTemplates>({});
  private readonly googleSessions = new JournalGoogleSessions(
    this.googleTiles, () => this.i18nService.getActiveLang() || 'de', browserOnline, (google) => this.google.set(google),
  );
  protected readonly mapView = signal<MapView | undefined>(undefined);
  protected readonly chosenBaseId = signal<string | undefined>(undefined); // the guest's pick in the layer sheet
  private readonly baseLayerOptions = computed(() => baseLayerOptions({
    online: true, // everything on this page comes from the network; Google is offered only once a session exists
    google: this.google(), areas: [], usable: new Set(), view: this.mapView()?.bounds, tilesBaseUrl: '',
  }));
  protected readonly baseLayers = computed(() => routeBaseLayers(this.baseLayerOptions(), this.i18n));
  /** The effective choice: the guest's pick when offered, else the default (first Google, else the world map). */
  protected readonly selectedBaseId = computed(() => pickBaseLayer(this.baseLayerOptions(), this.chosenBaseId()));
  private readonly selectedGoogleType = computed(() => this.baseLayerOptions().find((o) => o.id === this.selectedBaseId())?.googleType);
  protected readonly googleAttribution = googleAttributionOf(this.selectedGoogleType, this.mapView, (bbox, zoom, type) => {
    const session = this.googleSessions.session(type);
    const [west, south, east, north] = bbox;
    return session ? this.googleTiles.attribution(session, { west, south, east, north }, zoom) : Promise.resolve('');
  });
  protected readonly view = signal<GuestJournalView | undefined>(undefined);
  protected readonly error = signal('');
  protected readonly selected = computed(() => (this.page() || this.albumOpen() ? undefined : this.view()?.footprints.find((f) => f.key === this.footprint())));
  protected readonly selectedKey = computed(() => this.selected()?.key);
  /** Neither a footprint nor a page nor the album is open: map and list. */
  protected readonly overview = computed(() => !this.selected() && !this.page() && !this.albumOpen());

  // ---------------------------------------------------------------- album and badges
  /** All photos, none when the authors switched the album off. By value: a reload must not draw the grid again. */
  protected readonly photos = computed(() => this.photosOf(this.view()), { equal: sameValue });
  protected readonly albumOpen = computed(() => this.show() === 'album' && !this.page() && this.photos().length > 0);
  protected readonly albumTitle = computed(() => fill(this.i18n.guest_album_open(), { n: this.photos().length }));

  private photosOf(view: GuestJournalView | undefined): GuestAlbumPhoto[] {
    return view?.album ? guestAlbumPhotos(view.footprints.map((f) => ({ title: f.title || this.i18n.untitled(), sections: f.sections }))) : [];
  }

  protected openAlbum(): void {
    this.endFlight();
    void this.router.navigateByUrl(`${this.guestPath()}?show=album`);
  }

  /** The album opens at its top. */
  private watchAlbum(): void {
    effect(() => {
      if (!this.albumOpen()) return;
      untracked(() => void this.content()?.scrollToTop(0));
    });
  }

  /** Another footprint, also by the browser's back and forward: from its top, without the image that was open. */
  private watchFootprint(): void {
    effect(() => {
      if (!this.selectedKey()) return;
      untracked(() => {
        this.openImage.set(undefined);
        void this.content()?.scrollToTop(0);
      });
    });
  }

  /** A page or the album that opens takes the focus to its heading; closed, it gives it back to its button. */
  private watchFocus(): void {
    const focus = new GuestFocus();
    effect(() => {
      const album = this.albumOpen() ? 'album' : '';
      const move = focus.moveTo(!this.view() || this.error() ? undefined : this.page() ? `page:${this.page()}` : album);
      if (!move) return;
      afterNextRender(() => {
        const target = move === 'heading' ? this.host.nativeElement.querySelector<HTMLElement>('.site-header h1') : this.openerOf(move.opener);
        target?.focus({ preventScroll: true });
      }, { injector: this.injector });
    });
  }

  /** The button of the overview for a page or the album; the overview draws them anew, so it is looked up. */
  private openerOf(name: string): HTMLElement | undefined {
    const buttons = (selector: string) => this.host.nativeElement.querySelectorAll<HTMLElement>(`${selector} button`);
    if (name === 'album') return buttons('okr-journal-guest-album-button')[0];
    return buttons('okr-journal-guest-pages')[(this.view()?.pages ?? []).findIndex((p) => name === `page:${p.key}`)];
  }

  /** «Neu» or «Geändert» since the guest's previous visit. */
  protected badgeOf(fp: GuestFootprintView): GuestBadge | undefined {
    return guestBadgeOf(this.visits.changes(), fp.key);
  }

  protected badgeText(badge: GuestBadge): string {
    return badge === 'new' ? this.i18n.guest_badge_new() : this.i18n.guest_badge_changed();
  }

  // ---------------------------------------------------------------- internal pages
  protected readonly pageView = signal<GuestPageView | undefined>(undefined);
  protected readonly pageTitle = computed(() => this.pageView()?.title ?? this.view()?.pages?.find((p) => p.key === this.page())?.title ?? '');
  protected readonly pageLinks = computed<GuestLinkContext>(() => ({
    guestPath: this.guestPath(), pageKeys: [...(this.view()?.pages ?? []).map((p) => p.key), ...(this.pageView()?.pageKeys ?? [])], appOrigins: this.appStore.appLinkOrigins(),
  }), { equal: sameGuestLinks }); // by value: a reload of the view must not draw the open page again
  protected readonly history = new JournalGuestHistory();
  /** Counts the pages asked for: only the answer to the last request counts. */
  private pageRequest = 0;
  protected readonly guestPath = computed(() => `/g/${encodeURIComponent(this.journalKey())}/${encodeURIComponent(this.code())}`);
  private readonly ready = computed(() => !!this.view());

  /** Opens a listed page. */
  protected openPage(pageKey: string): void {
    this.endFlight();
    void this.router.navigateByUrl(`${this.guestPath()}?page=${encodeURIComponent(pageKey)}`);
  }

  /** The page of the address, once the journal is there. */
  private watchPage(): void {
    effect(() => {
      const pageKey = this.page();
      if (!this.ready()) return;
      untracked(() => {
        this.pageView.set(undefined);
        this.pageRequest++;
        if (pageKey) void this.loadPage(pageKey);
      });
    });
  }

  private async loadPage(pageKey: string): Promise<void> {
    const [journalKey, code] = [this.journalKey(), this.code()];
    const request = this.pageRequest;
    const isOpen = () => this.pageRequest === request && this.journalKey() === journalKey && this.code() === code;
    try {
      const page = await this.guestService.page(journalKey, code, pageKey);
      if (!isOpen()) return;
      this.pageView.set(page);
      void this.content()?.scrollToTop(0);
    } catch (error) {
      if (!isOpen()) return;
      if (guestLinkRefused(error)) {
        await this.load(); // shows what a revoked link always shows
        if (this.error() || !isOpen()) return;
      }
      await this.router.navigateByUrl(this.guestPath(), { replaceUrl: true });
      await this.toast(guestPageError(error) === 'gone' ? this.i18n.guest_page_gone() : this.i18n.error_generic());
    }
  }

  /** The footprints before and after the open one, in the order of the list (‹ › in the header). */
  protected readonly neighbours = computed(() => {
    const list = this.view()?.footprints ?? [];
    const i = list.findIndex((f) => f.key === this.selectedKey());
    return { prev: i > 0 ? list[i - 1].key : undefined, next: i >= 0 && i < list.length - 1 ? list[i + 1].key : undefined };
  });

  /** ‹ ›: the previous or next footprint. */
  protected step(footprintKey: string | undefined): void {
    if (footprintKey) this.showFootprint(footprintKey);
  }

  /** An entry of its own in the browser's history: its back button leads to the overview, not out of the guest view. */
  private showFootprint(footprintKey: string): void {
    void this.router.navigateByUrl(`${this.guestPath()}?footprint=${encodeURIComponent(footprintKey)}`);
  }

  /** A link in the text of a footprint. */
  protected followLink(event: MouseEvent): void {
    followGuestLink(event, this.router);
  }

  /**
   * The selected footprint's sections as `okr-journal-section` draws them (spec 1.154 phase 2). Image urls come from the
   * signed photos of the payload by journal key; the first hero leads and carries the footprint's lines (title, place ·
   * day N · date, coordinates, weather), computed from the guest footprint with the author's helpers.
   */
  protected readonly sections = computed(() => {
    const fp = this.selected();
    if (!fp) return [];
    const facts = { ...fp, weather: weatherOf(fp.weather) };
    const view = this.view();
    const startDate = travelStartDate({ startDate: view?.journal.startDate }, view?.footprints ?? []);
    const weather = facts.weather;
    const chipIcon = weather ? { chip: weatherLine(weather), name: weatherCodeToIcon(weather.code), set: WEATHER_ICON_SET } : undefined;
    const byKey = new Map((fp.sections ?? []).map((s) => [s.key, s]));
    // links into the app lead into the guest view or are only text, as on the internal pages
    return guestSectionItems(fp.sections ?? [], '').map((i) => ({ ...i, section: guestSectionLinks(i.section, this.pageLinks()) })).map((item) => {
      const feedback = this.feedbackOf(item.section, byKey.get(item.section.okey));
      const resolved = {
        map: item.section.type === 'map' ? this.mapOf(item.section, fp) : undefined,
        track: item.track ? this.trackOf(item.track) : undefined,
      };
      return item.lead
        ? {
          ...item, ...feedback, ...resolved, section: borderless(filledHero(item.section, facts)), chipIcon, title: '',
          overlayText: footprintOverlayText(facts, startDate, (day) => fill(this.i18n.hero_day(), { day })),
        }
        : {
          ...item, ...feedback, ...resolved, chipIcon: undefined, overlayText: undefined,
          title: item.section.title, section: borderless({ ...item.section, title: '' }),
        };
    });
  });

  /** The texts of the map and track sections. */
  protected readonly mapI18n = computed<JournalSectionMapI18n>(() => ({
    layerSwitch: this.i18n.layer_switch(), noPosition: this.i18n.map_no_position(), trackMissing: this.i18n.track_missing(),
    elevation: { elevation_title: this.i18n.track_elevation_title, elevation_gain: this.i18n.track_elevation_gain, elevation_loss: this.i18n.track_elevation_loss },
  }));

  /**
   * The base layers a guest's section maps offer: the public ones only (no Google: a guest has no Map Tiles session
   * for these sections and downloads nothing). Without a Google option the list is the world map, plus swisstopo in
   * Switzerland (`baseLayerOptions` with online sources only, no areas).
   */
  private publicLayers(bbox: Bbox | undefined): BaseLayerOption[] {
    return guestBaseLayers(bbox);
  }

  /**
   * A map section as a guest sees it (decision 5): centred on the footprint at the section's zoom, the footprint's pin,
   * the route of the payload (`GuestJournalView.route`, published footprints only) when the section shows it. The
   * section's own layer when it is a public one, else the world map. The page recomputes often; `okr-journal-section`
   * compares the data by value.
   */
  private mapOf(model: SectionModel, fp: GuestFootprintView): JournalSectionMap {
    const config = model.properties as unknown as MapConfig;
    const center: [number, number] | undefined = typeof fp.latitude === 'number' && typeof fp.longitude === 'number' ? [fp.latitude, fp.longitude] : undefined;
    const options = this.publicLayers(center ? [center[1], center[0], center[1], center[0]] : undefined);
    const selectedBaseId = guestBaseLayerId(options, config.layer);
    const pins: RoutePin[] = center ? [{ key: fp.key, lat: center[0], lng: center[1], label: fp.title, thumbnailUrl: this.thumbOf(fp) }] : [];
    return {
      center, zoom: config.zoom, pins, route: config.showRoute ? (this.view()?.route ?? []) : [],
      baseLayers: routeBaseLayers(options, this.i18n), selectedBaseId,
    };
  }

  /**
   * A track section as a guest sees it (decision 6): the payload's track (encoded sections, photos with signed urls
   * by image key), and raster, non-Google tiles (R4) from the public layers around the track.
   */
  private trackOf(track: GuestTrackInput): JournalSectionTrack {
    const data = guestTrackData(track, this.i18n.track_untitled(), (n) => fill(this.i18n.image_photo(), { n }));
    const bbox = boundsOf(trackPointsOf(data.track).flatMap((s) => s.points));
    const options = this.publicLayers(bbox);
    const tiles = trackTileSources(options, guestBaseLayerId(options, undefined), true);
    return { ...data, ...(tiles ? { tiles } : {}) };
  }
  protected readonly hasHero = computed(() => this.sections().some((s) => s.lead));

  /**
   * A section's feedback from the payload (spec 1.154 §7): its switches, its own thread, the images of an article or
   * album with their badges, and the image whose comments are open. The phase-4 fields are optional (an older server).
   */
  private feedbackOf(section: SectionModel, guest: GuestSectionView | undefined): {
    feedback: SectionFeedback; thread: FeedbackThread; images: ImageConfig[]; badges: Record<string, string>; image: ImageThread | undefined;
  } {
    const feedback = guest?.feedback ?? NO_FEEDBACK;
    const imageThread = (image: ImageConfig): FeedbackThread => {
      const thread = guest?.images?.[image.label] ?? NO_THREAD;
      return { parentKey: imageParentKey(image), reactions: thread.reactions, comments: this.withAvatars(thread.comments) };
    };
    const sectionKey = section.okey;
    const images = feedback.imageComments || feedback.imageReactions ? sectionImages(section) : [];
    const open = this.openImage();
    const image = open?.sectionKey === sectionKey && images.some((i) => i.label === open.image.label)
      ? { ...imageThread(open.image), title: this.imageName(open.image, open.index) } : undefined;
    return {
      feedback, images, image, badges: imageBadgesOf(images, feedback, imageThread),
      thread: { parentKey: parentKeyOf({ kind: 'section', id: sectionKey }), reactions: guest?.reactions ?? [], comments: this.withAvatars(guest?.comments ?? []) },
    };
  }

  /** A writer's or commenter's round profile photo (1.234): the default person image when the callable sent none. */
  protected avatar(path: string | undefined): string {
    return guestAvatarUrl(path, this.appStore.services.imgixBaseUrl());
  }

  private withAvatars(comments: GuestCommentView[]): JournalCommentItem[] {
    return comments.map((c) => ({ ...c, avatarUrl: this.avatar(c.authorAvatar) }));
  }

  private imageName(image: ImageConfig, index: number): string {
    return imageTitle(image, index, (n) => fill(this.i18n.image_photo(), { n }));
  }

  protected readonly pins = computed<RoutePin[]>(() => (this.view()?.footprints ?? [])
    .filter((f) => typeof f.latitude === 'number' && typeof f.longitude === 'number')
    .map((f) => ({ key: f.key, lat: f.latitude as number, lng: f.longitude as number, label: f.title, thumbnailUrl: this.thumbOf(f) })), { equal: sameValue });
  protected readonly route = computed<[number, number][]>(() => (this.view()?.footprints ?? [])
    .flatMap((f) => (f.sections ?? []).flatMap((b) => b.photos))
    .filter((p) => typeof p.latitude === 'number' && typeof p.longitude === 'number')
    .sort((a, b) => ((a.takenAt ?? '') < (b.takenAt ?? '') ? -1 : 1))
    .map((p) => [p.latitude as number, p.longitude as number] as [number, number]), { equal: sameValue });
  /** The flyover and the plan (1.234): published footprints only (a hidden draft merges into the next stretch). */
  protected readonly model = computed(() => {
    const view = this.view();
    return view ? guestPageModel(view, (f) => this.thumbOf(f), transportLabelsOf(this.i18n)) : undefined;
  });
  private readonly points = computed(() => (this.view()?.footprints ?? []).flatMap((f) => (f.sections ?? []).flatMap((b) => b.photos))
    .filter((p) => typeof p.latitude === 'number' && typeof p.longitude === 'number')
    .map((p): FlyPoint => ({ lat: p.latitude as number, lng: p.longitude as number, at: p.takenAt ?? '' })));
  /** The flight: footprints, then the plan ahead; the plan alone before the first footprint. */
  protected readonly timeline = computed(() => {
    const model = this.model();
    return model ? flyoverTimeline(model.stops, this.points(), model.planAhead) : undefined;
  });
  /** The flyover's base layers (raster only), the guest's pick on the list map first. */
  protected readonly flyLayers = computed(() => {
    const timeline = this.timeline();
    return timeline ? routeBaseLayers(flyoverLayers(guestBaseLayers(flyoverBounds(timeline)), this.chosenBaseId()), this.i18n) : [];
  });
  protected readonly flyLayerId = signal<string | undefined>(undefined);
  /** «Eisberge» (spec 2.122): off until the guest switches it on; then the journal tenant's icebergs, loaded once. */
  protected readonly icebergsOn = signal(false);
  private readonly icebergs = signal<Iceberg[] | undefined>(undefined);
  private readonly shownIcebergs = computed(() => (this.icebergsOn() ? this.icebergs() ?? [] : []));
  protected readonly flyMarkers = computed<FlyoverMarker[]>(() => this.shownIcebergs().map((i) => ({ key: i.key, lat: i.lat, lng: i.lng, label: i.name })));
  protected readonly overlays = computed<RouteOverlay[]>(() => [{
    id: 'icebergs', label: this.i18n.layer_icebergs(), on: this.icebergsOn(), attribution: USNIC_ICEBERGS_ATTRIBUTION,
    markers: this.shownIcebergs().map((i) => ({ key: i.key, lat: i.lat, lng: i.lng, label: i.name })),
  }]);
  /** The planned stop a guest tapped on the map: place, dates, transport, note. */
  protected readonly planStopKey = signal<string | undefined>(undefined);
  protected readonly planStop = computed(() => this.model()?.plan.stops.find((s) => s.key === this.planStopKey()));
  protected readonly layerPanel = signal(false);
  /** The guest's layout (1.234), kept per person in this browser; read once the view names the guest. */
  protected readonly layout = signal<GuestLayout>('full');
  private layoutRead = false;
  /** The map opened on the whole screen with its expand button, from another layout; ✕ goes back. Not stored. */
  protected readonly expanded = signal(false);
  protected readonly shownLayout = computed<GuestLayout>(() => (this.expanded() ? 'full' : this.layout()));
  /** What the flyover shows, told once the layout transition is over: the current position in the top row, else the trip. */
  protected readonly flyMode = signal<FlyoverMode>('full');
  /** The map's size [width, height] in px while the layout changes: one size, so MapLibre does not redraw every frame. */
  protected readonly frozen = signal<[number, number] | undefined>(undefined);
  /** The flight is over (played out or interrupted): no replay when the page comes back from a footprint. */
  protected readonly flown = signal(false);
  protected readonly replayRun = signal(0);
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private shrinkTimer?: ReturnType<typeof setTimeout>;
  /** The guest picked a layout on this visit: the end of the flight does not change it. */
  private layoutChosen = false;
  protected readonly listView = signal<GuestListView>(guestListViewOf(guestStorage()?.getItem(GUEST_LIST_VIEW_KEY)));
  protected readonly focus = computed<[number, number] | undefined>(() => {
    const current = this.model()?.current;
    return current ? [current.lng, current.lat] : undefined;
  }, { equal: sameValue }); // the map moves to a new focus
  private readonly startDate = computed(() => travelStartDate({ startDate: this.view()?.journal.startDate }, this.view()?.footprints ?? []));
  /** «jetzt: <Ort> · Tag N» on the banner. */
  protected readonly nowLabel = computed(() => {
    const current = this.model()?.current;
    if (!current) return '';
    const day = travelDay(current.date, this.startDate());
    return day > 0 ? fill(this.i18n.guest_now(), { place: current.label, day }) : fill(this.i18n.guest_now_place(), { place: current.label });
  });
  /** «Ganze Reise · n Footprints · m geplant» on the free map. */
  protected readonly wholeTrip = computed(() => fill(this.i18n.guest_whole_trip(), {
    count: this.view()?.footprints.length ?? 0, planned: this.model()?.plan.stops.length ?? 0,
  }));
  /** «Geplant als Nächstes: <Ort> · ab <Datum>» after the list. */
  protected readonly nextPlanned = computed(() => {
    const next = this.model()?.next;
    return next ? fill(this.i18n.guest_next_planned(), { place: next.placeName, date: dayMonth(next.startDate) }) : '';
  });
  /** 3D (Google): online, a Google key and a footprint with a position. */
  protected readonly hasMap3d = computed(() => browserOnline() && !!this.googleKey && (this.model()?.stops.length ?? 0) > 0);
  /** Tage, km, Footprints, Fotos above the footprints, as on the author's overview. */
  protected readonly stats = computed(() => {
    const footprints = this.view()?.footprints ?? [];
    return footprints.length > 0 ? guestStats(footprints) : undefined;
  });
  protected readonly hello = computed(() => fill(this.i18n.guest_hello(), { name: this.view()?.me.name ?? '' }));

  public constructor() {
    registerBundledIcons(JOURNAL_ICONS); // hero and section icons without the icon database (guests are not signed in)
    effect(() => {
      const journalKey = this.journalKey();
      const code = this.code();
      untracked(() => void this.start(journalKey, code));
    });
    this.reportVisits();
    this.watchPage();
    this.watchAlbum();
    this.watchFootprint();
    this.watchFocus();
    this.watchReader();
    this.watchFlight();
    this.watchGoogle();
    this.destroyRef.onDestroy(() => clearTimeout(this.shrinkTimer));
  }

  /** The first visit once the journal is on a visible screen, then every opened footprint. */
  private reportVisits(): void {
    const first = effect(() => {
      if (!this.view()) return;
      first.destroy();
      afterNextRender(() => {
        this.journalShown = true;
        if (document.visibilityState === 'visible') this.visits.begin(true); // in a background tab nobody has seen the journal yet
      }, { injector: this.injector });
    });
    effect(() => {
      const footprintKey = this.selectedKey();
      if (footprintKey && this.visits.begun()) untracked(() => this.visits.open(footprintKey));
    });
  }

  // async, so that a browser without `crypto.randomUUID` ends in a dropped report and not in an error of the page
  private async report(action: 'visit' | 'open', footprintKey?: string, marks?: Record<string, string>): Promise<GuestChangesView> {
    this.device ??= { deviceId: guestBrowserId(guestStorage()), ...guestDeviceOf(navigator.userAgent, navigator.maxTouchPoints) };
    return this.guestService.report(this.journalKey(), this.code(), action, this.device, footprintKey, marks);
  }

  /** The guest closed a footprint, or opened or closed the album or a page: a reload that had to wait can take place. */
  private watchReader(): void {
    effect(() => {
      void [this.selectedKey(), this.albumOpen(), this.page()];
      untracked(() => this.visits.catchUp());
    });
  }

  /**
   * The flyover draws stops, route and plan once: when a reload changed them, a new one shows the whole trip, without
   * flying again. A flight that is on plays to its end first.
   */
  private watchFlight(): void {
    let flyover: JournalFlyover | undefined;
    let drawn: { timeline?: FlyTimeline; plan?: FlyoverPlan } = {};
    effect(() => {
      const current = this.flyover();
      const flight = { timeline: this.timeline(), plan: this.model()?.plan };
      const flown = this.flown();
      if (!current) return;
      if (current !== flyover) {
        flyover = current;
        drawn = flight;
      } else if (flown && !sameFlight(drawn, flight)) {
        drawn = flight;
        untracked(() => this.replayRun.update((n) => n + 1));
      }
    });
  }

  /** The first Google proof, then: dropped offline, proven again when the browser is back online or the page visible. */
  private watchGoogle(): void {
    this.googleSessions.refresh();
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const online = (): void => this.googleSessions.refresh(true);
    const offline = (): void => this.googleSessions.drop();
    const visible = (): void => {
      if (document.visibilityState !== 'visible') return;
      this.googleSessions.refresh(true);
      if (this.journalShown) this.visits.resume();
    };
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visible);
    this.destroyRef.onDestroy(() => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visible);
    });
  }

  /** Google refused tiles (expired session, design §1): one new session, at most every 5 minutes per type. */
  protected renewGoogle(type: GoogleMapType): void {
    this.googleSessions.renew(type);
  }

  private async start(journalKey: string, code: string): Promise<void> {
    if (this.route$.snapshot.queryParamMap.get('mute') === '1') {
      await this.guestService.act(journalKey, code, 'mute').then(() => this.toast(this.i18n.guest_muted()), () => undefined);
    }
    await this.load();
  }

  /** Loads the view; when that fails, the page says so. */
  private async load(): Promise<void> {
    const address = this.guestPath();
    try {
      await this.visits.load();
    } catch (error) {
      if (this.guestPath() !== address) return;
      const { code } = guestErrorOf(error);
      this.error.set(code === 'permission-denied' || code === 'not-found' || code === 'invalid-argument' ? this.i18n.guest_link_invalid() : this.i18n.error_generic());
    }
  }

  /** The scrolled element of the page, read before a new view is drawn. */
  private scroller?: HTMLElement;

  private async fetchView(): Promise<GuestJournalView> {
    const address = this.guestPath();
    const view = await this.guestService.view(this.journalKey(), this.code());
    if (this.view()) this.scroller = this.stage()?.nativeElement.querySelector<HTMLElement>('.wrap') ?? await this.content()?.getScrollElement();
    if (this.guestPath() !== address) throw new Error('the page shows another journal by now');
    return view;
  }

  private showView(view: GuestJournalView): void {
    this.readLayout(view.me.personKey);
    this.keepPlace(this.scroller);
    this.view.set(view);
    this.error.set('');
  }

  /**
   * Whether a new view would take something from under the reader's eyes: an open footprint (a comment being typed, a
   * clip playing), photos that move in the open album, the map of the overview coming or going. Photos without a valid
   * address are worse than photos that move.
   */
  private disturbs(view: GuestJournalView): boolean {
    if (this.selected()) return true;
    if (this.albumOpen()) return !sameGuestPhotos(this.photos(), this.photosOf(view)) && !guestUrlsExpired(this.photos().map((p) => p.thumb), Date.now());
    if (!this.overview()) return false;
    const model = guestPageModel(view, () => undefined, transportLabelsOf(this.i18n));
    return !!flyoverTimeline(model.stops, [], model.planAhead) !== !!this.timeline();
  }

  /** The footprint at the top of the scrolled list stays where it is when others come in above it. */
  private keepPlace(scroller: HTMLElement | undefined): void {
    if (!scroller || !this.overview() || scroller.scrollTop === 0) return;
    const top = scroller.getBoundingClientRect().top;
    const cards = [...this.host.nativeElement.querySelectorAll<HTMLElement>('.card, .photo-card')];
    const card = cards.find((c) => c.getBoundingClientRect().bottom > top) ?? cards.at(-1);
    if (!card) return;
    const before = card.getBoundingClientRect().top;
    scroller.style.overflowAnchor = 'none'; // or the browser would correct it a second time
    afterNextRender(() => {
      if (card.isConnected) scroller.scrollTop += card.getBoundingClientRect().top - before;
      scroller.style.overflowAnchor = '';
    }, { injector: this.injector });
  }

  protected open(footprintKey: string): void {
    this.endFlight();
    // the pin of a footprint that was removed while the flight was on
    if (this.view()?.footprints.some((f) => f.key === footprintKey)) this.showFootprint(footprintKey);
  }

  /** Something opened during the flight ends it; back on the overview the new flyover shows the whole trip instead of flying again. */
  private endFlight(): void {
    this.flyover()?.interrupt();
    this.flightEnded();
  }

  protected flightEnded(): void {
    this.flown.set(true);
    if (this.layoutChosen || this.shrinkTimer !== undefined) return;
    // the flight ends with a zoom out to the whole trip: the map shrinks after it
    this.shrinkTimer = setTimeout(() => this.shrinkMap(), reducedMotion() ? 0 : CLOSING_MS);
  }

  /** On a phone the full map hides that there is more below: after the first flight it becomes the top row. Not stored. */
  private shrinkMap(): void {
    if (this.layoutChosen || this.layout() !== 'full' || matchMedia(COLUMNS_QUERY).matches) return;
    this.changeLayout(() => this.layout.set('top'));
  }

  /** The guest's stored layout, once per page (a reload after a comment keeps the layout the guest has now). */
  private readLayout(personKey: string): void {
    if (this.layoutRead) return;
    this.layoutRead = true;
    const layout = guestLayoutOf(guestStorage()?.getItem(guestLayoutKey(personKey)));
    this.layout.set(layout);
    this.flyMode.set(layout === 'top' ? 'banner' : 'full');
  }

  /** The layout button: straight to the next layout, stored for this guest. */
  protected nextLayout(): void {
    const columns = typeof matchMedia !== 'function' || matchMedia(COLUMNS_QUERY).matches;
    this.chooseLayout(nextGuestLayout(this.layout(), columns));
  }

  private chooseLayout(layout: GuestLayout): void {
    this.layoutChosen = true;
    this.changeLayout(() => this.layout.set(layout));
    const personKey = this.view()?.me.personKey;
    try {
      if (personKey) guestStorage()?.setItem(guestLayoutKey(personKey), layout);
    } catch {
      // private mode or a full storage: the choice lasts while the page is open
    }
  }

  /** The expand button: the map on the whole screen, the flight ends. */
  protected openFull(): void {
    this.flyover()?.interrupt();
    this.changeLayout(() => this.expanded.set(true));
  }

  /** ✕ on the expanded map: back to the guest's layout. */
  protected closeFull(): void {
    this.changeLayout(() => this.expanded.set(false));
  }

  /** The collapse button on the full map: back to the layout it was expanded from, else to the top row. */
  protected collapse(): void {
    if (this.expanded()) this.closeFull();
    else this.chooseLayout('top');
  }

  protected replay(): void {
    this.flown.set(false);
    this.planStopKey.set(undefined);
    this.replayRun.update((n) => n + 1); // a new flyover: the flight starts over
  }

  /**
   * A layout change: the map is held at the size of the whole stage, centred, while the areas move (the flight clips
   * it), then takes its new size once — the transition's end, or the timer when none runs (between rows and columns).
   */
  private changeLayout(change: () => void): void {
    const stage = this.stage()?.nativeElement;
    this.layerPanel.set(false);
    if (stage && !reducedMotion()) this.frozen.set([stage.clientWidth, stage.clientHeight]);
    change();
    clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => this.settle(), reducedMotion() ? 0 : RESIZE_MS + 50);
  }

  protected resized(event: TransitionEvent): void {
    if (!event.propertyName.startsWith('grid-template') || event.target !== event.currentTarget) return;
    clearTimeout(this.resizeTimer);
    this.settle();
  }

  private settle(): void {
    this.frozen.set(undefined);
    const shown = this.shownLayout();
    // a narrow screen shows the column layouts as the top row (CSS): the map then shows the current position too
    const top = shown === 'top' || (shown !== 'full' && typeof matchMedia === 'function' && !matchMedia(COLUMNS_QUERY).matches);
    this.flyMode.set(top ? 'banner' : 'full');
    this.flyover()?.resize();
  }

  /** Switches the iceberg layer; the first switch loads the icebergs (a toast when that fails, the layer stays off). */
  protected async toggleIcebergs(): Promise<void> {
    this.layerPanel.set(false);
    const on = !this.icebergsOn();
    this.icebergsOn.set(on);
    if (!on || this.icebergs()) return;
    try {
      this.icebergs.set((await this.guestService.icebergs(this.journalKey(), this.code())).icebergs);
    } catch (error) {
      console.warn('JournalGuestPage.toggleIcebergs', error);
      this.icebergsOn.set(false);
      await this.toast(this.i18n.error_generic());
    }
  }

  /** An iceberg was tapped: its data, picture and track. */
  protected openIceberg(key: string): Promise<void> {
    const iceberg = this.icebergs()?.find((i) => i.key === key);
    return iceberg ? openJournalIceberg(this.modalController, iceberg, this.baseLayers()) : Promise.resolve();
  }

  protected chooseFlyLayer(id: string): void {
    this.flyLayerId.set(id);
    this.layerPanel.set(false);
  }

  protected openMap3d(): Promise<void> {
    this.layerPanel.set(false);
    const model = this.model();
    if (!model) return Promise.resolve();
    const untitled = this.i18n.untitled();
    // a guest is not signed in: the ground heights need a sign-in, so the 3D view starts without them
    return openJournalMap3d(this.modalController, { heights: async (points) => ({ alts: points.map(() => null), attribution: { provider: '', url: '' } }) }, {
      stops: model.stops.map(({ key, lat, lng, title }) => ({ key, lat, lng, title: title || untitled })), path: map3dPath(model.stops, this.points()),
      apiKey: this.googleKey, language: this.i18nService.getActiveLang() || 'de', i18n: this.i18n,
    });
  }

  protected setListView(view: GuestListView): void {
    this.listView.set(view);
    try {
      guestStorage()?.setItem(GUEST_LIST_VIEW_KEY, view);
    } catch {
      // private mode or a full storage: the choice lasts while the page is open
    }
  }

  /** Arrow keys move between «Liste» and «Karten» (a radio group). */
  protected toggleKey(event: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const next: GuestListView = this.listView() === 'list' ? 'cards' : 'list';
    this.setListView(next);
    const group = event.currentTarget as HTMLElement;
    (group.querySelector(`[aria-checked='true']`) as HTMLElement | null)?.focus();
    setTimeout(() => (group.querySelector(`[aria-checked='true']`) as HTMLElement | null)?.focus());
  }

  /** «Tag N · dd.MM.» on a card's photo. */
  protected dayChip(fp: GuestFootprintView): string {
    const day = travelDay(fp.date, this.startDate());
    return [day > 0 ? fill(this.i18n.hero_day(), { day }) : '', dayMonth(fp.date)].filter((x) => x).join(' · ');
  }

  /** How the travellers got there («Unterwegs mit»), as an icon before the card's facts; '' without one. */
  protected transportIcon(fp: GuestFootprintView): string {
    return transportIconOf(fp.transport);
  }

  /** Place · weather · transport on a card. */
  protected cardFacts(fp: GuestFootprintView): string {
    const transport = fp.transport ? transportLabelsOf(this.i18n)[fp.transport] : '';
    return [fp.placeName, weatherLine(weatherOf(fp.weather)), transport].filter((x) => x).join(' · ');
  }

  protected thumbOf(fp: GuestFootprintView): string | undefined {
    return (fp.sections ?? []).flatMap((b) => b.photos)[0]?.thumb;
  }

  protected facts(fp: GuestFootprintView): string {
    const date = /^\d{8}$/.test(fp.date) ? `${fp.date.slice(6, 8)}.${fp.date.slice(4, 6)}.${fp.date.slice(0, 4)}` : '';
    return [date, fp.time, fp.placeName, weatherLine(weatherOf(fp.weather)), sunTimesLine(weatherOf(fp.weather))].filter((x) => x).join(' · ');
  }

  /** «❤ n  💬 n» on a footprint's card: every reaction and comment of its sections and images. */
  protected counts(fp: GuestFootprintView): string {
    const threads = (fp.sections ?? []).flatMap((s): GuestFeedbackView[] =>
      [{ reactions: s.reactions ?? [], comments: s.comments ?? [] }, ...Object.values(s.images ?? {})]);
    const reactions = threads.reduce((sum, t) => sum + t.reactions.reduce((n, r) => n + r.count, 0), 0);
    const comments = threads.reduce((sum, t) => sum + t.comments.length, 0);
    return [reactions > 0 ? `♥ ${reactions}` : '', comments > 0 ? `💬 ${comments}` : ''].filter((x) => x).join('  ');
  }

  /** `mine` comes from the server: the guest's own reactions and comments (they delete only their own, plan 8). */
  protected async react(reaction: FeedbackReaction): Promise<void> {
    await this.act(reaction.active ? 'react' : 'unreact', { parentKey: reaction.parentKey, emoji: reaction.emoji });
  }

  protected async comment(comment: FeedbackText): Promise<void> {
    this.sending.set(true);
    let sent = false;
    try {
      sent = await this.act('comment', { parentKey: comment.parentKey, text: comment.text });
    } finally {
      this.sending.set(false);
      comment.done(sent); // a failed send keeps the guest's text in the composer
    }
  }

  protected async deleteComment(commentKey: string): Promise<void> {
    await this.act('deleteComment', { commentKey });
  }

  /** A tap on an image of an article or album: its sheet (spec 1.154 §7). */
  protected async tapImage(item: { section: { okey: string }; feedback: SectionFeedback; images: ImageConfig[] }, image: ImageConfig): Promise<void> {
    const index = Math.max(0, item.images.findIndex((i) => i.label === image.label));
    const view = this.selected()?.sections?.find((s) => s.key === item.section.okey);
    const thread: FeedbackThread = { parentKey: imageParentKey(image), ...(view?.images?.[image.label] ?? NO_THREAD) };
    const choice = await openImageSheet(this.modalController, this.toastController, this.i18n, { image, index, feedback: item.feedback, thread, canWrite: true });
    if (choice?.kind === 'react') return this.react(toggledReaction(thread.parentKey, thread.reactions, choice.emoji));
    switch (choice?.id) {
      case IMAGE_ACTION.comment:
      case IMAGE_ACTION.comments: return this.openImage.set({ sectionKey: item.section.okey, image, index });
      case IMAGE_ACTION.slider: return showImageSlider(this.modalController, item.images, { ...IMAGE_STYLE_SHAPE }, index);
    }
  }

  protected async settings(): Promise<void> {
    const me = this.view()?.me;
    if (!me) return;
    await openJournalGuestSettings(this.modalController, {
      notify: me.channel === 'email' && !me.muted, save: (on) => this.setNotify(on), invite: () => this.invite(), leave: () => this.leave(),
    });
  }

  /** The guest names another person, who gets a link of their own by email. The link itself never comes back to this guest. */
  private async invite(): Promise<void> {
    const modal = await this.modalController.create({ component: JournalGuestNameModal, componentProps: { title: this.i18n.guest_invite() } });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<JournalGuestName>();
    if (role !== 'confirm' || !data) return;
    try {
      await this.guestService.inviteByGuest(this.journalKey(), this.code(), data);
      await this.toast(fill(this.i18n.guest_invite_sent(), { name: data.firstName }));
    } catch (error) {
      const { code, message } = guestErrorOf(error);
      await this.toast(message === 'invite-limit' ? this.i18n.guest_invite_limit()
        : code === 'failed-precondition' ? this.i18n.guest_invite_refused() : this.i18n.error_generic());
    }
  }

  /** Ends the guest's own access after a question; the authors can let them in again. Whether the guest has left. */
  private async leave(): Promise<boolean> {
    if (!(await confirm(this.alertController, this.i18n.guest_leave_confirm(), this.i18n.guest_leave(), this.i18n.cancel(), true))) return false;
    try {
      await this.guestService.act(this.journalKey(), this.code(), 'leave');
    } catch {
      await this.toast(this.i18n.error_generic());
      return false;
    }
    this.view.set(undefined);
    this.error.set(this.i18n.guest_left());
    return true;
  }

  /** Off mutes this journal only; on also brings back the email channel when the guest had none. */
  private async setNotify(on: boolean): Promise<boolean> {
    const me = this.view()?.me;
    const saved = on
      ? (me?.channel === 'email' || await this.act('settings', { channel: 'email' })) && await this.act('unmute')
      : await this.act('mute');
    if (saved) await this.toast(on ? this.i18n.guest_unmuted() : this.i18n.guest_muted());
    return saved;
  }

  private async act(action: Parameters<JournalGuestService['act']>[2], extra: Parameters<JournalGuestService['act']>[3] = {}): Promise<boolean> {
    try {
      await this.guestService.act(this.journalKey(), this.code(), action, extra);
    } catch {
      await this.toast(this.i18n.error_generic());
      return false;
    }
    await this.load(); // never throws; a failed refresh does not make the comment unsent
    return true;
  }

  private async toast(message: string): Promise<void> {
    const toast = await this.toastController.create({ message, duration: 2500, position: 'bottom' });
    await toast.present();
  }
}
