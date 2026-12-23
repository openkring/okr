import { Component, computed, inject, input, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { of, switchMap } from 'rxjs';
import {
  IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonLabel, IonMenuButton, IonNote, IonPopover,
  IonSegment, IonSegmentButton, IonTitle, IonToolbar, ModalController,
} from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { LocationModel, SectionModel, WeatherSection } from '@okr/shared-models';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Spinner } from '@okr/shared-ui';
import { contextMenuId, replaceSubstring } from '@okr/shared-util-core';
import { AlertService, persistedSignal } from '@okr/shared-util-angular';
import { Menu, MenuItemsStore } from '@okr/cms-menu-feature';
import { PageService } from '@okr/cms-page-data-access';
import { SectionService } from '@okr/cms-section-data-access';
import { LocationService } from '@okr/location-data-access';
import { WeatherSectionComponent } from '@okr/weather-feature';
import {
  WEATHER_PAGE_I18N_KEYS, activeWeatherSegment, addedWeatherPlaces, defaultWeatherSections, weatherSegmentKeys,
} from '@okr/weather-util';

/** The CMS page whose weather sections every segment shows (seeded by the `weather` block; a tenant copy wins). */
export const WEATHER_PAGE_KEY = 'weather';

/**
 * «Wetter» (2026-12-21): one segment per place, in a scrollable bar under the header. A segment
 * shows the weather sections of the CMS page `weather` for its place; only the active segment is
 * rendered, so a place's forecast is read when its segment is opened, not before. The places are
 * the user's own (`users/{uid}.weatherLocationKeys`, «Orte ändern» in the «…» menu), else the
 * places the page's sections name. The last segment is remembered on this device.
 */
