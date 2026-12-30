import type { Signal } from '@angular/core';
import type { TransportMode } from '@okr/shared-models';

/**
 * Scope prefix. It must mirror the path of the lib that SHIPS the JSON bundle
 * (`libs/content/diary/feature/src/i18n/`), not the lib that declares the keys — Transloco
 * fetches `assets/i18n/content/diary/feature/<lang>.json` from exactly this string.
 */
const PFX = '@content/diary/feature.';

export const DIARY_I18N_KEYS = {
  title:                  PFX + 'title',

  // ─── the two reference lists ─────────────────────────────────────────────────
  locations_title:        PFX + 'locations.title',
  locations_hint:         PFX + 'locations.hint',
  locations_action:       PFX + 'locations.action',
  persons_title:          PFX + 'persons.title',
  persons_hint:           PFX + 'persons.hint',
  persons_action:         PFX + 'persons.action',

  reference_search:       PFX + 'reference.search',
  reference_filter_all:        PFX + 'reference.filter.all',
  reference_filter_resolved:   PFX + 'reference.filter.resolved',
  reference_filter_unresolved: PFX + 'reference.filter.unresolved',
  reference_empty:        PFX + 'reference.empty',
  reference_unresolved:   PFX + 'reference.unresolved',

  usage_title:            PFX + 'usage.title',
  usage_empty:            PFX + 'usage.empty',
  usage_untitled:         PFX + 'usage.untitled',

  // ─── actions ─────────────────────────────────────────────────────────────────
  location_edit:          PFX + 'location.edit',
  location_add:           PFX + 'location.add',
  location_map:           PFX + 'location.map',
  person_edit:            PFX + 'person.edit',
  person_add:             PFX + 'person.add',
  person_map:             PFX + 'person.map',
  show_diaries:           PFX + 'show.diaries',

  person_duplicate_hint:  PFX + 'person.duplicateHint',

  update_conf:            PFX + 'update.conf',
  update_error:           PFX + 'update.error',

  loading:                PFX + 'loading',

  // ─── the author's own list, view and form (Teilprojekt 3) ─────────────────
  plural:                 PFX + 'plural',
  singular:               PFX + 'singular',
  list_empty:             PFX + 'list.empty',
  list_all_years_hint:    PFX + 'list.allYearsHint',
  list_period:            PFX + 'list.period',
  list_all_years:         PFX + 'list.allYears',
  list_month:             PFX + 'list.month',
  list_all_months:        PFX + 'list.allMonths',
  add:                    PFX + 'actions.add',
  view:                   PFX + 'actions.view',
  edit:                   PFX + 'actions.edit',
  open_drive:             PFX + 'actions.openDrive',
  weather_refresh:        PFX + 'actions.weatherRefresh',
  create_conf:            PFX + 'create.conf',
  create_error:           PFX + 'create.error',
  create_exists:          PFX + 'create.exists',
  create_pick_date:       PFX + 'create.pickDate',
  create_exists_title:    PFX + 'create.existsTitle',
  create_exists_message:  PFX + 'create.existsMessage',
  create_exists_edit:     PFX + 'create.existsEdit',
  save:                   '@save.label',

  state_all:              PFX + 'state.all',
  state_final:            PFX + 'state.final',
  state_draft:            PFX + 'state.draft',
  state_placeholder:      PFX + 'state.placeholder',
  scope_day:              PFX + 'scope.day',
  scope_month:            PFX + 'scope.month',
  scope_year:             PFX + 'scope.year',

  form_title_label:       PFX + 'form.title.label',
  form_title_placeholder: PFX + 'form.title.placeholder',
  form_scope_label:       PFX + 'form.scope.label',
  form_date_label:        PFX + 'form.date.label',
  form_year_label:        PFX + 'form.year.label',
  form_month_label:       PFX + 'form.month.label',
  form_status_label:      PFX + 'form.status.label',
  form_status_helper:     PFX + 'form.status.helper',
  form_text_label:        PFX + 'form.text.label',
  form_text_placeholder:  PFX + 'form.text.placeholder',
  form_done_label:        PFX + 'form.done.label',
  form_done_placeholder:  PFX + 'form.done.placeholder',
  form_locations_label:   PFX + 'form.locations.label',
  form_locations_select:  PFX + 'form.locations.select',
  form_locations_main:    PFX + 'form.locations.main',
  form_people_label:      PFX + 'form.people.label',
  form_people_select:     PFX + 'form.people.select',
  form_events_label:      PFX + 'form.events.label',
  form_trip_label:        PFX + 'form.trip.label',
  form_trip_select:       PFX + 'form.trip.select',
  form_trip_none:         PFX + 'form.trip.none',

  weather_line_none:      PFX + 'weather.none',
  weather_draft_hint:     PFX + 'weather.draftHint',
  weather_no_coords:      PFX + 'weather.noCoords',
  weather_conf:           PFX + 'weather.conf',

  archive_year_header:    PFX + 'archive.yearHeader',
  archive_year_placeholder: PFX + 'archive.yearPlaceholder',
  archive_year_invalid:   PFX + 'archive.yearInvalid',
  archive_checking:       PFX + 'archive.checking',
  archive_exporting:      PFX + 'archive.exporting',
  archive_dry_run:        PFX + 'archive.dryRun',
  archive_nothing:        PFX + 'archive.nothing',
  archive_done_header:    PFX + 'archive.doneHeader',
  archive_done:           PFX + 'archive.done',
  archive_failed:         PFX + 'archive.failed',
  images_in_drive:        PFX + 'view.imagesInDrive',
  view_done_title:        PFX + 'view.doneTitle',
  view_untitled:          PFX + 'view.untitled',
  nav_prev:               PFX + 'view.navPrev',
  nav_next:               PFX + 'view.navNext',
  nav_up:                 PFX + 'view.navUp',
  media_load_failed:      PFX + 'view.mediaLoadFailed',
  media_reload:           PFX + 'view.mediaReload',

  // ─── recorded tracks (spec 1.121 §7) — the diary's own copy, so no diary app needs the tracker scope ───
  track_mode_plane:       PFX + 'track.mode.plane',
  track_mode_ship:        PFX + 'track.mode.ship',
  track_mode_bus:         PFX + 'track.mode.bus',
  track_mode_train:       PFX + 'track.mode.train',
  track_mode_car:         PFX + 'track.mode.car',
  track_mode_bike:        PFX + 'track.mode.bike',
  track_mode_foot:        PFX + 'track.mode.foot',
  track_mode_row:         PFX + 'track.mode.row',
  track_mode_ski:         PFX + 'track.mode.ski',
  track_mode_motorbike:   PFX + 'track.mode.motorbike',
  track_photos:           PFX + 'track.photos',
  track_sections:         PFX + 'track.sections',
  track_hidden:           PFX + 'track.hidden',
  track_detected:         PFX + 'track.detected',
  track_steps:            PFX + 'track.steps',      // single braces: {steps}
  track_split_avg:        PFX + 'track.split_avg',  // single braces: {split}
  track_split_best:       PFX + 'track.split_best', // single braces: {split}
  track_strokes:          PFX + 'track.strokes',    // single braces: {strokes}
  track_rate_avg:         PFX + 'track.rate_avg',   // single braces: {rate}
  track_rate_max:         PFX + 'track.rate_max',   // single braces: {rate}
  track_per_stroke:       PFX + 'track.per_stroke', // single braces: {m}
  track_view_total:       PFX + 'track.view.total',
  track_view_points:      PFX + 'track.view.points',
  track_view_photos:      PFX + 'track.view.photos',
  track_view_time:        PFX + 'track.view.time',
  track_view_distance:    PFX + 'track.view.distance',
  track_view_speed:       PFX + 'track.view.speed',
  track_view_steps:       PFX + 'track.view.steps',
  track_view_photos_title: PFX + 'track.view.photosTitle',
  track_view_rename:      PFX + 'track.view.rename',
  track_view_rename_prompt: PFX + 'track.view.renamePrompt',
  track_view_rename_failed: PFX + 'track.view.renameFailed',
  track_view_remove:      PFX + 'track.view.remove',
  track_view_remove_confirm: PFX + 'track.view.removeConfirm',
  track_view_remove_failed: PFX + 'track.view.removeFailed',
  track_view_map_label:   PFX + 'track.view.mapLabel',
  track_view_photo_show:  PFX + 'track.view.photoShow', // single braces: {time}
  track_view_map_note:    PFX + 'track.view.mapNote',

  jass_draw:              PFX + 'jass.draw',
  jass_match:             PFX + 'jass.match',
  jass_close:             PFX + 'jass.close',
  jass_clear:             PFX + 'jass.clear',
  jass_rout:              PFX + 'jass.rout',
  jass_schneider:         PFX + 'jass.schneider',

  // ─── albums, trips and date ranges (spec 1.114 §4) ─────────────────────────────
  albums_edit:            PFX + 'albums.edit',
  albums_add:             PFX + 'albums.add',
  albums_title_label:     PFX + 'albums.title.label',
  albums_title_placeholder: PFX + 'albums.title.placeholder',
  albums_slug_label:      PFX + 'albums.slug.label',
  albums_slug_helper:     PFX + 'albums.slug.helper',
  albums_person_label:    PFX + 'albums.person.label',
  albums_person_select:   PFX + 'albums.person.select',
  albums_location_label:  PFX + 'albums.location.label',
  albums_location_select: PFX + 'albums.location.select',
  albums_trip_edit:       PFX + 'albums.trip.edit',
  albums_trip_add:        PFX + 'albums.trip.add',
  albums_trip_name:       PFX + 'albums.trip.name',
  albums_range_from:      PFX + 'albums.range.from',
  albums_range_to:        PFX + 'albums.range.to',
  albums_title:           PFX + 'albums.modalTitle',
  albums_seg_event:       PFX + 'albums.segment.event',
  albums_seg_person:      PFX + 'albums.segment.person',
  albums_seg_location:    PFX + 'albums.segment.location',
  albums_seg_trip:        PFX + 'albums.segment.trip',
  albums_seg_tag:         PFX + 'albums.segment.tag',
  albums_seg_date:        PFX + 'albums.segment.date',
  albums_seg_track:       PFX + 'albums.segment.track',
  albums_track_all:       PFX + 'albums.trackAll',
  albums_search:          PFX + 'albums.search',
  albums_empty:           PFX + 'albums.empty',
  albums_apply:           PFX + 'albums.apply',
  albums_archive:         PFX + 'albums.archive',
  albums_open_trip:       PFX + 'albums.openTrip',
  albums_filter_from:     PFX + 'albums.filter.from',
  albums_filter_to:       PFX + 'albums.filter.to',
  albums_filter_clear:    PFX + 'albums.filter.clear',
  albums_applies_to:      PFX + 'albums.appliesTo',
  albums_load_failed:     PFX + 'albums.loadFailed',
  albums_action_failed:   PFX + 'albums.actionFailed',
  albums_create_conf:     PFX + 'albums.create.conf',
  albums_create_error:    PFX + 'albums.create.error',
  albums_exists:          PFX + 'albums.exists',
  albums_update_conf:     PFX + 'albums.update.conf',
  albums_update_error:    PFX + 'albums.update.error',
  albums_trip_create_conf:  PFX + 'albums.trip.create.conf',
  albums_trip_create_error: PFX + 'albums.trip.create.error',
  albums_trip_update_conf:  PFX + 'albums.trip.update.conf',
  albums_trip_update_error: PFX + 'albums.trip.update.error',

  // «Automatische Einträge» (spec 1.245)
  automation_title:             PFX + 'automation.title',
  automation_entry_label:       PFX + 'automation.entry.label',
  automation_entry_helper:      PFX + 'automation.entry.helper',
  automation_entry_time:        PFX + 'automation.entry.time',
  automation_location_label:    PFX + 'automation.location.label',
  automation_location_helper:   PFX + 'automation.location.helper',
  automation_location_morning:  PFX + 'automation.location.morning',
  automation_location_evening:  PFX + 'automation.location.evening',
  automation_timezone:          PFX + 'automation.timezone',
  automation_saved:             PFX + 'automation.saved',
  automation_save_failed:       PFX + 'automation.saveFailed',
  automation_load_failed:       PFX + 'automation.loadFailed',

  // the trip page (spec 1.114 §6)
  trip_day:               PFX + 'trip.day',
  trip_days:              PFX + 'trip.days',
  trip_show_entries:      PFX + 'trip.showEntries',
  trip_map:               PFX + 'trip.map',
  trip_no_points:         PFX + 'trip.noPoints',
  trip_notes:             PFX + 'trip.notes',
  trip_not_found:         PFX + 'trip.notFound',

  // ─── a free-text place becomes a location (spec 1.178 §5, §6.3) ─────────────────
  locationSearch_title:   PFX + 'locationSearch.title',
  locationSearch_intro:   PFX + 'locationSearch.intro',        // single braces: {label}
  locationSearch_saved:   PFX + 'locationSearch.saved',
  locationSearch_new:     PFX + 'locationSearch.new',
  locationSearch_manual:  PFX + 'locationSearch.manual',
  locationSearch_empty:   PFX + 'locationSearch.empty',
  locationSearch_link:    PFX + 'locationSearch.link',
  locationSearch_municipality: PFX + 'locationSearch.municipality',
  locationSearch_distance: PFX + 'locationSearch.distance',    // single braces: {km}
  locationSearch_searchLabel: PFX + 'locationSearch.searchLabel',
  locationSearch_shared: PFX + 'locationSearch.shared',
  locationSearch_sharedGone: PFX + 'locationSearch.sharedGone',
  locationLink_ask:       PFX + 'locationLink.ask',            // single braces: {label} {count}
  locationLink_one:       PFX + 'locationLink.one',
  locationLink_all:       PFX + 'locationLink.all',            // single braces: {count}
  locationLink_done:      PFX + 'locationLink.done',           // single braces: {name} {count} — new location, several days
  locationLink_doneOne:   PFX + 'locationLink.doneOne',        // single braces: {name} — new location, this day
  locationLink_linked:    PFX + 'locationLink.linked',         // single braces: {name} {count} — saved location, several days
  locationLink_linkedOne: PFX + 'locationLink.linkedOne',      // single braces: {name} — saved location, this day

  ok:                     '@ok',
  cancel:                 '@cancel',
  copy_conf:              '@copy.conf',
} satisfies Record<string, string>;

export type DiaryI18n = { [K in keyof typeof DIARY_I18N_KEYS]: Signal<string> };

/** «Rudern» for `row` from the diary's own labels; the mode itself while they are missing. */
export function diaryTrackModeLabel(i18n: DiaryI18n, mode: TransportMode): string {
  return i18n[`track_mode_${mode}`]?.() || mode;
}
