import { DEFAULT_CALENDARS, DEFAULT_CALEVENT_TYPE, DEFAULT_DATE, DEFAULT_DATETIME, DEFAULT_ID, DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_LABEL, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_PERIODICITY, DEFAULT_TAGS, DEFAULT_TENANTS, DEFAULT_TIME, DEFAULT_URL } from '@okr/shared-constants';
import { AvatarInfo } from './avatar-info';
import { OkrModel, NamedModel, SearchableModel, TaggedModel } from './base.model';
import { AttendanceEntry } from './course.model';

export type Attendee = {
  person: AvatarInfo;
  state: 'invited' | 'accepted' | 'declined';
  /**
   * Free text the attendee added to their answer ('komme erst um 19:00'). Written by the schedule
   * poll, which stores its answers here rather than in `invitations` — see CALEVENT.md.
   * Optional: every attendee written before the poll moved to this model lacks it.
   */
  comment?: string;
  /**
   * personKey of who answered on this person's behalf (Vollmacht, spec 1.180). Absent or equal to the
   * subject = the person themself. Optional: legacy attendees lack it.
   */
  actedByKey?: string;
}

/** Who is notified about a new comment on an event, see `CalEventModel.commentNotify`. */
export type CommentNotify = 'default' | 'all' | 'organisers' | 'none';
export const COMMENT_NOTIFY_VALUES: CommentNotify[] = ['default', 'all', 'organisers', 'none'];

export class CalEventModel implements OkrModel, NamedModel, SearchableModel, TaggedModel {
  public okey = DEFAULT_KEY; // unique key of the model in the database
  public tenants: string[] = DEFAULT_TENANTS; // tenant IDs that this model belongs to
  public isArchived = false; // whether the model is archived
  public name = DEFAULT_NAME; // a meaningful name for the event, will be used as its title
  public index = DEFAULT_INDEX; // for search
  public tags = DEFAULT_TAGS; // tags for searching and filtering
  public description = DEFAULT_NOTES; // a detailed description of the event, e.g. agenda or describe a conference
  public type = DEFAULT_CALEVENT_TYPE; // type of the event

  public startDate = DEFAULT_DATE; // start date of the event
  public startTime = DEFAULT_TIME; // start time of the event
  public fullDay = false; // whether the event is a full-day event (affects durationMinutes and which fields are shown)
  public durationMinutes = 60; // duration of the event in minutes, 60, 120, 1440 = full day
  public endDate = DEFAULT_DATE; // end date of the event, only for fullDay, multi-day events

  public periodicity = DEFAULT_PERIODICITY; // how often the event repeats
  public repeatUntilDate = DEFAULT_DATE; // date until the event repeats
  public seriesId = DEFAULT_ID; // ID of the series if the event is part of a recurring series

  public locations: AvatarInfo[] = []; // first entry = the event's location; key '' = free text, else location.okey
  public calendars: string[] = DEFAULT_CALENDARS; // list of calendar keys this event belongs to
  public url = DEFAULT_URL; // a link to a website or a document
  public urlLabel = DEFAULT_LABEL; // the text shown for the url link; falls back to the url itself when empty
  public responsiblePersons: AvatarInfo[] = []; // list of persons responsible for the event

