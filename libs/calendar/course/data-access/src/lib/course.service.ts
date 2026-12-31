import { Injectable, inject } from '@angular/core';
import { deleteField, FieldPath } from 'firebase/firestore';
import { map, Observable, of } from 'rxjs';

import { ActivityService } from '@okr/activity-data-access';
import {
  CourseApplicantCountsResult, CourseApplicantsResult, CourseCompensationResult, getCourseIndex, InviteApplicantsResult
} from '@okr/calendar-course-util';
import { BookingLineService } from '@okr/finance-booking-data-access';
import { activeFirebaseApp, ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import {
  AttendanceEntry, AvatarInfo, BookingCollection, BookingModel, CalEventCollection, CalEventModel, CourseCollection, CourseFinanceDocId, CourseFinanceModel,
  CourseFinanceSubcollection, CourseModel, PersonCollection, UserModel
} from '@okr/shared-models';
import { die, getDeletePatch, getSystemQuery, isValidExternalId, removeUndefinedFields } from '@okr/shared-util-core';

import { PFX } from './scope';

/** Compensation bookings are written by `requestCourseCompensation` under the okey `course-<courseKey>-<personKey>`. */
const COMPENSATION_BOOKING_PREFIX = 'course-';

/**
 * The course fields the table page changes (lock, unlock, «reported»). `lockedBy: null` removes the field.
 * Deliberately narrow: never the whole model, never the server-maintained `trainerKeys` / `responsibleKeys`.
 */
export type CourseStateFields = {
  isLocked?: boolean;
  lockedBy?: AvatarInfo | null;
  lockedAt?: string;
  reportedAt?: string;
};

/** One released (`posted`) compensation booking: who, the booking date (StoreDate) and the amount in minor units. */
export type PostedCompensation = { date: string; personKey: string; name: string; amount: number };

/**
 * Fields the server maintains (a trigger mirrors them from `trainers` / `responsiblePersons`) and the
 * Firestore rules deny a client write for. `update()` never sends them (a whole-model write would put a
 * stale copy back); `create()` leaves them absent (the rules accept absent or `[]` on create only).
 */
const SERVER_MAINTAINED_FIELDS = ['trainerKeys', 'responsibleKeys'] as const;

/** Shallow copy of the course without the server-maintained fields; safe to pass to a whole-model write. */
function withoutServerKeys(course: CourseModel): CourseModel {
  const copy: Partial<CourseModel> = { ...course };
  for (const field of SERVER_MAINTAINED_FIELDS) delete copy[field];
  return copy as CourseModel;
}

/**
 * Fields other write paths own: the lock and the «reported» note (`updateCourseState`, course table) and the end
 * task (`endTaskKey`, nightly job). The edit dialog never changes them, so `update()` never resends them — a course
 * opened before a lock would otherwise unlock it again, or clear the end task and get a second one.
 */
const STATE_FIELDS = ['isLocked', 'lockedBy', 'lockedAt', 'reportedAt', 'endTaskKey'] as const;

/** The payload of `update()`: without the server-maintained keys and without the state fields. */
export function courseUpdatePayload(course: CourseModel): CourseModel {
  const copy: Partial<CourseModel> = withoutServerKeys(course);
  for (const field of STATE_FIELDS) delete copy[field];
  return copy as CourseModel;
}

@Injectable({
  providedIn: 'root',
})
export class CourseService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly activityService = inject(ActivityService);
  private readonly bookingLineService = inject(BookingLineService);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    create_conf:  PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf:  PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf:  PFX + 'delete.conf',
    delete_error: PFX + 'delete.error',
    finance_conf: PFX + 'finance.conf',
  });

  /*-------------------------- CRUD operations --------------------------------*/
  /**
   * Create a new course. `trainerKeys` / `responsibleKeys` are server-maintained and never written here.
   * @returns the document id of the new course or undefined if the operation failed
   */
  public async create(course: CourseModel, currentUser?: UserModel): Promise<string | undefined> {
    const payload = withoutServerKeys(course);
    payload.index = getCourseIndex(course);
    const key = await this.firestoreService.createModel<CourseModel>(CourseCollection, payload, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
    if (key) void this.activityService.log('course', 'create', currentUser, this.activityPayload(course));
    return key;
  }

  /**
   * Lookup a course by its document id (tenant-scoped, archived courses are not returned).
   */
  public read(key: string | undefined): Observable<CourseModel | undefined> {
    return this.firestoreService.readTenantModel<CourseModel>(CourseCollection, key, this.env.tenantId);
  }

  /**
   * Update a course. `trainerKeys` / `responsibleKeys` are stripped from the payload: updateModel merges,
   * so the server's values stay untouched and the rules (which deny a client write of them) never see them.
   * The lock / «reported» / end-task fields are stripped too (`courseUpdatePayload`): other paths own them.
   * @returns the key of the updated course or undefined if the operation failed
   */
  public async update(course: CourseModel, currentUser?: UserModel): Promise<string | undefined> {
    const payload = courseUpdatePayload(course);
    payload.index = getCourseIndex(course);
    const key = await this.firestoreService.updateModel<CourseModel>(CourseCollection, payload, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    if (key) void this.activityService.log('course', 'update', currentUser, this.activityPayload(course));
    return key;
  }

  /**
   * Write only the lock state / «reported» note of a course (one `updateDoc` with exactly these fields), so a stale
   * copy of the rest of the course is never written back. `lockedBy: null` deletes the field.
   */
  public async updateCourseState(courseKey: string, fields: CourseStateFields): Promise<void> {
    if (!courseKey) die('CourseService.updateCourseState: courseKey is mandatory.');
    const data: Record<string, unknown> = {};
    if (fields.isLocked !== undefined) data['isLocked'] = fields.isLocked;
    if (fields.lockedBy !== undefined) data['lockedBy'] = fields.lockedBy === null ? deleteField() : { ...fields.lockedBy };
    if (fields.lockedAt !== undefined) data['lockedAt'] = fields.lockedAt;
    if (fields.reportedAt !== undefined) data['reportedAt'] = fields.reportedAt;
    if (Object.keys(data).length === 0) return;
    await this.firestoreService.updateFields(CourseCollection, courseKey, data, this.i18n.update_error());
  }

  /**
   * A course is never deleted: it is archived (deleting-models skill: `getDeletePatch`, archive or detach). Written
   * as that narrow patch only, not through `deleteModel`'s whole-model write: a cached copy would resend the
   * server-maintained `trainerKeys` / `responsibleKeys` (the rules deny any change of them) and the lock fields.
   * Its calevents keep their `courseKey`.
   */
  public async archive(course: CourseModel, currentUser?: UserModel): Promise<void> {
    if (!course.okey) die('CourseService.archive: course.okey is mandatory.');
    const patch = getDeletePatch(course.tenants, this.env.tenantId);
    const key = await this.firestoreService.updateFields(CourseCollection, course.okey, patch, this.i18n.delete_error(), this.i18n.delete_conf());
    if (key) Object.assign(course, patch);
    if (key) void this.activityService.log('course', 'delete', currentUser, this.activityPayload(course));
  }

  /*-------------------------- LIST / QUERY --------------------------------*/
  /**
   * All courses of one group in this tenant, newest first.
   * Needs the index `courses: tenants, isArchived, groupKey, startDate desc`.
   */
  public list(groupKey: string): Observable<CourseModel[]> {
    return this.firestoreService.searchData<CourseModel>(
      CourseCollection,
      [...getSystemQuery(this.env.tenantId), { key: 'groupKey', operator: '==', value: groupKey }],
      'startDate',
      'desc',
    );
  }

  /**
   * All courses of the tenant (the treasurer's overview, group key `all`), newest first.
   * Needs the index `courses: tenants, isArchived, startDate desc`.
   */
  public listAll(): Observable<CourseModel[]> {
    return this.firestoreService.searchData<CourseModel>(CourseCollection, getSystemQuery(this.env.tenantId), 'startDate', 'desc');
  }

  /**
   * The calevents that belong to a course, oldest first.
   * Needs the index `calevents: tenants, isArchived, courseKey, startDate`.
   */
  public listCourseEvents(courseKey: string): Observable<CalEventModel[]> {
    return this.firestoreService.searchData<CalEventModel>(
      CalEventCollection,
      [...getSystemQuery(this.env.tenantId), { key: 'courseKey', operator: '==', value: courseKey }],
      'startDate',
      'asc',
    );
  }

  /**
   * The events of a group's calendar in a period (both ends inclusive, StoreDate), oldest first — the course table
   * offers the unassigned ones («gehört dazu?», spec 1.132 §7.2). The calendar of a group has the group's okey (group
   * skill), so an event belongs to it when its `calendars` contain the group key. Firestore allows one
   * `array-contains` per query and `tenants` takes it, so the calendar is filtered on the client.
   * Uses the existing index `calevents: tenants, isArchived, startDate`.
   */
  public listGroupEventsInPeriod(groupKey: string, startDate: string, endDate: string): Observable<CalEventModel[]> {
    if (!groupKey || !startDate || !endDate) return of([]);
    return this.firestoreService.searchData<CalEventModel>(
      CalEventCollection,
      [
        ...getSystemQuery(this.env.tenantId),
        { key: 'startDate', operator: '>=', value: startDate },
        { key: 'startDate', operator: '<=', value: endDate },
      ],
      'startDate',
      'asc',
    ).pipe(map(events => events.filter(e => (e.calendars ?? []).includes(groupKey))));
  }

  /*-------------------------- FINANCE (protected sub-document) --------------------------------*/
  /**
   * The amounts of a course (`courses/{key}/finance/settings`). Most users may not read them: a denial
   * is the normal answer and emits `undefined` — no toast, no error, no retry storm.
   * `undefined` also means «not set up yet».
   */
  public readFinance(courseKey: string): Observable<CourseFinanceModel | undefined> {
    return this.firestoreService.readObjectQuiet<CourseFinanceModel>(this.financePath(courseKey));
  }

  /**
   * Strict read of the finance document, for the one caller that writes it back (the edit dialog; `saveFinance`
   * overwrites the whole document). Unlike {@link readFinance} it tells the three cases apart:
   * - the document → edit it,
   * - `null` → the server confirmed that it does not exist: starting fresh is correct,
   * - rejects → unknown (offline, denied, App Check, timeout): the caller must NOT offer a blank form that a
   *   save would put over the real document.
   * Reads from the server, never from the local cache.
   */
  public readFinanceStrict(courseKey: string): Promise<CourseFinanceModel | null> {
    if (!courseKey) die('CourseService.readFinanceStrict: courseKey is mandatory.');
    return this.firestoreService.readObjectStrict<CourseFinanceModel>(this.financePath(courseKey));
  }

  /** Overwrite the finance settings of a course (the document is created on first save). */
  public async saveFinance(courseKey: string, finance: CourseFinanceModel): Promise<void> {
    if (!courseKey) die('CourseService.saveFinance: courseKey is mandatory.');
    const data = removeUndefinedFields(structuredClone(finance));
    await this.firestoreService.updateObject(`${CourseCollection}/${courseKey}/${CourseFinanceSubcollection}`, CourseFinanceDocId, data, true, this.i18n.finance_conf());
  }

  /**
   * Request the trainer compensation of a locked course (callable `requestCourseCompensation`, spec 1.132 §7.6).
   * `accountingTenantId` is the books from the course's finance document — never the app tenant. Errors are not
   * caught: the caller maps `details.reason` to a message (`compensationErrorKey`). The `firebase/functions` import
   * is dynamic (as in `CalendarFeedService`): safe during SSR and out of the eager bundle.
   */
  public async requestCompensation(courseKey: string, accountingTenantId: string): Promise<CourseCompensationResult> {
    if (!courseKey) die('CourseService.requestCompensation: courseKey is mandatory.');
    if (!accountingTenantId) die('CourseService.requestCompensation: accountingTenantId (the books) is mandatory.');
    const { getFunctions, httpsCallable } = await import('firebase/functions');
    const fn = httpsCallable<{ courseKey: string; accountingTenantId: string }, CourseCompensationResult>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'requestCourseCompensation');
    return (await fn({ courseKey, accountingTenantId })).data;
  }

  /*-------------------------- APPLICANTS (spec 1.152 §8, callables) --------------------------------*/
  /**
   * The applicants a course manager may invite (callable `listCourseApplicants`): filtered by D7 on the server, rows
   * with name, type, age, course and state only. `applications` stay privileged-only in the rules, so a responsible
   * person or group admin reads them only this way. Errors are not caught: the caller shows a toast.
   */
  public async listApplicants(courseKey: string): Promise<CourseApplicantsResult> {
    if (!courseKey) die('CourseService.listApplicants: courseKey is mandatory.');
    return this.callFunction<{ courseKey: string }, CourseApplicantsResult>('listCourseApplicants', { courseKey });
  }

  /**
   * Invite applications to a course (callable `inviteApplicantsToCourse`, at most `INVITE_MAX_APPLICANTS` keys per
   * call): mails the personal answer link and sets `courseState: 'invited'`. Errors are not caught.
   */
  public async inviteApplicants(courseKey: string, applicationKeys: string[]): Promise<InviteApplicantsResult> {
    if (!courseKey) die('CourseService.inviteApplicants: courseKey is mandatory.');
    return this.callFunction<{ courseKey: string; applicationKeys: string[] }, InviteApplicantsResult>(
      'inviteApplicantsToCourse', { courseKey, applicationKeys });
  }

  /**
   * Places taken per course (callable `courseApplicantCounts`, A7), for the course list: one call for all listed
   * courses. Courses the caller may not count (neither managed nor announced) are absent from the result.
   */
  public async applicantCounts(courseKeys: string[]): Promise<Record<string, number>> {
    if (courseKeys.length === 0) return {};
    const result = await this.callFunction<{ courseKeys: string[] }, CourseApplicantCountsResult>('courseApplicantCounts', { courseKeys });
    return result.counts ?? {};
  }

  /** The `firebase/functions` import is dynamic (as in `requestCompensation`): SSR-safe and out of the eager bundle. */
  private async callFunction<Req, Res>(name: string, data: Req): Promise<Res> {
    const { getFunctions, httpsCallable } = await import('firebase/functions');
    const fn = httpsCallable<Req, Res>(getFunctions(activeFirebaseApp(), 'europe-west6'), name);
    return (await fn(data)).data;
  }

  /*-------------------------- COMPENSATION BOOKINGS (read-only) --------------------------------*/
  /**
   * The released compensation bookings of one set of books, across all courses (spec 1.132 §7.7): the yearly
   * total per trainer is summed from them. Only `posted` bookings count; their date is the booking date.
   *
   * The ledger is restricted in firestore.rules: `bookings` and `booking-lines` are read by treasurer, admin and
   * privileged only; a plain member reads nothing but the booking of their own expense. So call this for the
   * treasurer, privileged and admin only (the gate in `CourseStore`); for anybody else the query is denied. The query is
   * tenant AND books scoped (`accountingTenantId` is the books, never the app tenant) and narrowed to the
   * `course-` okey prefix server-side, so it does not read the whole journal. The amount is the debit line (the
   * expense), a booking without a counterparty is skipped. Rejects when the read fails, so the caller can tell
   * «no compensation» from «not readable».
   *
   * Needs the index `bookings: tenants, accountingTenantId, isArchived, status, __name__`.
   */
  public async listPostedCompensation(accountingTenantId: string): Promise<PostedCompensation[]> {
    if (!accountingTenantId) die('CourseService.listPostedCompensation: accountingTenantId (the books) is mandatory.');
    const bookings = await this.firestoreService.getDataOnceStrict<BookingModel>(BookingCollection, [
      ...getSystemQuery(this.env.tenantId),
      { key: 'accountingTenantId', operator: '==', value: accountingTenantId },
      { key: 'status', operator: '==', value: 'posted' },
      { key: '__name__', operator: '>=', value: COMPENSATION_BOOKING_PREFIX },
      { key: '__name__', operator: '<', value: COMPENSATION_BOOKING_PREFIX + '\uf8ff' },
    ]);
    const owed = bookings.filter(b => !!b.counterparty?.key);
    if (owed.length === 0) return [];
    const lines = await this.bookingLineService.listForBookings(accountingTenantId, owed.map(b => b.okey));
    const amountOf = new Map<string, number>();
    for (const line of lines) amountOf.set(line.bookingKey, (amountOf.get(line.bookingKey) ?? 0) + (line.debitAmount?.amount ?? 0));
    return owed.map(b => ({
      date: b.date,
      personKey: b.counterparty?.key ?? '',
      name: `${b.counterparty?.name1 ?? ''} ${b.counterparty?.name2 ?? ''}`.trim(),
      amount: amountOf.get(b.okey) ?? 0,
    }));
  }

  /*-------------------------- CALEVENT / PERSON FIELD WRITES --------------------------------*/
  /** Attach a calevent to a course (or detach it with ''). Writes ONLY `courseKey`. */
  public async setCourseKey(caleventKey: string, courseKey: string): Promise<void> {
    await this.firestoreService.updateFields(CalEventCollection, caleventKey, { courseKey }, this.i18n.update_error());
  }

  /**
   * Save attendance entries of one calevent: ONE `updateDoc` with a field path `attendance.<personKey>`
   * per entry (never the whole map, never the whole model), so two trainers marking different people at
   * the same moment do not overwrite each other. `confirmedBy` / `confirmedAt` are written alongside when given.
   */
  public async writeAttendance(caleventKey: string, entries: AttendanceEntry[], confirmedBy?: AvatarInfo, confirmedAt?: string): Promise<void> {
    const pairs: (readonly [string | FieldPath, unknown])[] = entries.map(e => [new FieldPath('attendance', e.person.key), { ...e }] as const);
    if (confirmedBy) pairs.push(['attendanceConfirmedBy', { ...confirmedBy }] as const);
    if (confirmedAt !== undefined) pairs.push(['attendanceConfirmedAt', confirmedAt] as const);
    if (pairs.length === 0) return;
    await this.firestoreService.updateFieldPaths(CalEventCollection, caleventKey, pairs, this.i18n.update_error());
  }

  /**
   * Set one external id of a person (`externalIds.<key>`, e.g. the J+S person number under `js`).
   * Writes ONLY that field; the value must satisfy the rule of its key (`isValidExternalId`).
   */
  public async setExternalId(personKey: string, key: string, value: string): Promise<void> {
    if (!isValidExternalId(key, value)) die(`CourseService.setExternalId: '${value}' is not a valid external id for '${key}'.`);
    await this.firestoreService.updateFields(PersonCollection, personKey, { [`externalIds.${key}`]: value }, this.i18n.update_error());
  }

  /*-------------------------- helpers --------------------------------*/
  private financePath(courseKey: string): string {
    return `${CourseCollection}/${courseKey}/${CourseFinanceSubcollection}/${CourseFinanceDocId}`;
  }

  private activityPayload(course: CourseModel): string {
    return `${course.startDate}-${course.endDate}: ${course.name}`;
  }
}
