// type-only: @okr/trip-util is bundled into the Cloud Functions, which must never pull @angular/core
import type { Signal } from '@angular/core';

const PFX = '@geo/trip/feature.export.';

/** Labels of the Logbuch export (spec 1.252). */
export const TRIP_EXPORT_I18N_KEYS = {
  title:              PFX + 'title',

  // form
  period_year:        PFX + 'period.year',
  period_comparison:  PFX + 'period.comparison',
  year:               PFX + 'year',
  list_type:          PFX + 'listType.label',
  list_boats:         PFX + 'listType.boats',
  list_members:       PFX + 'listType.members',
  list_trips:         PFX + 'listType.trips',
  list_trips_hint:    PFX + 'listType.trips_hint',
  all_boats:          PFX + 'filter.all_boats',
  all_persons:        PFX + 'filter.all_persons',
  select:             PFX + 'filter.select',
  select_boat:        PFX + 'filter.select_boat',
  clear:              PFX + 'filter.clear',
  format:             PFX + 'format.label',
  format_csv:         PFX + 'format.csv',
  format_json:        PFX + 'format.json',
  format_png:         PFX + 'format.png',
  format_png_hint:    PFX + 'format.png_hint',
  file:               PFX + 'file',
  download:           PFX + 'download',

  // result
  preparing:          PFX + 'result.preparing',
  ready:              PFX + 'result.ready',
  save_file:          PFX + 'result.save',
  empty:              PFX + 'result.empty',
  error:              PFX + 'result.error',
  failed:             PFX + 'result.failed',

  // file contents
  chart_title_suffix: PFX + 'chart_title_suffix',
  col_boat:           PFX + 'col.boat',
  col_boatType:       PFX + 'col.boatType',
  col_person:         PFX + 'col.person',
  col_km:             PFX + 'col.km',
  col_trips:          PFX + 'col.trips',
  col_total:          PFX + 'col.total',
  col_startDate:      PFX + 'col.startDate',
  col_startTime:      PFX + 'col.startTime',
  col_endDate:        PFX + 'col.endDate',
  col_endTime:        PFX + 'col.endTime',
  col_crew:           PFX + 'col.crew',
  col_cox:            PFX + 'col.cox',
  col_destination:    PFX + 'col.destination',
  col_state:          PFX + 'col.state',
  col_notes:          PFX + 'col.notes',
} satisfies Record<string, string>;

export type TripExportI18n = { [K in keyof typeof TRIP_EXPORT_I18N_KEYS]: Signal<string> };
