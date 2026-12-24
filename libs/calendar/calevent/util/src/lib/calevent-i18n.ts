import { Signal } from '@angular/core';

const PFX = '@calendar/calevent/feature.';

export const CALEVENT_I18N_KEYS = {
  calevent:                   PFX + 'calevent',
  calevents:                  PFX + 'calevents',
  empty:                      PFX + 'empty',

  // 1.197: the list is a timeline (range line, load rows, «Gehe zu Datum»)
  range_line:                 PFX + 'range.line',
  range_earlier:              PFX + 'range.earlier',
  range_later:                PFX + 'range.later',
  range_goto:                 PFX + 'range.goto',
  range_empty:                PFX + 'range.empty',
  range_search_later:         PFX + 'range.search_later',
  range_search_earlier:       PFX + 'range.search_earlier',
  // toast after saving an event outside the list range
  saved_outside_range:        PFX + 'range.saved_outside',
  range_show:                 PFX + 'range.show',
  range_close:                PFX + 'range.close',

  // footer count of an uncapped event: '20 Teilnehmende'
  attendance_accepted_count:  PFX + 'attendance.accepted_count',
  attendance_attendees:       PFX + 'attendance.attendees',
  attendance_helper:          PFX + 'attendance.helper',
  attendance_add:             PFX + 'attendance.add',
  attendance_exists:          PFX + 'attendance.exists',
  attendance_empty:           PFX + 'attendance.empty',
  // tooltip on the 'remove' icon: An-/Abmeldung is not offered for this event
  attendance_not_possible:    PFX + 'attendance.not_possible',
  // the organiser changes someone else's attendance (invitation_* is the first-person variant)
  attendance_subscribe:       PFX + 'attendance.subscribe',
  attendance_unsubscribe:     PFX + 'attendance.unsubscribe',
  // the participant cap: the divider above the waiting list, the footer counts, and the toast a
  // user gets when their sign-up lands on the waiting list instead of in the event
  attendance_waitlist:        PFX + 'attendance.waitlist',
  attendance_waitlist_hint:   PFX + 'attendance.waitlist_hint',
  attendance_confirmed_count: PFX + 'attendance.confirmed_count',
  attendance_waiting_count:   PFX + 'attendance.waiting_count',

  create:                     PFX + 'create.label',
  create_conf:                PFX + 'create.conf',
  create_duplicate:           PFX + 'create.duplicate',
  create_error:               PFX + 'create.error',
  // shown when a user opens 'Termin erfassen' on a calendar they may not write to
  create_no_permission:       PFX + 'create.no_permission',
  // the personal-event banner + title on '/calevent/my'
  create_personal:            PFX + 'create.personal.label',
  create_personal_hint:       PFX + 'create.personal.hint',

  delete:                     PFX + 'delete.label',
  delete_confirm:             PFX + 'delete.confirm',
  delete_conf:                PFX + 'delete.conf',
  delete_error:               PFX + 'delete.error',
  delete_series_label:        PFX + 'delete.series.label',
  delete_series_confirm:      PFX + 'delete.series.confirm',
  delete_series_conf:         PFX + 'delete.series.conf',
  delete_series_error:        PFX + 'delete.series.error',
  delete_series_intro:        PFX + 'delete.series.intro',
  delete_series_current:      PFX + 'delete.series.current',
  delete_series_future:       PFX + 'delete.series.future',
  delete_series_all:          PFX + 'delete.series.all',

  download_ics:               PFX + 'download.ics',

  // freezing the whole event (as opposed to invitation_lock, which only freezes invitation responses)
  lock_label:                 PFX + 'lock.label',
  lock_confirm:               PFX + 'lock.confirm',
  lock_conf:                  PFX + 'lock.conf',
  unlock_label:               PFX + 'unlock.label',
  unlock_confirm:             PFX + 'unlock.confirm',
  unlock_conf:                PFX + 'unlock.conf',
  locked_title:                PFX + 'locked.title',
  locked_hint:                 PFX + 'locked.hint',
  locked_banner:               PFX + 'locked.banner',
  // tooltip on the unseen-activity badge (list + dashboard)
  activity_unseen:             PFX + 'activity.unseen',

  cancel_event:               PFX + 'cancelEvent.label',
  cancel_event_placeholder:   PFX + 'cancelEvent.placeholder',
  cancel_event_banner:        PFX + 'cancelEvent.banner',
  cancel_event_conf:          PFX + 'cancelEvent.conf',
  // §1.5 — a cancellation with a reason offers to post it as a comment on the event
  cancel_event_intro:         PFX + 'cancelEvent.intro',
  cancel_event_inform:        PFX + 'cancelEvent.inform',

  copy:                       PFX + 'copy.label',

  // 'Link zum Termin kopieren' — Kurzlink über den Alias-Service
  copy_link:                  PFX + 'copyLink.label',
  copy_link_conf:             PFX + 'copyLink.conf',
  copy_link_error:            PFX + 'copyLink.error',

  // 'Email Adressen kopieren' — organisers, eventAdmin, privileged; picks the attendee categories first
  copy_emails:                PFX + 'copyEmails.label',
  copy_emails_none:           PFX + 'copyEmails.none',
  copy_emails_title:          PFX + 'copyEmails.title',
  copy_emails_intro:          PFX + 'copyEmails.intro',
  copy_emails_copy:           PFX + 'copyEmails.copy',
  copy_emails_conf:           PFX + 'copyEmails.conf',
  copy_emails_no_email:       PFX + 'copyEmails.noEmail',
  copy_emails_confirmed:      PFX + 'copyEmails.confirmed',
  copy_emails_waiting:        PFX + 'copyEmails.waiting',
  copy_emails_invited:        PFX + 'copyEmails.invited',
  copy_emails_declined:       PFX + 'copyEmails.declined',

  filter_all:                 PFX + 'filter.all',

  // the form's structure: the toolbar toggle for the advanced fields and the section headings
  form_advanced_label:        PFX + 'form.advanced.label',
  form_section_what:          PFX + 'form.section.what',
  form_section_when:          PFX + 'form.section.when',
  form_section_where:         PFX + 'form.section.where',
  form_section_who:           PFX + 'form.section.who',
  form_section_organisation:  PFX + 'form.section.organisation',
  // the chips that reveal / clear the url/urlLabel pair
  form_link_add:              PFX + 'form.link.add',
  form_link_remove:           PFX + 'form.link.remove',
  // the labelled '+ Person' button of the organiser card
  form_person_add:            PFX + 'form.person.add',
  // the field labels of the two selects (the categories carry them, the select needs them explicitly)
  type_label:                 PFX + 'calevent_type.label',
  periodicity_label:          PFX + 'periodicity.name',

  // the switch that reveals the series configuration (periodicity + repeatUntilDate)
  recurring_label:            PFX + 'recurring.label',
  recurring_helper:           PFX + 'recurring.helper',
  // the plain-text result of the current series settings ('Ergibt 11 Termine, ...')
  series_preview_empty:       PFX + 'series.preview_empty',
  series_preview_max:         PFX + 'series.preview_max',
  weekday_1:                  PFX + 'weekday.abbreviation.monday',
  weekday_2:                  PFX + 'weekday.abbreviation.tuesday',
  weekday_3:                  PFX + 'weekday.abbreviation.wednesday',
  weekday_4:                  PFX + 'weekday.abbreviation.thursday',
  weekday_5:                  PFX + 'weekday.abbreviation.friday',
  weekday_6:                  PFX + 'weekday.abbreviation.saturday',
  weekday_7:                  PFX + 'weekday.abbreviation.sunday',
  series_preview:             PFX + 'series.preview',

  // "Kalender & Einladungen" explainer (CalEventInfoModal)
  info_title:                     PFX + 'info.title',
  info_intro:                     PFX + 'info.intro',
  info_timeline_title:            PFX + 'info.timeline.title',
  info_timeline_text:             PFX + 'info.timeline.text',

  info_views_title:               PFX + 'info.views.title',
  info_views_text:                PFX + 'info.views.text',
  info_views_col_view:            PFX + 'info.views.col.view',
  info_views_col_shows:           PFX + 'info.views.col.shows',
  info_views_dashboard:           PFX + 'info.views.dashboard.label',
  info_views_dashboard_text:      PFX + 'info.views.dashboard.text',
  info_views_invitations:         PFX + 'info.views.invitations.label',
  info_views_invitations_text:    PFX + 'info.views.invitations.text',
  info_views_personal:            PFX + 'info.views.personal.label',
  info_views_personal_text:       PFX + 'info.views.personal.text',
  info_views_group:               PFX + 'info.views.group.label',
  info_views_group_text:          PFX + 'info.views.group.text',

  info_types_title:               PFX + 'info.types.title',
  info_types_text:                PFX + 'info.types.text',
  info_types_col_calendar:        PFX + 'info.types.col.calendar',
  info_types_col_visibility:      PFX + 'info.types.col.visibility',
  info_types_col_create:          PFX + 'info.types.col.create',
  info_types_col_features:        PFX + 'info.types.col.features',
  info_types_personal:            PFX + 'info.types.personal.label',
  info_types_personal_visibility: PFX + 'info.types.personal.visibility',
  info_types_personal_create:     PFX + 'info.types.personal.create',
  info_types_personal_features:   PFX + 'info.types.personal.features',
  info_types_group:               PFX + 'info.types.group.label',
  info_types_group_visibility:    PFX + 'info.types.group.visibility',
  info_types_group_create:        PFX + 'info.types.group.create',
  info_types_group_features:      PFX + 'info.types.group.features',
  info_types_org:                 PFX + 'info.types.org.label',
  info_types_org_visibility:      PFX + 'info.types.org.visibility',
  info_types_org_create:          PFX + 'info.types.org.create',
  info_types_org_features:        PFX + 'info.types.org.features',
  info_types_public:              PFX + 'info.types.public.label',
  info_types_public_visibility:   PFX + 'info.types.public.visibility',
  info_types_public_create:       PFX + 'info.types.public.create',
  info_types_public_features:     PFX + 'info.types.public.features',

  info_invitations_title:         PFX + 'info.invitations.title',
  info_invitations_text:          PFX + 'info.invitations.text',
  info_invitations_open:          PFX + 'info.invitations.open.label',
  info_invitations_open_text:     PFX + 'info.invitations.open.text',
  info_invitations_closed:        PFX + 'info.invitations.closed.label',
  info_invitations_closed_text:   PFX + 'info.invitations.closed.text',
  info_invitations_respond:       PFX + 'info.invitations.respond',
  info_invitations_series:        PFX + 'info.invitations.series',

  info_symbols_title:             PFX + 'info.symbols.title',
  info_symbols_col_symbol:        PFX + 'info.symbols.col.symbol',
  info_symbols_col_meaning:       PFX + 'info.symbols.col.meaning',
  info_symbols_accepted:          PFX + 'info.symbols.accepted',
  info_symbols_declined:          PFX + 'info.symbols.declined',
  info_symbols_open:              PFX + 'info.symbols.open',

  info_note:                      PFX + 'info.note',

  info_open:                      PFX + 'info.open',

  courses_entry:                  PFX + 'courses.entry',
  courses_locked_remove:          PFX + 'courses.lockedRemove',
  courses_locked_add:             PFX + 'courses.lockedAdd',
  courses_locked_cancel:          PFX + 'courses.lockedCancel',
  courses_over:                   PFX + 'courses.over',

  quick_entry_label:          PFX + 'quickEntry.label',
  quick_entry_placeholder:    PFX + 'quickEntry.placeholder',
  quick_entry_date_missing:   PFX + 'quickEntry.dateMissing',

  schedule_title:             PFX + 'schedule.title',
  schedule_find:              PFX + 'schedule.find',
  schedule_close:             PFX + 'schedule.close.label',
  schedule_close_message:     PFX + 'schedule.close.message',
  schedule_optional_message:  PFX + 'schedule.optionalMessage',
  schedule_date_confirm:      PFX + 'schedule.date.confirm',
  schedule_view:              PFX + 'schedule.view',
  schedule_group_only:        PFX + 'schedule.groupOnly',
  schedule_start:             PFX + 'schedule.start',
  schedule_name_label:        PFX + 'schedule.name.label',
  schedule_name_placeholder:  PFX + 'schedule.name.placeholder',
  schedule_text_confirm:      PFX + 'schedule.text.confirm',
  schedule_text_label:        PFX + 'schedule.text.label',
  schedule_mode_date:         PFX + 'schedule.mode.date',
  schedule_mode_text:         PFX + 'schedule.mode.text',
  schedule_column_add:        PFX + 'schedule.column.add',
  schedule_column_remove:     PFX + 'schedule.column.remove',
  schedule_column_max:        PFX + 'schedule.column.max',
  schedule_column_count:      PFX + 'schedule.column.count',
  schedule_acceptances:       PFX + 'schedule.acceptances',
  schedule_pick_date:         PFX + 'schedule.pickDate',
  schedule_not_found:         PFX + 'schedule.notFound',
  schedule_no_room:           PFX + 'schedule.noRoom',
  schedule_publish_title:     PFX + 'schedule.publish.title',
  schedule_publish_hint:      PFX + 'schedule.publish.hint',
  schedule_publish_send:      PFX + 'schedule.publish.send',
  schedule_save_error:        PFX + 'schedule.saveError',
  schedule_response_saved:    PFX + 'schedule.responseSaved',
  schedule_comment_label:     PFX + 'schedule.comment.label',
  schedule_comment_placeholder: PFX + 'schedule.comment.placeholder',

  // 'Ein Termin suchen' vs 'Mehrere Termine festlegen' — chosen in the draft, drives the close flow
  schedule_mode_single:       PFX + 'schedule.mode.single',
  schedule_mode_multiple:     PFX + 'schedule.mode.multiple',
  // multi-select close: a checkbox per date header instead of the per-column 'pick this date' button
  schedule_pick_dates:        PFX + 'schedule.pickDates',
  schedule_close_multi_message: PFX + 'schedule.close.multiMessage',
  // the date picker: full-day by default, an explicit time only when 'Zeit angeben' is ticked
  schedule_with_time:         PFX + 'schedule.withTime',
  schedule_time_label:        PFX + 'schedule.time.label',
  // the periodicity of a poll-born series is locked — its dates are irregular
  poll_series_helper:         PFX + 'pollSeries.helper',

  // «Einsatz erfassen» of a trainer (spec 1.167 §7.3)
  work_record:                PFX + 'work.record',
  work_edit:                  PFX + 'work.edit',
  work_error:                 PFX + 'work.error',

  // tabular attendance view of a whole calevent series (subscribe/unsubscribe per occurrence)
  series_view:                PFX + 'series.view',
  series_title:               PFX + 'series.title',
  series_subscribe_all:       PFX + 'series.subscribeAll',
  series_unsubscribe_all:     PFX + 'series.unsubscribeAll',
  series_not_found:           PFX + 'series.notFound',
  series_save_error:          PFX + 'series.saveError',
  // confirm before shortening a series drops occurrences whose attendance a trainer has confirmed; {dates}
  series_archive_confirmed_warning: PFX + 'series.archiveConfirmedWarning',

  update:                     PFX + 'update.label',
  update_conf:                PFX + 'update.conf',
  update_error:               PFX + 'update.error',
  update_series_label:        PFX + 'update.series.label',
  update_series_conf:         PFX + 'update.series.conf',
  update_series_error:        PFX + 'update.series.error',
  update_series_intro:        PFX + 'update.series.intro',
  update_series_current:      PFX + 'update.series.current',
  update_series_future:       PFX + 'update.series.future',
  update_series_all:          PFX + 'update.series.all',

  view:                       PFX + 'view.label',
  view_album:                 PFX + 'view.album',

  invite_message_placeholder: PFX + 'invite.message.placeholder',
  invite_message_label:       PFX + 'invite.message.label',
  invite_message_helper:      PFX + 'invite.message.helper',
  invite_persons:             PFX + 'invite.persons.label',
  invite_persons_title:       PFX + 'invite.persons.title',
  invite_persons_short_title: PFX + 'invite.persons.short_title',
  invite_persons_select:      PFX + 'invite.persons.select',
  invite_persons_send:        PFX + 'invite.persons.send',
  invite_persons_conf:        PFX + 'invite.persons.conf',
  invite_persons_error:       PFX + 'invite.persons.error',
  invite_guest:              PFX + 'invite.guest.label',
  invite_guest_title:        PFX + 'invite.guest.title',
  invite_guest_short_title:  PFX + 'invite.guest.short_title',
  invite_guest_send:         PFX + 'invite.guest.send',
  first_name_label:          PFX + 'invite.guest.first_name',
  last_name_label:           PFX + 'invite.guest.last_name',
  email_label:               PFX + 'invite.guest.email',
  invite_guest_message_helper: PFX + 'invite.guest.message_helper',
  invite_guest_conf:         PFX + 'invite.guest.conf',
  invite_guest_already:      PFX + 'invite.guest.already',
  invite_guest_event_over:   PFX + 'invite.guest.over',
  invite_guest_not_allowed:  PFX + 'invite.guest.not_allowed',
  invite_guest_limit:        PFX + 'invite.guest.limit',
  invite_guest_error:        PFX + 'invite.guest.error',

  invitation_pending:         PFX + 'invitation.pending',
  invitation_update:          PFX + 'invitation.update.label',
  invitation_update_conf:     PFX + 'invitation.update.conf',
  invitation_update_error:    PFX + 'invitation.update.error',
  invitation_subscribe:       PFX + 'invitation.subscribe',
  invitation_unsubscribe:     PFX + 'invitation.unsubscribe',

  invitation_lock:                     PFX + 'invitation.lock.label',
  invitation_lock_confirm:             PFX + 'invitation.lock.confirm',
  invitation_lock_conf:                PFX + 'invitation.lock.conf',
  invitation_unlock:                   PFX + 'invitation.unlock.label',
  invitation_unlock_confirm:           PFX + 'invitation.unlock.confirm',
  invitation_unlock_conf:              PFX + 'invitation.unlock.conf',
  invitation_locked_title:             PFX + 'invitation.locked.title',
  invitation_locked_hint:              PFX + 'invitation.locked.hint',

  wda_monday:                 PFX + 'weekday.abbreviation.monday',
  wda_tuesday:                PFX + 'weekday.abbreviation.tuesday',
  wda_wednesday:              PFX + 'weekday.abbreviation.wednesday',
  wda_thursday:               PFX + 'weekday.abbreviation.thursday',
  wda_friday:                 PFX + 'weekday.abbreviation.friday',
  wda_saturday:               PFX + 'weekday.abbreviation.saturday',
  wda_sunday:                 PFX + 'weekday.abbreviation.sunday',

  wdn_monday:                 PFX + 'weekday.name.monday',
  wdn_tuesday:                PFX + 'weekday.name.tuesday',
  wdn_wednesday:              PFX + 'weekday.name.wednesday',
  wdn_thursday:               PFX + 'weekday.name.thursday',
  wdn_friday:                 PFX + 'weekday.name.friday',
  wdn_saturday:               PFX + 'weekday.name.saturday',
  wdn_sunday:                 PFX + 'weekday.name.sunday',

  january:                    PFX + 'month.january',
  february:                   PFX + 'month.february',
  march:                      PFX + 'month.march',
  april:                      PFX + 'month.april',
  may:                        PFX + 'month.may',
  june:                       PFX + 'month.june',
  july:                       PFX + 'month.july',
  august:                     PFX + 'month.august',
  september:                  PFX + 'month.september',
  october:                    PFX + 'month.october',
  november:                   PFX + 'month.november',
  december:                   PFX + 'month.december',

  periodicity_name:                 PFX + 'periodicity.name',
  periodicity_once:                 PFX + 'periodicity.once.label',
  periodicity_once_description:     PFX + 'periodicity.once.description',
  periodicity_daily:                PFX + 'periodicity.daily.label',
  periodicity_daily_description:    PFX + 'periodicity.daily.description',
  periodicity_workdays:             PFX + 'periodicity.workdays.label',
  periodicity_workdays_description: PFX + 'periodicity.workdays.description',
  periodicity_weekly:               PFX + 'periodicity.weekly.label',
  periodicity_weekly_description:   PFX + 'periodicity.weekly.description',
  periodicity_biweekly:             PFX + 'periodicity.biweekly.label',
  periodicity_biweekly_description: PFX + 'periodicity.biweekly.description',
  periodicity_monthly:              PFX + 'periodicity.monthly.label',
  periodicity_monthly_description:  PFX + 'periodicity.monthly.description',
  periodicity_quarterly:            PFX + 'periodicity.quarterly.label',
  periodicity_quarterly_description: PFX + 'periodicity.quarterly.description',
  periodicity_yearly:               PFX + 'periodicity.yearly.label',
  periodicity_yearly_description:   PFX + 'periodicity.yearly.description',

  list_header_name:               PFX + 'list.header.name',
  list_header_duration:           PFX + 'list.header.duration',
  list_header_year:               PFX + 'list.header.year',
  list_header_responsible:        PFX + 'list.header.responsible',
  list_header_location:           PFX + 'list.header.location',
  list_header_description:        PFX + 'list.header.description',

  as_title:                       '@actionsheet.title',
  ok:                             '@ok',
  cancel:                         '@cancel',
  save:                           '@save.label',
  event:                          '@event',
  year:                           '@year',
  location:                       '@location',
  topic:                          '@topic',
  date:                           '@date',
  url:                            '@url.label',
  url_placeholder:                '@url.placeholder',
  url_helper:                     '@url.helper',
  urlLabel_label:                 PFX + 'urlLabel.label',
  urlLabel_placeholder:           PFX + 'urlLabel.placeholder',
  urlLabel_helper:                PFX + 'urlLabel.helper',

  okey_label:                     PFX + 'okey.label',
  okey_placeholder:               PFX + 'okey.placeholder',
  okey_helper:                    PFX + 'okey.helper',

  calendar_title:                 PFX + 'calendar.title',
  calendar_add:                   PFX + 'calendar.add',
  calendar_select:                PFX + 'calendar.select',

  date_end:                       PFX + 'date.end.label',
  date_end_placeholder:           PFX + 'date.end.placeholder',
  date_end_helper:                PFX + 'date.end.helper',
  date_start:                     PFX + 'date.start.label',
  date_start_placeholder:         PFX + 'date.start.placeholder',
  date_start_helper:              PFX + 'date.start.helper',
  date_repeatUntil_label:         PFX + 'date.repeatUntil.label',
  date_repeatUntil_placeholder:   PFX + 'date.repeatUntil.placeholder',
  date_repeatUntil_helper:        PFX + 'date.repeatUntil.helper',

  description:                    PFX + 'description.label',
  description_placeholder:        PFX + 'description.placeholder',

  durationMinutes:                PFX + 'durationMinutes.label',
  durationMinutes_placeholder:    PFX + 'durationMinutes.placeholder',
  durationMinutes_helper:         PFX + 'durationMinutes.helper',

  fullDay_label:                  PFX + 'fullDay.label',
  fullDay_helper:                 PFX + 'fullDay.helper',


  maxAttendees:                   PFX + 'maxAttendees.label',
  maxAttendees_placeholder:       PFX + 'maxAttendees.placeholder',
  maxAttendees_helper:            PFX + 'maxAttendees.helper',
  onWebsite_label:                PFX + 'onWebsite.label',
  onWebsite_helper:               PFX + 'onWebsite.helper',
  isOnlineMeeting_label:          PFX + 'isOnlineMeeting.label',
  isOnlineMeeting_helper:         PFX + 'isOnlineMeeting.helper',
  // spec 1.184 §7: «Online teilnehmen» (join button, ActionSheet; the call view's texts live in libs/video); texts use single-brace params
  online_join:                    PFX + 'onlineMeeting.join',
  online_opens_at:                PFX + 'onlineMeeting.opensAt',
  online_opens_at_date:           PFX + 'onlineMeeting.opensAtDate',
  online_join_error:              PFX + 'onlineMeeting.error',
  online_refused_too_early:       PFX + 'onlineMeeting.refused.tooEarly',
  online_refused_too_early_date:  PFX + 'onlineMeeting.refused.tooEarlyDate',
  online_refused_over:            PFX + 'onlineMeeting.refused.over',
  online_refused_cancelled:       PFX + 'onlineMeeting.refused.cancelled',
  online_refused_not_member:      PFX + 'onlineMeeting.refused.notMember',
  online_refused_not_online:      PFX + 'onlineMeeting.refused.notOnline',
  notifyOnAnswer_label:           PFX + 'notifyOnAnswer.label',
  notifyOnAnswer_helper:          PFX + 'notifyOnAnswer.helper',
  // spec 1.147: who is notified about a new comment or document
  commentNotify_label:            PFX + 'commentNotify.label',
  commentNotify_helper:           PFX + 'commentNotify.helper',
  commentNotify_default:          PFX + 'commentNotify.default',
  commentNotify_all:              PFX + 'commentNotify.all',
  commentNotify_organisers:       PFX + 'commentNotify.organisers',
  commentNotify_none:             PFX + 'commentNotify.none',

  locationKey_label:              PFX + 'locationKey.label',
  locationKey_placeholder:        PFX + 'locationKey.placeholder',
  locationKey_helper:             PFX + 'locationKey.helper',

  name_label:                     PFX + 'name.label',
  name_placeholder:               PFX + 'name.placeholder',
  name_helper:                    PFX + 'name.helper',

  responsible:                    PFX + 'responsible.label',
  responsible_add:                PFX + 'responsible.add',
  group_chat_open:                PFX + 'groupChat.open',
  organiser_contact:              PFX + 'responsible.organiser.contact',
  // header of the contact modal; on narrow screens only the avatar + name are shown
  organiser_title:                PFX + 'responsible.organiser.title',
  organiser_select:               PFX + 'responsible.organiser.select',
  organiser_view:                 PFX + 'responsible.organiser.view',
  organiser_call:                 PFX + 'responsible.organiser.call',
  organiser_chat:                 PFX + 'responsible.organiser.chat',
  organiser_email:                PFX + 'responsible.organiser.email',
  responsible_persons:            PFX + 'responsible.persons',
  responsible_description:        PFX + 'responsible.description',

  seriesId_label:                 PFX + 'seriesId.label',
  seriesId_placeholder:           PFX + 'seriesId.placeholder',
  seriesId_helper:                PFX + 'seriesId.helper',

  startTime_label:                PFX + 'startTime.label',
  startTime_placeholder:          PFX + 'startTime.placeholder',

  // calevent_type: explicit


  // FullCalendar toolbar buttons
  cal_today:                  PFX + 'calendar.today',
  cal_month:                  PFX + 'calendar.month',
  cal_week:                   PFX + 'calendar.week',
  cal_day:                    PFX + 'calendar.day',

  // ICS subscription ("Kalender synchronisieren" modal)
  sync_title:                 PFX + 'sync.title',
  sync_intro:                 PFX + 'sync.intro',
  sync_calendar_label:        PFX + 'sync.calendar.label',
  sync_url_label:             PFX + 'sync.url.label',
  sync_copy:                  PFX + 'sync.copy.label',
  sync_copied:                PFX + 'sync.copied',
  sync_my_calendar:           PFX + 'sync.myCalendar',
  sync_hint_readonly:         PFX + 'sync.hint.readonly',
  sync_reset:                 PFX + 'sync.reset.label',
  sync_reset_confirm:         PFX + 'sync.reset.confirm',
  // 1.107 chat maintenance block
  chat_blocked_title:   PFX + 'chat.blocked.title',
  chat_blocked_default: PFX + 'chat.blocked.default',

  // «Doppelte Termine suchen» (calendar context menu); texts use single-brace params
  check_duplicates_title:        PFX + 'checkDuplicates.title',
  check_duplicates_explanation:  PFX + 'checkDuplicates.explanation',
  check_duplicates_slot:         PFX + 'checkDuplicates.slot',
  check_duplicates_single:       PFX + 'checkDuplicates.single',
  check_duplicates_count:        PFX + 'checkDuplicates.count_mismatch',
  check_duplicates_stale:        PFX + 'checkDuplicates.stale_index',
  check_duplicates_read_error:   PFX + 'checkDuplicates.read_error',
  // spec 1.226 — organiser: Terminserie row, reminder, message to a new organiser (single-brace params)
  series_organiser:              PFX + 'series.organiser',
  organiser_showOnSeries_label:  PFX + 'organiser.showOnSeries.label',
  organiser_showOnSeries_helper: PFX + 'organiser.showOnSeries.helper',
  organiser_reminder_label:      PFX + 'organiser.reminder.label',
  organiser_reminder_helper:     PFX + 'organiser.reminder.helper',
  organiser_reminderDays_label:  PFX + 'organiser.reminderDays.label',
  organiser_reminderDays_placeholder: PFX + 'organiser.reminderDays.placeholder',
  organiser_reminderDays_helper: PFX + 'organiser.reminderDays.helper',
  organiser_reminderDays_range:  PFX + 'organiser.reminderDays.range',
  organiser_message_title:       PFX + 'organiser.message.title',
  organiser_message_intro:       PFX + 'organiser.message.intro',
  organiser_message_draft:       PFX + 'organiser.message.draft',
  organiser_message_send:        PFX + 'organiser.message.send',
  organiser_message_skip:        PFX + 'organiser.message.skip',
  organiser_message_sent:        PFX + 'organiser.message.sent',
  organiser_message_unreachable: PFX + 'organiser.message.unreachable',
  organiser_message_error:       PFX + 'organiser.message.error',
} satisfies Record<string, string>;

