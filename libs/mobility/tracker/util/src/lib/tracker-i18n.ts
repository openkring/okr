import type { Signal } from '@angular/core';

/** Translation keys of the tracker (spec 1.121); the scope mirrors libs/mobility/tracker/feature. */
const PFX = '@mobility/tracker/feature.';

export const TRACKER_I18N_KEYS = {
  mode_plane: PFX + 'mode.plane',
  mode_ship: PFX + 'mode.ship',
  mode_bus: PFX + 'mode.bus',
  mode_train: PFX + 'mode.train',
  mode_car: PFX + 'mode.car',
  mode_bike: PFX + 'mode.bike',
  mode_foot: PFX + 'mode.foot',
  mode_row: PFX + 'mode.row',
  mode_ski: PFX + 'mode.ski',
  mode_motorbike: PFX + 'mode.motorbike',
  default_name: PFX + 'default_name',
  warning_whenInUseOnly: PFX + 'warning.whenInUseOnly',
  warning_locationDenied: PFX + 'warning.locationDenied',
  warning_motionDenied: PFX + 'warning.motionDenied',
  warning_notNative: PFX + 'warning.notNative',
  warning_notAvailable: PFX + 'warning.notAvailable',
  warning_startFailed: PFX + 'warning.startFailed',
  upload_error: PFX + 'upload_error',
  crew_title: PFX + 'crew.title',
  crew_recorded_by: PFX + 'crew.recorded_by',
  start_title: PFX + 'start.title',
  start_detect: PFX + 'start.detect',
  start_mode: PFX + 'start.mode',
  start_start: PFX + 'start.start',
  recording_pause: PFX + 'recording.pause',
  recording_resume: PFX + 'recording.resume',
  recording_stop: PFX + 'recording.stop',
  recording_distance: PFX + 'recording.distance',
  recording_points: PFX + 'recording.points',
  resume_title: PFX + 'resume.title',
  resume_continue: PFX + 'resume.continue',
  resume_finish: PFX + 'resume.finish',
  resume_open: PFX + 'resume.open',
  stop_empty: PFX + 'stop.empty',
  proposal_text: PFX + 'proposal.text', // single braces: {mode} — translateAll strips {{…}}
  proposal_accept: PFX + 'proposal.accept',
  proposal_dismiss: PFX + 'proposal.dismiss',
  list_title: PFX + 'list.title',
  list_empty: PFX + 'list.empty',
  list_not_uploaded: PFX + 'list.not_uploaded',
  list_retry_upload: PFX + 'list.retry_upload',
  list_rename: PFX + 'list.rename',
  list_rename_prompt: PFX + 'list.rename_prompt',
  list_delete: PFX + 'list.delete',
  list_delete_confirm: PFX + 'list.delete_confirm',
  list_share_gpx: PFX + 'list.share_gpx',
  section_change_mode: PFX + 'section.change_mode',
  section_split: PFX + 'section.split',
  section_merge: PFX + 'section.merge',
  section_detected: PFX + 'section.detected',
  section_split_mode: PFX + 'section.split_mode',
  page_title: PFX + 'page.title',
  warning_open_settings: PFX + 'warning.open_settings',
  detail_sections: PFX + 'detail.sections',
  detail_not_found: PFX + 'detail.not_found',
  detail_save_error: PFX + 'detail.save_error',
  detail_share_error: PFX + 'detail.share_error',
  elevation_title: PFX + 'elevation.title',
  elevation_gain: PFX + 'elevation.gain',
  elevation_loss: PFX + 'elevation.loss',
  elevation_terrain: PFX + 'elevation.terrain', // single braces: {provider}
  point_prev: PFX + 'point.prev',
  point_next: PFX + 'point.next',
  point_close: PFX + 'point.close',
  point_split: PFX + 'point.split',
  point_remove: PFX + 'point.remove',
  point_remove_spike: PFX + 'point.remove_spike',
  point_remove_confirm: PFX + 'point.remove_confirm',
  point_spike_confirm: PFX + 'point.spike_confirm', // single braces: {count}
  point_split_hint: PFX + 'point.split_hint',
  photos_title: PFX + 'photos.title',
  photos_hide: PFX + 'photos.hide',
  photos_show: PFX + 'photos.show',
  photos_hidden: PFX + 'photos.hidden',
  photos_hide_aria: PFX + 'photos.hide_aria', // single braces: {time}
  photos_show_aria: PFX + 'photos.show_aria', // single braces: {time}
  photos_limited: PFX + 'photos.limited',
  photos_denied: PFX + 'photos.denied',
  photos_remove: PFX + 'photos.remove',
  photos_remove_aria: PFX + 'photos.remove_aria', // single braces: {time}
  photos_remove_confirm: PFX + 'photos.remove_confirm',
  photos_search: PFX + 'photos.search',
  photos_search_added: PFX + 'photos.search_added', // single braces: {count}
  figure_steps: PFX + 'figure.steps', // single braces: {steps}
  figure_split_avg: PFX + 'figure.split_avg', // single braces: {split}
  figure_split_best: PFX + 'figure.split_best', // single braces: {split}
  figure_strokes: PFX + 'figure.strokes', // single braces: {strokes}
  figure_rate: PFX + 'figure.rate', // single braces: {rate}
  figure_rate_avg: PFX + 'figure.rate_avg', // single braces: {rate}
  figure_rate_max: PFX + 'figure.rate_max', // single braces: {rate}
  figure_per_stroke: PFX + 'figure.per_stroke', // single braces: {m}
  calibration_title: PFX + 'calibration.title',
  calibration_toggle: PFX + 'calibration.toggle',
  calibration_share: PFX + 'calibration.share',
  calibration_placement: PFX + 'calibration.placement',
  calibration_bag: PFX + 'calibration.bag',
  calibration_mounted: PFX + 'calibration.mounted',
  calibration_counted: PFX + 'calibration.counted',
  calibration_empty: PFX + 'calibration.empty',
  calibration_check: PFX + 'calibration.check',
  calibration_close: PFX + 'calibration.close',
  calibration_check_result: PFX + 'calibration.check_result', // single braces: {ts}, {native}
  photos_search_added_one: PFX + 'photos.search_added_one',
  photos_search_none: PFX + 'photos.search_none',
  link_preset: PFX + 'link.preset', // single braces: {trip}
  link_choose: PFX + 'link.choose',
  link_without: PFX + 'link.without',
  link_remove: PFX + 'link.remove',
  link_taken: PFX + 'link.taken', // single braces: {name}
  link_unavailable: PFX + 'link.unavailable',
  link_connect: PFX + 'link.connect',
  link_choose_title: PFX + 'link.choose_title',
  link_none_found: PFX + 'link.none_found',
  link_linked: PFX + 'link.linked', // single braces: {trip}
  link_linked_unknown: PFX + 'link.linked_unknown',
  link_unlink: PFX + 'link.unlink',
  link_unlink_confirm: PFX + 'link.unlink_confirm',
  link_done: PFX + 'link.done',
  link_offline: PFX + 'link.offline',
  link_pending: PFX + 'link.pending',
  link_taken_track: PFX + 'link.taken_track', // single braces: {track}, {name}
  link_unavailable_track: PFX + 'link.unavailable_track', // single braces: {track}
  link_delete_date: PFX + 'link.delete_date', // single braces: {date}
  link_delete_open: PFX + 'link.delete_open',
  detail_delete_date: PFX + 'detail.delete_date', // single braces: {date}
  journal_send: PFX + 'journal.send',
  journal_prepare: PFX + 'journal.prepare',
  journal_choose_title: PFX + 'journal.choose_title',
  journal_choose_send: PFX + 'journal.choose_send',
  journal_untitled: PFX + 'journal.untitled',
  journal_none: PFX + 'journal.none',
  journal_none_offline: PFX + 'journal.none_offline',
  journal_preparing: PFX + 'journal.preparing',
  journal_already: PFX + 'journal.already',
  journal_waiting: PFX + 'journal.waiting',
  journal_sent: PFX + 'journal.sent',
  journal_photos_skipped: PFX + 'journal.photos_skipped', // single braces: {count}
  journal_searching: PFX + 'journal.searching',
  journal_sending: PFX + 'journal.sending', // single braces: {names}
  journal_delivered: PFX + 'journal.delivered',
  journal_stopped: PFX + 'journal.stopped',
  journal_stop: PFX + 'journal.stop',
  journal_no_secret: PFX + 'journal.no_secret',
  journal_busy: PFX + 'journal.busy',
  journal_error: PFX + 'journal.error',
  journal_prepare_title: PFX + 'journal.prepare_title',
  journal_prepare_offline: PFX + 'journal.prepare_offline',
  journal_preparing_journals: PFX + 'journal.preparing_journals',
  journal_ready: PFX + 'journal.ready',
  journal_not_ready: PFX + 'journal.not_ready',
  journal_prepare_hint: PFX + 'journal.prepare_hint',
  journal_waiting_count: PFX + 'journal.waiting_count', // single braces: {count}
  journal_ok: PFX + 'journal.ok',
  journal_photos_waiting: PFX + 'journal.photos_waiting', // single braces: {count}
  journal_discard: PFX + 'journal.discard',
  journal_discard_title: PFX + 'journal.discard_title',
  journal_discard_button: PFX + 'journal.discard_button',
  journal_refused: PFX + 'journal.refused', // single braces: {count}
  common_save: PFX + 'common.save',
  common_cancel: PFX + 'common.cancel',
} satisfies Record<string, string>;

export type TrackerI18n = { [K in keyof typeof TRACKER_I18N_KEYS]: Signal<string> };
