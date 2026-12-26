import { Component, computed, DestroyRef, effect, inject, Injector, input, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import {
  IonBackButton, IonButton, IonButtons, IonCard, IonCardContent, IonContent, IonHeader, IonIcon, IonTitle, IonToolbar,
  ModalController, PopoverController, ToastController,
} from '@ionic/angular';

import { MenuService } from '@okr/cms-menu-data-access';
import { TerrainElevationService } from '@okr/mobility-tracker-data-access';
import { ENV } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { AppNavigationService, navigateByUrl } from '@okr/shared-util-angular';
import { googleAttributionOf, MapView, RouteLegIcon, RouteMap, RouteOverlay, RoutePin, RoutePlanStop } from '@okr/shared-ui';
import { FootprintEditModal, JournalPlanEditModal, openJournalIceberg } from '@okr/travel-journal-ui';
import { GeocodingService } from '@okr/subject-address-data-access';
import type { PlannedStop } from '@okr/shared-models';
import {
  FootprintFormModel, flyoverBounds, flyoverInputOf, flyoverTimeline, footprintChips, journalMapData, journalOverviewMenu, map3dPath, JournalWriteSlow, newFootprintFormModel, plannedStopChoices, plannedStopStates, planRouteParts, planStopDetail, routeLengthKm, transportLabelsOf, legIconsOf, linkedPlaces, transportIconOf, FlyStop, iconImageSrc,
  isVideoImage, USNIC_ICEBERGS_ATTRIBUTION, sectionImageKeys, GuestLayout, guestLayoutOf, journalLayoutKey, nextGuestLayout,
} from '@okr/travel-journal-util';
import { Browser } from '@capacitor/browser';

import { routeBaseLayers } from './journal-base-layers';
import { editJournal } from './journal-edit-open';
import { JournalGuestsSheet } from './journal-guests';
import { openPeopleModal } from './journal-people.modal';
import { JournalFileUrlService } from './journal-file-url.service';
import { continueWhenSlow, showJournalError } from './journal-errors';
import { openJournalFlyover } from './journal-flyover-open';
import { openJournalInfo } from './journal-info';
import { openJournalMap3d } from './journal-map3d-open';
import { openJournalMenu } from './journal-menu-open';
import { openOfflineMapsModal } from './journal-offline-maps.modal';
import { pickTiles } from './journal-position-open';
import { openPhotoBookModal } from './journal-photo-book.modal';
import { journalLineParts, openPhotoSyncModal } from './journal-photo-sync.modal';
import { convertDateFormatToString, DateFormat, fill, getSvgIconUrl, registerBundledIcons } from '@okr/shared-util-core';
import { JOURNAL_ICONS } from './journal-icons';
import { JournalStore } from './journal.store';

/** Room for the footprints in a column beside the map (1.234: the guest page's layouts); narrower, a column layout shows as the top row. */
const COLUMNS_QUERY = '(min-width: 701px)';

function layoutStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined; // a browser that refuses storage: the layout is not kept
  }
}

/**
 * The journal overview (spec 1.113 §9.1): stat cards, the route map with photo pins and the footprint cards, in the
 * guest page's four layouts (1.234): the map alone, the map as a top row (a third), the footprints in a right or a
 * left column. The layout button steps through them; the choice is kept on this device for the author.
 */
