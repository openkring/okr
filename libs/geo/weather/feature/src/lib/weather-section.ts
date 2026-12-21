import {
  Component, ComponentRef, DestroyRef, ViewContainerRef, computed, effect, inject, input, linkedSignal,
  signal, untracked, viewChild
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { of, switchMap } from 'rxjs';
import { IonButton, IonCard, IonCardContent, IonChip, IonIcon, IonLabel } from '@ionic/angular';

import { LocationModel, WeatherModel, WeatherSection } from '@okr/shared-models';
import { OptionalCardHeader, Spinner } from '@okr/shared-ui';
import { I18nService } from '@okr/shared-i18n';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { SvgIconPipe } from '@okr/shared-pipes';
import { DateFormat, convertDateFormatToString } from '@okr/shared-util-core';
import { LocationService } from '@okr/location-data-access';
import { mergeLocationLists, missingLocationKeys } from '@okr/location-util';
import { WeatherService } from '@okr/weather-data-access';
import { WEATHER_I18N_KEYS, WEATHER_VARIANT_KEYS, WIND_DIRECTION_KEYS, locationClock } from '@okr/weather-util';
import {
  WeatherForecastDetail, WeatherForecastOverview, WeatherForecastTable, WeatherDayPill,
  WeatherDayTile, WeatherHourlyDetail, WeatherMap, WeatherMapPin
} from '@okr/weather-ui';

// Type-only: importing the symbol would bind Leaflet into whatever chunk this file lands in.
import type { WeatherRainRadar } from './weather-rain-radar';

/**
 * Container for every weather widget. The variant picks the presentation; the data flow is
 * identical for all of them, which is why there is one section type rather than eight.
 *
 * `rain_radar` is the exception: it is the only widget that needs a real map, so it is created
 * dynamically (`await import`) instead of being listed in `imports:`. A static import here —
 * even inside `@defer` — would pull Leaflet into the eager bundle of every page that renders
 * any section at all.
 */
@Component({
  selector: 'okr-weather-section',
  standalone: true,
  imports: [
    WeatherDayPill, WeatherDayTile, WeatherForecastOverview, WeatherForecastTable,
    WeatherHourlyDetail, WeatherForecastDetail, WeatherMap,
    OptionalCardHeader, Spinner, IonCard, IonCardContent, IonButton, IonChip, IonIcon, IonLabel, SvgIconPipe
  ],
  styles: [`
    ion-card { margin: 0; padding: 0; border: 0; box-shadow: none !important; }
    ion-card-content { padding: 12px 16px 16px; }
    .place { font-size: 14px; font-weight: 500; color: var(--ion-color-medium, #5f5f5f); margin: -4px 0 12px; }
    .places { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: -8px 0 12px; }
    .places ion-button { margin: 0; --padding-start: 0; --padding-end: 4px; }
    .places ion-chip { margin: 0; }
    .places ion-chip ion-icon { cursor: pointer; }
  `],
  template: `
    @if (section(); as section) {
      <ion-card>
        <okr-optional-card-header [intro]="section.intro" [introPosition]="section.introPosition" [title]="title()" [subTitle]="section.subTitle" />
        <ion-card-content>
          <!-- one header for every widget: card title above, the place below it; a map has many -->
          @if (section.properties.variant !== 'map') {
            @if (canPickPlaces()) {
              <!-- several places: each one a chip, the active one filled; add-circle opens the location selector -->
              <div class="places">
                <ion-button fill="clear" size="small" (click)="addPlace()" [attr.aria-label]="i18n.place_add()">
                  <ion-icon slot="icon-only" color="primary" src="{{ 'add-circle' | svgIcon }}" />
                </ion-button>
                @for (place of places(); track place.key) {
                  <ion-chip color="primary" [outline]="place.key !== activeKey()" (click)="activeKey.set(place.key)">
                    <ion-label>{{ place.label }}</ion-label>
                    <ion-icon src="{{ 'cancel' | svgIcon }}" [attr.aria-label]="i18n.place_remove()"
                      (click)="removePlace(place.key); $event.stopPropagation()" />
                  </ion-chip>
                }
              </div>
            } @else if (placeLabel()) {
              <div class="place">{{ placeLabel() }}</div>
            }
          }
          @switch (section.properties.variant) {

            @case ('day-horizontal') {
              @if (today(); as day) {
                <okr-weather-day-pill [daily]="day.daily" [details]="true" />
              } @else { <div>{{ i18n.empty() }}</div> }
            }

            @case ('day-vertical') {
              @if (today(); as day) {
                <okr-weather-day-tile [daily]="day.daily" [date]="day.date" />
              } @else { <div>{{ i18n.empty() }}</div> }
            }

            @case ('forecast_overview') {
              <okr-weather-forecast-overview
                [days]="days()"
                [orientation]="section.properties.orientation ?? 'horizontal'"
                [emptyLabel]="i18n.empty()" />
            }

            @case ('forecast_table') {
              <okr-weather-forecast-table
                [days]="days()" [todayLabel]="i18n.today()" [emptyLabel]="i18n.empty()"
                [wavesLabel]="i18n.waves()" />
            }

            @case ('hourly_detail') {
              <okr-weather-hourly-detail
                [hour]="currentHour()" [dateLabel]="todayLabel()"
                [uncertaintyLabel]="i18n.uncertainty()" [windFromLabel]="i18n.wind_from()"
                [sunshineLabel]="i18n.sunshine()" [emptyLabel]="i18n.empty()"
                [wavesFromLabel]="i18n.waves_from()" [swellLabel]="i18n.swell()"
                [directionLabels]="directionLabels()" />
            }

            @case ('forecast_detail') {
              <okr-weather-forecast-detail
                [days]="days()" [dayLabels]="dayLabels()"
                [probabilityLabel]="i18n.precipitation_prob()"
                [sunshineLabel]="i18n.sunshine_duration()" [windLabel]="i18n.wind_and_gusts()"
                [rangeLabel]="i18n.range_label()" [rangeOneLabel]="i18n.range_one()"
                [rangeManyLabel]="i18n.range_many()" [emptyLabel]="i18n.empty()" />
            }

            @case ('map') {
              <okr-weather-map [pins]="pins()" [credit]="i18n.source()" [emptyLabel]="i18n.empty()" />
            }

            @case ('rain_radar') {
              <!-- an ng-container, not a div: createComponent inserts AFTER its anchor, so a sized
                   div host left an empty block above the map -->
              <ng-container #radarHost />
              @if (!radarRef()) { <okr-spinner /> }
            }
          }
        </ion-card-content>
      </ion-card>
    } @else {
      <okr-spinner />
    }
  `
})
export class WeatherSectionComponent {
  private readonly locationService = inject(LocationService);
  private readonly weatherService = inject(WeatherService);
  private readonly i18nService = inject(I18nService);
  private readonly appStore = inject(AppStore);
  private readonly modelSelect = inject(ModelSelectService);

  public section = input<WeatherSection>();
  /** The page's location. Used whenever the section does not name one of its own. */
  public pageLocationKey = input('');
  /**
   * The weather page's active segment (2026-12-21). Wins over the section's own place and the
   * page's, and hides the per-section place chips: the segment bar above picks the place.
   */
  public locationOverride = input('');

  protected readonly i18n = this.i18nService.translateAll(WEATHER_I18N_KEYS);
  private readonly directions = this.i18nService.translateAll({
    d0: WIND_DIRECTION_KEYS[0], d1: WIND_DIRECTION_KEYS[1], d2: WIND_DIRECTION_KEYS[2], d3: WIND_DIRECTION_KEYS[3],
    d4: WIND_DIRECTION_KEYS[4], d5: WIND_DIRECTION_KEYS[5], d6: WIND_DIRECTION_KEYS[6], d7: WIND_DIRECTION_KEYS[7],
  });
  protected directionLabels = computed(() => [
    this.directions.d0(), this.directions.d1(), this.directions.d2(), this.directions.d3(),
    this.directions.d4(), this.directions.d5(), this.directions.d6(), this.directions.d7(),
  ]);

  /**
   * The card title. A title that is empty or merely repeats the technical variant id
   * ("day-horizontal") is replaced by the variant's translated name.
   */
  protected title = computed(() => {
    const section = this.section();
    if (!section) return '';
    const variant = section.properties?.variant;
    const raw = (section.title ?? '').trim();
    if (raw && raw !== variant) return raw;
    const key = variant ? WEATHER_VARIANT_KEYS[variant] : undefined;
    return key ? this.i18n[key]() : raw;
  });

  /** Today as a StoreDate (yyyyMMdd) — the anchor of every query below. */
  private readonly todayKey = toStoreDate(new Date());

  /** The configured place: the segment's, else the section's own, else the page's. */
  private configuredLocationKey = computed(() =>
    this.locationOverride() || this.section()?.properties?.locationKey || this.pageLocationKey());

  /**
   * The places the viewer is looking at, as location okeys. Starts with the configured place;
   * the viewer adds more with add-circle and removes any of them with its chip's cancel icon.
   * Kept in memory only — a reload shows the configured place again.
   */
  protected placeKeys = linkedSignal<string, string[]>({
    source: this.configuredLocationKey,
    computation: (key) => (key ? [key] : []),
  });

  /** The place whose weather is shown; a newly added place becomes active at once. */
  protected activeKey = linkedSignal<string[], string>({
    source: this.placeKeys,
    computation: (keys, previous) =>
      previous && keys.includes(previous.value) ? previous.value : keys[keys.length - 1] ?? '',
  });

  protected effectiveLocationKey = computed(() =>
    this.canPickPlaces() ? this.activeKey() : this.configuredLocationKey());

  /** Picking places needs a signed-in user (the location selector lists the tenant's locations). */
  protected canPickPlaces = computed(() => !this.locationOverride() && !!this.appStore.currentUser());

  private listed = toSignal(this.locationService.list(), { initialValue: [] as LocationModel[] });

  /** Referenced places the list leaves out (shared places, spec 1.229 §9), read by key. */
  private referenced = toSignal(toObservable(computed(() =>
    missingLocationKeys(this.listed(), [this.effectiveLocationKey(), ...this.placeKeys(), ...this.mapKeys()]).join(',')))
    .pipe(switchMap((keys) => this.locationService.readMany(keys ? keys.split(',') : []))),
    { initialValue: [] as LocationModel[] });

  private locations = computed(() => mergeLocationLists([this.listed(), this.referenced()], 'none', 'asc'));

  private location = computed(() => this.locations().find((l) => l.okey === this.effectiveLocationKey()));

  protected placeLabel = computed(() => this.labelOf(this.effectiveLocationKey()));

  protected places = computed(() =>
    this.placeKeys().map((key) => ({ key, label: this.labelOf(key) || key })));

  private labelOf(key: string): string {
    const loc = this.locations().find((l) => l.okey === key);
    if (!loc) return '';
    return loc.seaLevel ? `${loc.name} (${loc.seaLevel} ${this.i18n.elevation()})` : loc.name;
  }

  protected async addPlace(): Promise<void> {
    const result = await this.modelSelect.selectLocation('', true, false, false);
    if (result?.kind !== 'predefined') return;
    const key = result.location.okey;
    if (this.placeKeys().includes(key)) {
      this.activeKey.set(key);
      return;
    }
    this.placeKeys.update((keys) => [...keys, key]);
    this.activeKey.set(key);
  }

  protected removePlace(key: string): void {
    this.placeKeys.update((keys) => keys.filter((k) => k !== key));
  }

  /** The configured days, forecast only — the archive is read by other views, not by a widget. */
  private daysQuery = computed(() => ({
    key: this.effectiveLocationKey(),
    days: this.section()?.properties?.days ?? 6,
  }));

  protected days = toSignal(
    toObservable(this.daysQuery).pipe(switchMap(({ key, days }) =>
      key ? this.weatherService.list(key, this.todayKey, addDays(this.todayKey, days - 1))
          : of([] as WeatherModel[]))),
    { initialValue: [] as WeatherModel[] });

  /**
   * The location's clock, not the device's: in Ushuaia it is four hours earlier than in Zurich.
   * Documents carry the offset since the provider switched to the location's own zone; legacy
   * ones have none and use the device clock, as before.
   */
  private clock = computed(() => locationClock(this.days()[0]?.utcOffsetSeconds));

  protected today = computed(() => this.days().find((d) => d.date === this.clock().date) ?? this.days()[0]);

  protected todayLabel = computed(() =>
    convertDateFormatToString(this.today()?.date || this.todayKey, DateFormat.StoreDate, DateFormat.ViewDate, false));

  /** "Mi 21.10." — weekday first, so a narrow day can drop the date and keep the weekday. */
  protected dayLabels = computed(() => {
    const weekday = new Intl.DateTimeFormat(this.i18nService.getActiveLang() || 'de', { weekday: 'short' });
    return this.days().map((d) => {
      const date = new Date(Number(d.date.slice(0, 4)), Number(d.date.slice(4, 6)) - 1, Number(d.date.slice(6, 8)));
      return `${weekday.format(date).replace(/\.$/, '')} ${d.date.slice(6, 8)}.${d.date.slice(4, 6)}.`;
    });
  });

  /** The hour the clock is in, falling back to the first one the provider returned. */
  protected currentHour = computed(() => {
    const hours = this.today()?.hourly ?? [];
    const now = this.clock().hour;
    return hours.find((h) => h.time === now) ?? hours[0];
  });

  /** `map` — its own location list, joined to the day's weather. */
  private mapKeys = computed(() => this.section()?.properties?.locationKeys ?? []);

  private mapDays = toSignal(
    toObservable(this.mapKeys)
      .pipe(switchMap((keys) =>
        keys.length ? this.weatherService.listForDate(keys, this.todayKey) : of([] as WeatherModel[]))),
    { initialValue: [] as WeatherModel[] });

  protected pins = computed<WeatherMapPin[]>(() =>
    this.mapDays().flatMap((w) => {
      const loc = this.locations().find((l) => l.okey === w.locationKey);
      return loc ? [{ locationKey: w.locationKey, name: loc.name, latitude: loc.latitude, longitude: loc.longitude, daily: w.daily }] : [];
    }));

  // ---- rain_radar: created by hand so Leaflet stays out of the eager bundle ----
  private radarHost = viewChild('radarHost', { read: ViewContainerRef });
  protected radarRef = signal<ComponentRef<WeatherRainRadar> | undefined>(undefined);
  /** Guards against a second mount while the chunk is in flight; a signal so the effect re-runs
   *  once the flight ends (the host may have been swapped meanwhile). */
  private readonly creatingRadar = signal(false);

  constructor() {
    // Pattern A (lazy-loading skill). The host lives in an `@case` of the section mode: leaving
    // and re-entering that branch destroys the container and the radar created in it, so the
    // stale ref must be dropped or the next host is never filled (white radar).
    effect(() => {
      const host = this.radarHost();
      const ref = untracked(() => this.radarRef());
      if (!host) {
        if (ref) {
          ref.destroy();
          this.radarRef.set(undefined);
        }
        return;
      }
      if (ref || this.creatingRadar()) return;
      this.creatingRadar.set(true);
      void (async () => {
        try {
          const { WeatherRainRadar } = await import('./weather-rain-radar');
          // host swapped while the chunk was in flight: a component in a detached container
          // would never be visible, yet its ref would block the remount
          if (untracked(() => this.radarHost()) !== host) return;
          const created = host.createComponent(WeatherRainRadar);
          created.setInput('measuredLabel', untracked(() => this.i18n.radar_measured()));
          created.setInput('forecastLabel', untracked(() => this.i18n.radar_forecast()));
          created.setInput('playLabel', untracked(() => this.i18n.radar_play()));
          created.setInput('pauseLabel', untracked(() => this.i18n.radar_pause()));
          created.setInput('errorLabel', untracked(() => this.i18n.radar_error()));
          created.setInput('degradedLabel', untracked(() => this.i18n.radar_degraded()));
          created.setInput('legendLabel', untracked(() => this.i18n.radar_legend()));
          // centre on the section's location; the radar's own default is the middle of Switzerland
          const loc = untracked(() => this.location());
          if (loc?.latitude && loc?.longitude) {
            created.setInput('latitude', loc.latitude);
            created.setInput('longitude', loc.longitude);
          }
          this.radarRef.set(created);
        } finally {
          this.creatingRadar.set(false);
        }
      })();
    });
    // the radar is centred once at creation; follow the active place afterwards
    effect(() => {
      const ref = this.radarRef();
      const loc = this.location();
      if (ref && loc?.latitude && loc?.longitude) {
        ref.setInput('latitude', loc.latitude);
        ref.setInput('longitude', loc.longitude);
      }
    });
    inject(DestroyRef).onDestroy(() => this.radarRef()?.destroy());
  }
}

/** A Date as a StoreDate (yyyyMMdd) in local wall-clock time — never UTC, or the day flips. */
function toStoreDate(d: Date): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

/** Adds `n` days to a StoreDate (yyyyMMdd) and returns a StoreDate. */
function addDays(storeDate: string, n: number): string {
  const d = new Date(Number(storeDate.slice(0, 4)), Number(storeDate.slice(4, 6)) - 1, Number(storeDate.slice(6, 8)));
  d.setDate(d.getDate() + n);
  return toStoreDate(d);
}
