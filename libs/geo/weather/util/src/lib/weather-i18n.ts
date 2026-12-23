import { Signal } from '@angular/core';

import { WeatherVariant } from '@okr/shared-models';

/**
 * Keys live here (util), the translations live in the lib that renders them
 * (`libs/geo/weather/ui/src/i18n/*.json`), so the prefix must mirror THAT path —
 * a mismatch 404s at runtime and no build notices.
 */
const PFX = '@geo/weather/ui.';

export const WEATHER_I18N_KEYS = {
  today:                    PFX + 'today',
  empty:                    PFX + 'empty',
  stale:                    PFX + 'stale',
  source:                   PFX + 'source',

  uncertainty:              PFX + 'uncertainty',
  sunshine:                 PFX + 'sunshine',
  sunshine_duration:        PFX + 'sunshine.duration',
  wind_and_gusts:           PFX + 'wind.andGusts',
  wind_from:                PFX + 'wind.from',
  precipitation:            PFX + 'precipitation.label',
  precipitation_prob:       PFX + 'precipitation.probability',
  waves:                    PFX + 'waves.label',
  waves_from:               PFX + 'waves.from',
  swell:                    PFX + 'waves.swell',
  local_forecast:           PFX + 'localForecast',
  elevation:                PFX + 'elevation',
  place_add:                PFX + 'place.add',
  place_remove:             PFX + 'place.remove',

  radar_measured:           PFX + 'radar.measured',
  radar_forecast:           PFX + 'radar.forecast',
  radar_play:               PFX + 'radar.play',
  radar_pause:              PFX + 'radar.pause',
  radar_degraded:           PFX + 'radar.degraded',
  radar_error:              PFX + 'radar.error',
  radar_legend:             PFX + 'radar.legend',

  range_label:              PFX + 'range.label',
  range_one:                PFX + 'range.one',
  /** `{n}` placeholder — single braces, filled by the caller (translateAll strips `{{n}}`). */
  range_many:               PFX + 'range.many',

  variant_day_horizontal:   PFX + 'variant.dayHorizontal',
  variant_day_vertical:     PFX + 'variant.dayVertical',
  variant_forecast_overview: PFX + 'variant.forecastOverview',
  variant_forecast_detail:  PFX + 'variant.forecastDetail',
  variant_forecast_table:   PFX + 'variant.forecastTable',
  variant_hourly_detail:    PFX + 'variant.hourlyDetail',
  variant_map:              PFX + 'variant.map',
  variant_rain_radar:       PFX + 'variant.rainRadar',

  dir_n:                    PFX + 'direction.n',
  dir_ne:                   PFX + 'direction.ne',
  dir_e:                    PFX + 'direction.e',
  dir_se:                   PFX + 'direction.se',
  dir_s:                    PFX + 'direction.s',
  dir_sw:                   PFX + 'direction.sw',
  dir_w:                    PFX + 'direction.w',
  dir_nw:                   PFX + 'direction.nw',
} as const;

export type WeatherI18nKey = keyof typeof WEATHER_I18N_KEYS;

/** Resolved labels, as produced by `I18nService.translateAll` and passed down as `[i18n]`. */
export type WeatherI18n = Record<WeatherI18nKey, Signal<string>>;

/** Compass index (0-7, see `windDirectionIndex`) to its i18n key. */
export const WIND_DIRECTION_KEYS = [
  WEATHER_I18N_KEYS.dir_n, WEATHER_I18N_KEYS.dir_ne, WEATHER_I18N_KEYS.dir_e, WEATHER_I18N_KEYS.dir_se,
  WEATHER_I18N_KEYS.dir_s, WEATHER_I18N_KEYS.dir_sw, WEATHER_I18N_KEYS.dir_w, WEATHER_I18N_KEYS.dir_nw,
] as const;

/** Section variant to the i18n key of its human-readable name. */
export const WEATHER_VARIANT_KEYS: Record<WeatherVariant, WeatherI18nKey> = {
  'day-horizontal':    'variant_day_horizontal',
  'day-vertical':      'variant_day_vertical',
  'forecast_overview': 'variant_forecast_overview',
  'forecast_detail':   'variant_forecast_detail',
  'forecast_table':    'variant_forecast_table',
  'hourly_detail':     'variant_hourly_detail',
  'map':               'variant_map',
  'rain_radar':        'variant_rain_radar',
};

/**
 * The weather page and its «Orte ändern» dialog (2026-12-21). Same bundle as the widgets
 * (`libs/geo/weather/ui/src/i18n`), so the page needs no scope of its own.
 */
export const WEATHER_PAGE_I18N_KEYS = {
  title:               PFX + 'page.title',
  waves_info:          PFX + 'wavesInfo.open',
  no_places:           PFX + 'page.noPlaces',
  no_sections:         PFX + 'page.noSections',
  places_title:        PFX + 'places.title',
  places_empty:        PFX + 'places.empty',
  places_hint:         PFX + 'places.hint',
  places_add:          PFX + 'places.add',
  places_remove:       PFX + 'place.remove',
  from_list:           PFX + 'places.fromList',
  from_coordinates:    PFX + 'places.fromCoordinates',
  from_map:            PFX + 'places.fromMap',
  coordinates_title:   PFX + 'places.coordinatesTitle',
  coordinates_hint:    PFX + 'places.coordinatesHint',
  coordinates_invalid: PFX + 'places.coordinatesInvalid',
  name_title:          PFX + 'places.nameTitle',
  name_placeholder:    PFX + 'places.namePlaceholder',
  map_title:           PFX + 'places.mapTitle',
  map_hint:            PFX + 'places.mapHint',
  map_apply:           PFX + 'places.mapApply',
  full:                PFX + 'places.full',
  not_shared:          PFX + 'places.notShared',
  fetch_error:         PFX + 'places.fetchError',
  save_error:          PFX + 'places.saveError',
  ok:                  PFX + 'places.ok',
  cancel:              PFX + 'places.cancel',
  save:                PFX + 'places.save',
} as const;

export type WeatherPageI18nKey = keyof typeof WEATHER_PAGE_I18N_KEYS;
export type WeatherPageI18n = Record<WeatherPageI18nKey, Signal<string>>;

/** The (i) explanation of waves and swell on the weather page (`WeatherWavesInfoModal`). */
export const WEATHER_WAVES_INFO_I18N_KEYS = {
  info_title:          PFX + 'wavesInfo.title',
  info_waves_title:    PFX + 'wavesInfo.wavesTitle',
  info_waves_text:     PFX + 'wavesInfo.wavesText',
  info_wind_title:     PFX + 'wavesInfo.windTitle',
  info_wind_text:      PFX + 'wavesInfo.windText',
  info_swell_title:    PFX + 'wavesInfo.swellTitle',
  info_swell_text:     PFX + 'wavesInfo.swellText',
  info_example_title:  PFX + 'wavesInfo.exampleTitle',
  info_example_text:   PFX + 'wavesInfo.exampleText',
  info_read_title:     PFX + 'wavesInfo.readTitle',
  info_read_text:      PFX + 'wavesInfo.readText',
  info_height_title:   PFX + 'wavesInfo.heightTitle',
  info_height_text:    PFX + 'wavesInfo.heightText',
} as const;