@Component({
  selector: 'okr-journal-overview-page',
  imports: [IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, IonButton, IonCard, IonCardContent, IonIcon, SvgIconPipe, RouteMap],
  styles: [`
    .layout { display: grid; height: 100%; grid-template-areas: 'map' 'side'; grid-template-columns: 1fr; grid-template-rows: 1fr 0fr; }
    .layout.layout-top { grid-template-rows: 1fr 2fr; }
    .layout.layout-right { grid-template-areas: 'map side'; grid-template-columns: 3fr 2fr; grid-template-rows: 1fr; }
    .layout.layout-left { grid-template-areas: 'side map'; grid-template-columns: 2fr 3fr; grid-template-rows: 1fr; }
    .map { grid-area: map; position: relative; min-width: 0; min-height: 0; }
    .side { grid-area: side; min-width: 0; min-height: 0; overflow-y: auto; padding: 12px; }
    .layout-full .side { display: none; }
    .layout-top .side { border-top: 1px solid var(--ion-color-light); }
    .layout-right .side { border-left: 1px solid var(--ion-color-light); }
    .layout-left .side { border-right: 1px solid var(--ion-color-light); }
    .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 8px; }
    .stat { text-align: center; padding: 6px 2px; border-radius: 8px; background: var(--ion-color-light); }
    .stat b { display: block; font-size: 1.2rem; }
    .stat span { font-size: 0.75rem; color: var(--ion-color-medium); }
    .card { display: flex; gap: 10px; align-items: center; margin: 6px 0; cursor: pointer; }
    .card.selected { outline: 2px solid var(--ion-color-tertiary); }
    .thumb { width: 64px; height: 64px; border-radius: 8px; object-fit: cover; background: var(--ion-color-light); flex: none; }
    .card h3 { margin: 0 0 2px; font-size: 1rem; }
    .card p { margin: 0; font-size: 0.8rem; color: var(--ion-color-medium); }
    .card p ion-icon.transport { font-size: 0.95rem; vertical-align: -0.15em; margin-right: 4px; }
    /* explicit colours on both sides: an inherited text colour turned the badge white on the iPad (dark mode) */
    .badge { font-size: 0.7rem; padding: 1px 6px; border-radius: 8px; background: var(--ion-color-medium); color: var(--ion-color-medium-contrast); }
    .badge.published { background: var(--ion-color-success); color: var(--ion-color-success-contrast); }
    .badge.check { background: var(--ion-color-warning); color: var(--ion-color-warning-contrast); margin-left: 4px; }
    .empty { color: var(--ion-color-medium); padding: 12px 4px; }
    .safety { font-size: 0.75rem; color: var(--ion-color-medium); }
    .safety.local::before { content: ''; display: inline-block; width: 8px; height: 8px; margin-right: 4px; border-radius: 50%;
      background: var(--ion-color-warning); }
    .journal-line { margin: 0 4px 8px; cursor: pointer; }
    .journal-line.server { color: var(--ion-color-success); }
    .mark { display: block; margin-top: 2px; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-back-button defaultHref="/journal" /></ion-buttons>
        <ion-title>{{ journal()?.title || store.i18n.untitled() }}</ion-title>
        <ion-buttons slot="end">
          <ion-button (click)="nextLayout()" [attr.aria-label]="store.i18n.guest_layout()" [title]="store.i18n.guest_layout()"><ion-icon slot="icon-only" src="{{ 'layout' | svgIcon }}" /></ion-button>
          @if (store.canWrite()) {
            <!-- shown offline too: a tap then says that the guest view needs the internet -->
            <ion-button (click)="openGuestPage()" [disabled]="openingGuestPage()" [attr.aria-label]="store.i18n.guest_page_open()" [title]="store.i18n.guest_page_open()"><ion-icon slot="icon-only" src="{{ 'globe' | svgIcon }}" /></ion-button>
          }
          <ion-button (click)="info()" [attr.aria-label]="store.i18n.info()"><ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" /></ion-button>
          @if (menuItems().length > 0) {
            <ion-button (click)="menu($event)" [attr.aria-label]="store.i18n.menu_open()"><ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" /></ion-button>
          }
        </ion-buttons>
      </ion-toolbar>
    </ion-header>
    <ion-content [scrollY]="false">
      <div [class]="'layout layout-' + shownLayout()">
        <div class="map">
          <okr-route-map [route]="map().route" [pins]="pins()" [selectedKey]="selectedKey()" [places]="places()"
            [baseLayers]="baseLayers()" [selectedBaseId]="selectedBaseId()" (selectedBaseIdChange)="selectBaseLayer($event)"
            [layerSwitchLabel]="store.i18n.layer_switch()" [googleAttribution]="googleAttribution()"
            [overlays]="overlays()" (overlayToggled)="store.toggleIcebergs()" (markerClicked)="openIceberg($event)"
            [planBehind]="planMap().behind" [planAhead]="planMap().ahead" [planStops]="planMap().stops" [legIcons]="legIcons()"
            (pinClicked)="openFootprint($event)" (placeClicked)="openPlace($event)" (viewChanged)="view.set($event)" (googleTileError)="store.renewGoogle($event)" />
        </div>
        <div class="side">
          @if (journalLine(); as line) {
            <p class="safety journal-line" [class.local]="store.journalSafety() === 'local'" [class.server]="store.journalSafety() === 'server'"
              (click)="openSync()">{{ line }}</p>
          }
          <div class="stats">
            <div class="stat"><b>{{ days() }}</b><span>{{ store.i18n.stats_days() }}</span></div>
            <div class="stat"><b>{{ km() }}</b><span>{{ store.i18n.stats_km() }}</span></div>
            <div class="stat"><b>{{ footprints().length }}</b><span>{{ store.i18n.stats_footprints() }}</span></div>
            <div class="stat"><b>{{ photoCount() }}</b><span>{{ store.i18n.stats_photos() }}</span></div>
          </div>
          @for (card of cards(); track card.key) {
            <ion-card class="card" [class.selected]="card.key === selectedKey()" (click)="openFootprint(card.key)">
              <ion-card-content class="card">
                @if (card.thumbnail) { <img class="thumb" [src]="card.thumbnail" alt="" /> } @else { <div class="thumb"></div> }
                <div>
                  <h3>{{ card.title || store.i18n.untitled() }}</h3>
                  <p>@if (card.transportIcon) {<ion-icon class="transport" src="{{ card.transportIcon | svgIcon }}" [attr.aria-label]="card.transportLabel" />}{{ card.facts }}</p>
                  <span class="badge" [class.published]="card.published">{{ card.published ? store.i18n.story_published() : store.i18n.story_draft() }}</span>
                  @if (card.check) { <span class="badge check">{{ store.i18n.footprint_check() }}</span> }
                  @if (card.safety === 'local') {
                    <span class="safety mark local">{{ store.i18n.safety_local() }}</span>
                  } @else if (card.safety === 'peer') {
                    <span class="safety mark">{{ store.i18n.safety_peer() }}</span>
                  }
                  @if (card.clipWaiting) { <span class="safety mark">{{ store.i18n.safety_video_waiting() }}</span> }
                </div>
              </ion-card-content>
            </ion-card>
          } @empty {
            <p class="empty">{{ store.i18n.footprints_empty() }}</p>
          }
        </div>
      </div>
    </ion-content>
  `,
})
export class JournalOverviewPage {
  protected readonly store = inject(JournalStore);
  private readonly injector = inject(Injector);
  private readonly fileUrl = inject(JournalFileUrlService);
  private readonly router = inject(Router);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly modalController = inject(ModalController);
  private readonly geocodeService = inject(GeocodingService);
  private readonly toastController = inject(ToastController);
  private readonly popoverController = inject(PopoverController);
  private readonly guestsSheet = inject(JournalGuestsSheet);
  private readonly terrain = inject(TerrainElevationService);
  private readonly i18nService = inject(I18nService);
  private readonly googleKey = inject(ENV).services.gmapKey;
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;

  public readonly journalKey = input.required<string>();

  protected readonly selectedKey = signal<string | undefined>(undefined);
  protected readonly view = signal<MapView | undefined>(undefined);
  // the base-layer switch (phase 4 design §2): offered options in the current view, the effective choice, Google copyright
  private readonly baseLayerOptions = computed(() => this.store.baseLayerOptionsFor(this.journalKey(), this.view()?.bounds));
  protected readonly baseLayers = computed(() => routeBaseLayers(this.baseLayerOptions(), this.store.i18n));
  protected readonly selectedBaseId = computed(() => this.store.selectedBaseLayerFor(this.journalKey(), this.view()?.bounds));
  private readonly selectedGoogleType = computed(() => this.baseLayerOptions().find((o) => o.id === this.selectedBaseId())?.googleType);
  protected readonly googleAttribution = googleAttributionOf(this.selectedGoogleType, this.view,
    (bbox, zoom, type) => this.store.googleAttribution(bbox, zoom, type));
  /** The menu's page urls by row name: a landing site with a page of its own opens it. The list is the main menu's, offline too. */
  private readonly menuRows = toSignal(inject(MenuService).list(), { initialValue: [] });
  private readonly menuUrls = computed(() => new Map(this.menuRows().filter((m) => m.action === 'navigate').map((m) => [m.name, m.url])));
  protected readonly places = computed(() => linkedPlaces(this.store.mapPlacesFor(this.journalKey()), this.menuUrls()));
  /** «Eisberge» (spec 2.122): the tenant's iceberg resources at their latest position; a tap opens the iceberg. */
  protected readonly overlays = computed<RouteOverlay[]>(() => {
    const seen = this.store.i18n.iceberg_seen();
    return [{
      id: 'icebergs', label: this.store.i18n.layer_icebergs(), on: this.store.icebergsOn(), attribution: USNIC_ICEBERGS_ATTRIBUTION,
      markers: (this.store.icebergs()?.icebergs ?? []).map((i) => ({
        key: i.key, lat: i.lat, lng: i.lng, label: i.name,
        detail: fill(seen, { date: convertDateFormatToString(i.seenAt, DateFormat.StoreDate, DateFormat.ViewDate, false) }),
      })),
    }];
  });
  /** The guest link is being fetched: further taps are ignored, a second `Browser.open` would be rejected (BKG-7). */
  protected readonly openingGuestPage = signal(false);
  protected readonly columns = signal(typeof window !== 'undefined' && window.matchMedia(COLUMNS_QUERY).matches);
  /** the author's layout (1.234); until it is read, the footprints in a right column */
  private readonly layout = signal<GuestLayout>('right');
  private layoutRead = false;
  /** a column layout on a screen too narrow for two columns shows as the top row */
  protected readonly shownLayout = computed<GuestLayout>(() => {
    const layout = this.layout();
    return !this.columns() && (layout === 'right' || layout === 'left') ? 'top' : layout;
  });

  protected readonly journal = computed(() => this.store.journals().find((j) => j.key === this.journalKey()));
  protected readonly footprints = computed(() => this.store.footprints(this.journalKey()));
  protected readonly images = computed(() => this.store.images(this.journalKey()));
  protected readonly photoCount = computed(() => [...this.images().values()].filter((i) => !isVideoImage(i)).length);
  protected readonly map = computed(() => journalMapData(this.footprints(), this.images()));
  /** The trip plan on the map (1.234): faint behind the route, the rest ahead from the latest position, the stops as dots. */
  protected readonly planMap = computed(() => {
    const plan = this.journal()?.plan ?? [];
    if (plan.length === 0) return { behind: [], ahead: [], stops: [] as RoutePlanStop[] };
    const states = plannedStopStates(plan, this.footprints());
    const route = this.map().route;
    const { behind, ahead } = planRouteParts(plan, states, route.at(-1));
    const labels = transportLabelsOf(this.store.i18n);
    const stops = plan.map((s): RoutePlanStop => ({
      key: s.key, lat: s.latitude, lng: s.longitude, label: s.placeName, detail: planStopDetail(s, labels), skipped: states.get(s.key) === 'skipped',
    }));
    return { behind, ahead, stops };
  });
  protected readonly pins = computed<RoutePin[]>(() =>
    this.map().pins.map((p) => ({ key: p.key, lat: p.lat, lng: p.lng, label: p.label, thumbnailUrl: this.fileUrl.url(p.imagePath) })));
  /** «Unterwegs mit» on the map: an icon halfway along each leg, the planned legs ahead included (faded). */
  protected readonly legIcons = computed<RouteLegIcon[]>(() => {
    const plan = this.journal()?.plan ?? [];
    const states = plannedStopStates(plan, this.footprints());
    const ahead = plan.filter((s) => states.get(s.key) === 'ahead').map((s): FlyStop => ({
      key: s.key, lat: s.latitude, lng: s.longitude, at: '', title: s.placeName, ...(s.transport ? { transport: s.transport } : {}),
    }));
    const { stops, points } = this.flyoverInput();
    const labels = transportLabelsOf(this.store.i18n);
    return legIconsOf(flyoverTimeline(stops, points, ahead), 'straight-flights').map((l) => ({
      lat: l.lat, lng: l.lng, label: labels[l.transport], planned: l.planned, iconUrl: iconImageSrc(getSvgIconUrl(this.imgixBaseUrl, l.icon)),
    }));
  });
  private readonly flyoverInput = computed(() => flyoverInputOf(this.footprints(), this.images(), (path) => this.fileUrl.url(path) ?? ''));
  protected readonly flyover = computed(() => flyoverTimeline(this.flyoverInput().stops, this.flyoverInput().points));
  /** Google's 3D map needs the network and a key, and at least one footprint with a position. */
  private readonly hasMap3d = computed(() => this.store.online() && !!this.googleKey && this.flyoverInput().stops.length > 0);
  // the book is made in the browser (design §1); the web view lists only the journals one writes in
  protected readonly menuItems = computed(() =>
    journalOverviewMenu({ native: this.store.native(), canWrite: this.store.canWrite(), hasFlyover: !!this.flyover(), hasMap3d: this.hasMap3d() }));
  protected readonly km = computed(() => routeLengthKm(this.map().route));
  protected readonly days = computed(() => new Set(this.footprints().map((f) => f.date).filter((d) => d !== '')).size);
  /** iPad: the journal's state and the last P2P exchange (spec 1.232 §5.1–5.2); tapping opens «Fotos synchronisieren». */
  protected readonly journalLine = computed(() => !this.store.native() ? '' : journalLineParts(this.store.i18n, {
    safety: this.store.journalSafety(), hintDue: this.store.localHintDue(), lastExchange: this.store.peerService.lastExchange(),
    nowMs: Math.max(this.store.safetyAt(), this.store.lockClock()),
  }).join(' · '));
  protected readonly cards = computed(() => {
    const images = this.images();
    const canWrite = this.store.canWrite();
    const safety = this.store.pageSafety();
    const clips = this.store.clipWaiting();
    const labels = transportLabelsOf(this.store.i18n);
    return this.footprints().map((f) => {
      const firstKey = f.sections.flatMap((s) => sectionImageKeys(s)).find((k) => images.has(k)); // the hero's cover first
      return {
        key: f.key,
        title: f.title,
        facts: footprintChips(f).join(' · '),
        transportIcon: transportIconOf(f.transport), // how they got there («Unterwegs mit»)
        transportLabel: f.transport ? labels[f.transport] : '',
        published: f.publishState === 'published',
        // two versions of a section, or a footprint value that lost (spec 1.126 §6.3); only authors resolve them
        check: canWrite && (f.lostValues.length > 0 || f.sections.some((s) => s.conflict)),
        thumbnail: this.fileUrl.url(firstKey ? images.get(firstKey)?.path400 : undefined),
        safety: safety.get(f.key), // undefined while unknown: no mark
        clipWaiting: clips.has(f.key),
      };
    });
  });

  public constructor() {
    registerBundledIcons(JOURNAL_ICONS); // the journal renders its icons offline (spec 1.126)
    void this.store.init();
    // the journal on screen is the one the other iPad syncs with (P2P, plan 5)
    effect(() => {
      const journalKey = this.journalKey();
      untracked(() => void this.store.openJournal(journalKey));
    });
    // the author's stored layout, once the author is known (the sign-in is restored offline too)
    effect(() => {
      const personKey = this.store.author()?.personKey;
      if (!personKey || this.layoutRead) return;
      this.layoutRead = true;
      untracked(() => this.layout.set(guestLayoutOf(layoutStorage()?.getItem(journalLayoutKey(personKey)), 'right')));
    });
    if (typeof window !== 'undefined') {
      const query = window.matchMedia(COLUMNS_QUERY);
      const listener = (e: MediaQueryListEvent) => this.columns.set(e.matches);
      query.addEventListener('change', listener);
      inject(DestroyRef).onDestroy(() => query.removeEventListener('change', listener));
    }
  }

  protected selectBaseLayer(id: string | undefined): void {
    if (id) this.store.selectBaseLayer(id);
  }

  /** An iceberg marker was tapped: its data, picture and track. */
  protected openIceberg(key: string): Promise<void> {
    const iceberg = this.store.icebergs()?.icebergs.find((i) => i.key === key);
    return iceberg ? openJournalIceberg(this.modalController, iceberg, this.baseLayers()) : Promise.resolve();
  }

  protected info(): Promise<void> {
    return openJournalInfo(this.modalController);
  }

  /** The layout button: straight to the next layout, kept on this device for the author. */
  protected nextLayout(): void {
    const next = nextGuestLayout(this.shownLayout(), this.columns());
    this.layout.set(next);
    const personKey = this.store.author()?.personKey;
    try {
      if (personKey) layoutStorage()?.setItem(journalLayoutKey(personKey), next);
    } catch {
      // storage full or refused: the layout holds for this visit
    }
  }

  /**
   * The globe (1.234): the guest page with the author's own link, in a new browser tab (the system browser in the app),
   * so this page stays where it is. The guest page needs the server; offline the author gets a message instead.
   */
  protected async openGuestPage(): Promise<void> {
    if (!this.store.online()) {
      await (await this.toastController.create({ message: this.store.i18n.guest_page_offline(), duration: 3000, position: 'bottom' })).present();
      return;
    }
    // the link takes a callable round trip: a tap meanwhile would open a second tab, and in the app a second
    // Browser.open while the first browser shows is rejected with «Unable to display URL» (BKG-7)
    if (this.openingGuestPage()) return;
    this.openingGuestPage.set(true);
    try {
      // a browser opens a tab only during the tap itself: open it now, fill it once the link is known
      const tab = this.store.native() ? undefined : window.open('', '_blank');
      const url = await this.guestsSheet.guestPageUrl(this.journalKey());
      if (!url) {
        tab?.close();
        return;
      }
      if (tab) tab.location.href = url;
      else await Browser.open({ url }).catch(() => undefined); // a browser is already showing: nothing more to do
    } finally {
      this.openingGuestPage.set(false);
    }
  }

  protected async fly(): Promise<void> {
    const timeline = this.flyover();
    if (!timeline) return;
    const bounds = flyoverBounds(timeline);
    const options = this.store.baseLayerOptionsFor(this.journalKey(), bounds);
    await openJournalFlyover(this.modalController, timeline, options, this.store.selectedBaseLayerFor(this.journalKey(), bounds), this.store.i18n);
  }

  protected openMap3d(): Promise<void> {
    const { stops, points } = this.flyoverInput();
    const untitled = this.store.i18n.untitled();
    return openJournalMap3d(this.modalController, this.terrain, {
      stops: stops.map(({ key, lat, lng, title }) => ({ key, lat, lng, title: title || untitled })), path: map3dPath(stops, points),
      apiKey: this.googleKey, language: this.i18nService.getActiveLang() || 'de', i18n: this.store.i18n,
    });
  }

  protected async menu(event: Event): Promise<void> {
    switch (await openJournalMenu(this.popoverController, event, this.menuItems(), this.store.i18n)) {
      case 'flyover': return this.fly();
      case 'map3d': return this.openMap3d();
      case 'newFootprint': return this.newFootprint();
      case 'plan': return this.editPlan();
      case 'recordTrack': return this.recordTrack();
      case 'photoSync': return openPhotoSyncModal(this.modalController);
      case 'offlineMaps': return openOfflineMapsModal(this.modalController, this.journalKey(), this.view());
      case 'photoBook':
        if (await openPhotoBookModal(this.modalController, this.journalKey())) this.openBook();
        return;
      case 'editJournal': return editJournal(this.modalController, this.toastController, this.store, this.journalKey(), this.injector);
      case 'manageAuthors': return openPeopleModal(this.modalController, this.guestsSheet, this.journalKey(), 'authors');
      case 'manageGuests': return openPeopleModal(this.modalController, this.guestsSheet, this.journalKey(), 'guests');
      case 'guestAccess': return this.openGuestAccess();
      case 'notifyGuests': return this.guestsSheet.notify(this.journalKey());
    }
  }

  protected openSync(): Promise<void> {
    return openPhotoSyncModal(this.modalController);
  }

  protected openBook(): void {
    void this.router.navigate(['/journal', this.journalKey(), 'book']);
  }

  /** «Gästezugriffe»: online only, the visits live behind a callable. */
  protected async openGuestAccess(): Promise<void> {
    if (await this.guestsSheet.isOnline()) void this.router.navigate(['/journal', this.journalKey(), 'access']);
  }

  /** The tracker (spec 1.121) — a router link only: the journal does not depend on the tracker libs. */
  protected recordTrack(): void {
    void this.router.navigate(['/tracker']);
  }

  protected openFootprint(footprintKey: string): void {
    this.selectedKey.set(footprintKey);
    void this.router.navigate(['/journal', this.journalKey(), footprintKey]);
  }

  /** A landing site was tapped: its page, with this map behind its back button. */
  protected async openPlace(url: string): Promise<void> {
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(url);
    await navigateByUrl(this.router, url);
  }

  /** «Reiseplan bearbeiten» (1.234): the whole plan is saved as one journal record. */
  protected async editPlan(): Promise<void> {
    const journalKey = this.journalKey();
    const modal = await this.modalController.create({
      component: JournalPlanEditModal,
      componentProps: {
        plan: this.store.plan(journalKey), i18n: this.store.i18n,
        geocode: (query: string) => this.geocodeService.geocodeQuiet(query),
        tiles: pickTiles(this.store, journalKey),
      },
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<PlannedStop[]>();
    if (role !== 'confirm' || !data) return;
    try {
      await this.store.savePlan(journalKey, data);
    } catch (error) {
      await showJournalError(this.toastController, this.store.i18n, error);
    }
  }


    protected async newFootprint(): Promise<void> {
    const modal = await this.modalController.create({
      component: FootprintEditModal,
      componentProps: { footprint: newFootprintFormModel(), plannedStops: plannedStopChoices(this.store.plan(this.journalKey())) },
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<FootprintFormModel>();
    if (role !== 'confirm' || !data) return;
    // the key is chosen here: a slow first write keeps its record (it will land), and the flow goes on with it
    const key = crypto.randomUUID();
    let slow = false;
    try {
      slow = await continueWhenSlow(() => this.store.addFootprint(this.journalKey(), data.title, key));
      slow = (await continueWhenSlow(() => this.store.saveFootprintForm(key, data))) || slow;
      this.openFootprint(key);
    } catch (error) {
      await showJournalError(this.toastController, this.store.i18n, error);
      return;
    }
    if (slow) await showJournalError(this.toastController, this.store.i18n, new JournalWriteSlow());
  }
}