@Component({
  selector: 'okr-weather-page',
  standalone: true,
  imports: [
    SvgIconPipe, Menu, Spinner, WeatherSectionComponent,
    IonHeader, IonToolbar, IonButtons, IonButton, IonMenuButton, IonTitle, IonIcon, IonPopover, IonContent,
    IonSegment, IonSegmentButton, IonLabel, IonNote,
  ],
  styles: [`
    .empty { display: block; padding: 24px 16px; text-align: center; }
    ion-segment-button { min-width: auto; text-transform: none; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ title() }}</ion-title>
        <ion-buttons slot="end">
          <ion-button (click)="showWavesInfo()" [title]="i18n.waves_info()" [attr.aria-label]="i18n.waves_info()">
            <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
          </ion-button>
          @if (menuItemsStore.canOpen(contextMenuName())) {
            <ion-button id="{{ popupId }}">
              <ion-icon slot="icon-only" src="{{ 'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
            <ion-popover trigger="{{ popupId }}" triggerAction="click" [showBackdrop]="true"
              [dismissOnSelect]="true" (ionPopoverDidDismiss)="onPopoverDismiss($event)">
              <ng-template>
                <ion-content><okr-menu [menuName]="contextMenuName()" /></ion-content>
              </ng-template>
            </ion-popover>
          }
        </ion-buttons>
      </ion-toolbar>
      @if (segments().length > 1) {
        <ion-toolbar color="light">
          <ion-segment [scrollable]="true" [value]="activeKey()" (ionChange)="onSegmentChange($event.detail.value)">
            @for (segment of segments(); track segment.key) {
              <ion-segment-button [value]="segment.key"><ion-label>{{ segment.label }}</ion-label></ion-segment-button>
            }
          </ion-segment>
        </ion-toolbar>
      }
    </ion-header>
    <ion-content>
      @if (!pageLoaded()) {
        <okr-spinner />
      } @else if (!activeKey()) {
        <ion-note class="empty">{{ i18n.no_places() }}</ion-note>
      } @else {
        @for (section of sections(); track section.okey) {
          <okr-weather-section [section]="section" [locationOverride]="activeKey()" />
        }
      }
    </ion-content>
  `,
})
export class WeatherPage {
  protected readonly menuItemsStore = inject(MenuItemsStore);
  private readonly appStore = inject(AppStore);
  private readonly env = inject(ENV);
  private readonly pageService = inject(PageService);
  private readonly sectionService = inject(SectionService);
  private readonly locationService = inject(LocationService);
  private readonly modalController = inject(ModalController);
  private readonly alertService = inject(AlertService);
  private readonly i18nService = inject(I18nService);

  /** Name of the DB menu document loaded into the header context menu (route `:contextMenuName`). */
  public readonly contextMenuName = input.required<string>();
  protected readonly popupId = contextMenuId('c_weather');
  protected readonly i18n = this.i18nService.translateAll(WEATHER_PAGE_I18N_KEYS);

  // the CMS page and its weather sections; `null` = read, but there is none
  private readonly page = toSignal(this.pageService.read(WEATHER_PAGE_KEY), { initialValue: null });
  protected readonly pageLoaded = computed(() => this.page() !== null);
  protected readonly title = computed(() => this.page()?.title || this.i18n.title());

  private readonly sectionKeys = computed(() =>
    (this.page()?.sections ?? []).map((key) => replaceSubstring(key, '@TID@', this.env.tenantId)).join(','));
  private readonly pageSections = toSignal(toObservable(this.sectionKeys).pipe(
    switchMap((keys) => keys ? this.sectionService.listByKeys(keys.split(',')) : of([] as SectionModel[]))),
    { initialValue: [] as SectionModel[] });
  private readonly weatherSections = computed(() =>
    this.pageSections().filter((s): s is WeatherSection => s.type === 'weather'));
  /** The page's weather sections, else a default set: the seeded page starts without any. */
  protected readonly sections = computed(() => {
    const own = this.weatherSections();
    return own.length ? own : defaultWeatherSections();
  });

  /** Set by the «Orte ändern» dialog, so the bar follows a save before the user document streams back. */
  private readonly savedKeys = signal<string[] | undefined>(undefined);
  protected readonly segmentKeys = computed(() => weatherSegmentKeys(
    this.savedKeys() ?? this.appStore.currentUser()?.weatherLocationKeys,
    [...this.weatherSections().map((s) => s.properties?.locationKey), this.page()?.locationKey]));

  /** The segment last opened on this device; a place since removed falls back to the first segment. */
  private readonly remembered = persistedSignal(`okr.weather.segment.${this.env.tenantId}`, '');
  protected readonly activeKey = computed(() => activeWeatherSegment(this.segmentKeys(), this.remembered()));

  private readonly locations = toSignal(toObservable(this.segmentKeys).pipe(
    switchMap((keys) => this.locationService.readMany(keys))), { initialValue: [] as LocationModel[] });
  protected readonly segments = computed(() => this.segmentKeys().map((key) => ({
    key, label: this.locations().find((l) => l.okey === key)?.name || key,
  })));

  protected onSegmentChange(value: unknown): void {
    if (typeof value === 'string' && value) this.remembered.set(value);
  }

  /** The (i) in the toolbar: what waves and swell mean. */
  protected async showWavesInfo(): Promise<void> {
    const { WeatherWavesInfoModal } = await import('./weather-waves-info.modal');
    const modal = await this.modalController.create({ component: WeatherWavesInfoModal });
    await modal.present();
  }

  /** Context-menu actions: DB `call` items whose `url` is the method name. */
  protected async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const method = $event.detail.data;
    if (!method) return;
    switch (method) {
      case 'editLocations': await this.editLocations(); break;
      default: this.alertService.error(`WeatherPage.onPopoverDismiss: unknown method ${method}`);
    }
  }

  /** «Orte ändern»: the dialog saves per tap and hands back the list it left. */
  private async editLocations(): Promise<void> {
    const { WeatherPlacesModal } = await import('./weather-places.modal');
    const modal = await this.modalController.create({
      component: WeatherPlacesModal,
      componentProps: { initialKeys: this.segmentKeys(), keysChanged: (keys: string[]) => this.onKeysChanged(keys) },
      cssClass: 'modal-wide',
    });
    await modal.present();
  }

  /** A save in the dialog: the bar follows at once, and a newly added place becomes the open segment. */
  private onKeysChanged(keys: string[]): void {
    const added = addedWeatherPlaces(this.segmentKeys(), keys);
    this.savedKeys.set(keys);
    if (added.length) this.remembered.set(added[added.length - 1]);
  }
}