export type CaleventI18n = { [K in keyof typeof CALEVENT_I18N_KEYS]: Signal<string> };

/**
 * «Externen Kalender abonnieren» (spec 1.240): the subscribe modal, the banner of a subscribed calendar and the
 * hint on an imported event. Same scope as CALEVENT_I18N_KEYS; single-brace params (`fill`).
 */
export const EXTERNAL_CALENDAR_I18N_KEYS = {
  title:                 PFX + 'external.title',
  url_label:             PFX + 'external.url.label',
  url_placeholder:       PFX + 'external.url.placeholder',
  url_helper:            PFX + 'external.url.helper',
  // spec §9: what happens with the address and the imported texts
  privacy_hint:          PFX + 'external.privacyHint',
  name_label:            PFX + 'external.name.label',
  name_placeholder:      PFX + 'external.name.placeholder',
  name_helper:           PFX + 'external.name.helper',
  owner_label:           PFX + 'external.owner.label',
  owner_helper:          PFX + 'external.owner.helper',
  owner_tenant:          PFX + 'external.owner.tenant',
  isPublic_label:        PFX + 'external.isPublic.label',
  isPublic_helper:       PFX + 'external.isPublic.helper',
  save:                  PFX + 'external.save',
  cancel:                PFX + 'external.cancel',
  loading:               PFX + 'external.loading',
  // '{count} Termine übernommen'
  subscribed:            PFX + 'external.subscribed',
  // the calendar exists, its first load failed: the nightly run fetches it again
  subscribed_without_events: PFX + 'external.subscribedWithoutEvents',
  no_owner:              PFX + 'external.noOwner',
  // banner above the list of a subscribed calendar
  banner_title:          PFX + 'external.banner.title',
  // 'Quelle: {host}'
  banner_source:         PFX + 'external.banner.source',
  // 'Zuletzt abgerufen: {date}'
  banner_synced:         PFX + 'external.banner.synced',
  banner_never:          PFX + 'external.banner.never',
  banner_ok:             PFX + 'external.banner.ok',
  banner_error:          PFX + 'external.banner.error',
  refresh:               PFX + 'external.refresh.label',
  // '{count} Termine aktualisiert'
  refresh_done:          PFX + 'external.refresh.done',
  unsubscribe:           PFX + 'external.unsubscribe.label',
  unsubscribe_confirm:   PFX + 'external.unsubscribe.confirm',
  unsubscribe_done:      PFX + 'external.unsubscribe.done',
  // event view: 'Aus externem Kalender {name}'
  from_calendar:         PFX + 'external.from',
} satisfies Record<string, string>;

export type ExternalCalendarI18n = { [K in keyof typeof EXTERNAL_CALENDAR_I18N_KEYS]: Signal<string> };

/**
 * Every error code the external-calendar callables (and the nightly sync, via `CalendarModel.sourceError`) report:
 * the feed errors plus the callables' own. `unknown` covers anything else (offline, App Check, an internal error).
 */
export const EXTERNAL_CALENDAR_ERROR_CODES = [
  'invalid-url', 'blocked-address', 'too-large', 'timeout', 'not-a-calendar', 'http-error',
  'invalid-input', 'not-external', 'too-soon', 'too-many-subscriptions', 'not-allowed', 'not-found', 'unknown',
] as const;
export type ExternalCalendarErrorCode = typeof EXTERNAL_CALENDAR_ERROR_CODES[number];

/** The scoped key of an error code: `@calendar/calevent/feature.external.error.<code>` (the server's SOURCE_ERROR_PREFIX). */
export const EXTERNAL_CALENDAR_ERROR_KEYS = Object.fromEntries(
  EXTERNAL_CALENDAR_ERROR_CODES.map((code) => [code, `${PFX}external.error.${code}`]),
) as Record<ExternalCalendarErrorCode, string>;