  /**
   * Wer teilnimmt — fuer Mitglieder wie fuer Eingeladene dieselbe Liste, und seit 2026-09 die
   * EINZIGE Antwortquelle (planning/specs/2026-09-06-open-events-invitation-model-spec.md).
   * Ein Eingeladener steht mit dem Zustand 'invited' darin, also unbeantwortet.
   *
   * Das fruehere `isOpen` ist ersatzlos entfallen: jeder Anlass ist offen, und wer ihn sieht,
   * entscheidet die Reichweite seines Kalenders.
   */
  public attendees: Attendee[] = []; // list of attendees with their status
  /**
   * Trainings-Kurs (spec 1.132): okey des `CourseModel`, zu dem dieser Termin gehoert; '' = keiner.
   * Gehoert zu den GETEILTEN Serienfeldern (`getSeriesUpdateFields`) und wird beim Verlaengern einer
   * Serie vererbt. Eine Kopie des Termins behaelt ihn.
   *
   * Optional on read: every event written before this field existed lacks it — always `?? ''`.
   */
  public courseKey = '';
  /**
   * Tatsaechliche Anwesenheit, Schluessel = personKey (spec 1.132 §5.3). Eine Map statt einer
   * Erweiterung von `attendees[]`: ein Eintrag ist per Feldpfad einzeln schreibbar, und die
   * Teilnehmerobergrenze (Reihenfolge von `attendees[]`) bleibt unberuehrt.
   * PRO TERMIN: nie an Serien-Geschwister weitergegeben, auf einer Kopie zurueckgesetzt.
   *
   * Optional on read: every event written before this field existed lacks it — always `?? {}`.
   */
  public attendance: Record<string, AttendanceEntry> = {};
  public attendanceConfirmedBy?: AvatarInfo; // who confirmed the attendance of this event; pro Termin
  public attendanceConfirmedAt = DEFAULT_DATETIME; // StoreDateTime of the confirmation, '' = not confirmed. Optional on read
  /**
   * Cap on how many people may take part; 0 = unrestricted (the default).
   *
   * Nothing is stored per attendee: the first `maxAttendees` entries with state 'accepted' are
   * confirmed, everyone after them is on the waiting list (see `splitAttendees` in calendar-calevent-util).
   * That keeps the list self-healing — when a confirmed person unsubscribes, the next one moves up
   * with no extra write.
   *
   * Optional on read: every event written before this field existed lacks it — always `?? 0`.
   */
  public maxAttendees = 0;
  /**
   * Tell the organisers (`responsiblePersons` and the inviter) when somebody answers an invitation
   * to this event, see `onInvitationWritten`. Answers only: a member signing up without an
   * invitation does not count. Optional on read: legacy documents lack it, which reads as false.
   */
  public notifyOnAnswer = false;
  /**
   * Who hears about a new comment or document on this event (spec 1.147):
   * 'all' = everyone who has not declined plus the organisers, 'organisers' = `responsiblePersons`
   * only, 'none' = nobody (the comment still shows in the app). 'default' lets the function decide:
   * organisers for an event in a Versand or with more than 10 people who have not declined,
   * everyone otherwise. Optional on read: legacy documents lack it, which reads as 'default'.
   */
  public commentNotify: CommentNotify = 'default';
  /**
   * Online meeting (spec 1.184): members of the event can join a video call through the app,
   * from 15 minutes before the start. Shared series field. Optional on read: legacy documents
   * lack it, which reads as false — always `?? false`.
   */
  public isOnlineMeeting = false;
  /**
   * Spec 1.226: show this occurrence's organiser in the first row «Organisator» of the Terminserie view.
   * Optional on read: legacy documents lack it — always `?? false`.
   */
  public showOrganiserOnSeries = false;
  /**
   * Spec 1.226: remind the organisers (`responsiblePersons`) this many days before `startDate`; 0 = no reminder.
   * Optional on read — always `?? 0`.
   */
  public organiserReminderDays = 0;
  /**
   * Spec 1.226: the StoreDate the reminder goes out (`startDate − organiserReminderDays`), computed on every save
   * by `withOrganiserReminder`; '' = no reminder. The morning job queries it by equality. Optional on read — `?? ''`.
   */
  public organiserReminderDate = DEFAULT_DATE;
  /**
   * Spec 1.226: StoreDateTime the reminder was sent, written by the morning job only; '' = not sent. Reset by a
   * save that moves the date or changes the days or the organiser. Optional on read — `?? ''`.
   */
  public organiserReminderSentAt = DEFAULT_DATETIME;
  /**
   * Spec 1.226: personKey of whoever last changed `responsiblePersons` ('' = nobody since creation). Set by the app
   * on the save that changes the organisers; the rules accept only the caller's own key and only on such a save.
   * Lets an organiser who handed the duty on (and removed themselves) still send the message to the new one.
   * Optional on read — `?? ''`.
   */
  public organiserChangedBy = '';
  public state:'proposed' | 'provisional' | 'definitive' | 'cancelled' = 'definitive'; // scheduling state; 'cancelled' = the event was called off
  public cancelMessage = DEFAULT_NOTES; // why the event was cancelled; shown as a red banner, only set when state === 'cancelled'
  public isLocked = false; // frozen by an organiser/eventAdmin: no invitation response or attendance change is possible while true
  public columnLabel = DEFAULT_LABEL; // schedule-poll text column: the header text instead of a date; such events never show in a calendar
  /** ICS-UID (+ RECURRENCE-ID) des Quelltermins; '' = Kring-Termin. Nur von der Function gesetzt. */
  public externalUid = '';
  /**
   * Schedule poll, two roles over the poll's lifetime:
   * - while `state === 'proposed'`: the organizer may confirm SEVERAL columns, not just one.
   * - once `state === 'definitive'`: marks a poll-born series. Its dates are irregular, so no
   *   periodicity describes them — `periodicity` is locked to 'once' and the series must never be
   *   re-expanded by planSeriesReconcile.
   */
  public pollMultiSelect = false;
  /**
   * Activity on the event: comments, documents and broadcast records, counted by the Cloud
   * Function triggers (`calendar/activity.ts`) — the client never writes these two fields
   * directly and must reset them on every copy of an event (`resetActivity`), or a new
   * occurrence would inherit the template's count. `activityCount − seen.count` (the user's
   * marker under `users/{uid}/seen/calevent.<okey>`) is the "new since you last opened it"
   * badge on the list and the dashboard. Optional on read: legacy events lack both — `?? 0`.
   */
  public activityCount = 0;
  public lastActivityAt = DEFAULT_DATETIME; // StoreDateTime of the latest comment/document, '' when none

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const CalEventCollection = 'calevents'; // collection name for CalEventModel
export const CalEventModelName = 'calevent';
