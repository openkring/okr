import { Injectable, inject } from '@angular/core';
import type { EventInput } from '@fullcalendar/core';
import { Observable } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { Attendee, AvatarInfo, CalEventCollection, CalEventModel, UserModel } from '@okr/shared-models';
import { addTime, die, getDeletePatch, getSystemQuery } from '@okr/shared-util-core';

import { applyAttendanceFor, getCaleventIndex, withoutCourseFields } from '@okr/calendar-calevent-util';
import { ActivityService } from '@okr/activity-data-access';
import { PFX } from './scope';

@Injectable({
  providedIn: 'root',
})
export class CalEventService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly activityService = inject(ActivityService);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    create_conf:  PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf:  PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf:  PFX + 'delete.conf',
    delete_error: PFX + 'delete.error',
  });

  /*-------------------------- CRUD operations --------------------------------*/
  /**
   * Create a new CalEvent in the database.
   * @param calEvent the CalEventModel to store in the database
   * @param currentUser the current user who performs the operation
   * @param messages optional toast texts replacing the generic «Termin hinzugefügt» ones (e.g. a trip from the timetable)
   * @returns the document id of the newly created CalEvent or undefined if the operation failed
   */
  public async create(calEvent: CalEventModel, currentUser?: UserModel, messages?: { conf: string; error: string }): Promise<string | undefined> {
    calEvent.index = getCaleventIndex(calEvent);
    calEvent.organiserChangedBy = ''; // spec 1.226: a new event (or a copy) has no organiser hand-over yet
    const conf = messages?.conf || this.i18n.create_conf();
    const error = messages?.error || this.i18n.create_error();
    const key = await this.firestoreService.createModel<CalEventModel>(CalEventCollection, calEvent, conf, error, currentUser);
    const payload = `${calEvent.startDate} ${calEvent.startTime}: ${calEvent.name}`;
    if (key) void this.activityService.log('calevent', 'create', currentUser, payload);
    return key;
  }

  /**
   * Lookup a CalEvent in the cached list by its document id and return it as an Observable.
   * @param key the document id of the CalEvent
   * @returns an Observable of the CalEventModel or undefined if not found
   */
  public read(key: string | undefined): Observable<CalEventModel | undefined> {
    return this.firestoreService.readTenantModel<CalEventModel>(CalEventCollection, key, this.env.tenantId);
  }

  /**
   * Update a CalEvent in the database with new values.
   * @param calEvent the CalEventModel with the new values. Its key must be valid (in order to find it in the database)
   * @param currentUser the current user who performs the operation
   * @returns the key of the updated CalEvent or undefined if the operation failed
   */
  public async update(calEvent: CalEventModel, currentUser?: UserModel): Promise<string | undefined> {
    calEvent.index = getCaleventIndex(calEvent);
    // never resends courseKey or the attendance record: no caller of update() changes them (course assignment goes
    // through CourseService.setCourseKey, attendance through field paths), and a stale copy would revert them.
    // Nor `attendees`: every sign-up and the attendee accordion write it themselves, from the stored list. An edit
    // made from a copy loaded days ago would otherwise reset every answer given since (2026-12-17).
    // updateModel merges, so the stored list stays as it is.
    const { attendees: _attendees, ...fields } = withoutCourseFields(calEvent);
    const key = await this.firestoreService.updateModel<CalEventModel>(CalEventCollection, fields as CalEventModel, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    const payload = `${calEvent.startDate} ${calEvent.startTime}: ${calEvent.name}`;
    if (key) void this.activityService.log('calevent', 'update', currentUser, payload);
    return key;
  }

  /**
   * Records a person's own answer in the event's `attendees` and writes nothing else. Shows no success toast: that is
   * up to the caller. The rules of the waiting list live in `applyAttendanceFor`; the lock is NOT checked here.
   * @param okey the document id of the event
   * @param subject the person who answers; an existing entry keeps its stored person
   * @param newState the answer
   * @param options `errorMessage` replaces the generic error toast; `silent` shows none, a failure is reported to Sentry
   * @returns the written list and whether the sign-up landed on the waiting list; undefined when nothing was written
   *          (the write failed or the event does not exist)
   */
  public async answerAttendance(okey: string, subject: AvatarInfo, newState: 'accepted' | 'declined',
    options?: { silent?: boolean; errorMessage?: string }): Promise<{ attendees: Attendee[]; waitlisted: boolean } | undefined> {
    // the cap is read BEFORE the write: afterwards this person is part of the accepted count
    let waitlisted = false;
    // computed from the STORED list, never from the client's copy: a stale copy would erase every answer
    // given since it was loaded (2026-12-17). A field write: attendance fields must never ride along.
    const written = await this.firestoreService.updateFieldsFromStored<CalEventModel>(CalEventCollection, okey, stored => {
      const result = applyAttendanceFor(stored.attendees, subject, newState, subject.key, stored.maxAttendees);
      waitlisted = result.waitlisted;
      return { attendees: result.attendees };
    }, options?.errorMessage ?? this.i18n.update_error(), options?.silent ?? false);
    return written ? { attendees: written['attendees'] as Attendee[], waitlisted } : undefined;
  }

  /**
   * We are not actually deleting a CalEvent. We are just archiving it.
   * @param calEvent the CalEventModel to archive
   * @param currentUser the current user who performs the operation
   * @returns a Promise that resolves when the operation is complete
   */
  public async delete(calEvent: CalEventModel, currentUser?: UserModel): Promise<void> {
    const payload = `${calEvent.startDate} ${calEvent.startTime}: ${calEvent.name}`;
    // a narrow patch (isArchived, or the tenants detach — getDeletePatch), not deleteModel's whole-model write: that
    // would resend a cached courseKey/attendance, which the rules treat as a course change on a course event
    const patch = getDeletePatch(calEvent.tenants, this.env.tenantId);
    const key = await this.firestoreService.updateFields(CalEventCollection, calEvent.okey, patch, this.i18n.delete_error(), this.i18n.delete_conf());
    if (key) Object.assign(calEvent, patch);
    if (key) void this.activityService.log('calevent', 'delete', currentUser, payload);
  }

  /**
   * Audit entry for a write that goes through a Firestore WriteBatch and therefore never passes
   * `create`/`update`/`delete`. Every series operation is such a write: reconciling a rule,
   * archiving a range and saving a whole column of poll answers all commit one batch, so before
   * this existed the entire series half of the feature left no trace at all. Reconstructing the
   * 2026-06-10 triple-series incident was only possible because the per-occurrence `create` entries
   * happened to be logged — the edit that broke the series was not.
   *
   * One entry per OPERATION, not per document: a reconcile touching 29 occurrences is one decision
   * a person made, and 29 rows would bury it.
   *
   * @param action 'series-create' | 'series-update' | 'series-delete' | 'series-attendance' | 'poll-close'
   * @param payload a human-readable summary; keep the series id in it, it is the join key
   * @param currentUser the user who triggered the operation
   */
  public logSeriesActivity(action: string, payload: string, currentUser?: UserModel): void {
    void this.activityService.log('calevent', action, currentUser, payload);
  }

  /*-------------------------- LIST / QUERY / FILTER --------------------------------*/
  /**
   * Lists all calendar events in the database.
   * @param orderBy the name of the field to order by
   * @param sortOrder the order direction (asc or desc)
   * @returns an Observable of the list of calendar events
   */
  public list(orderBy = 'startDate', sortOrder = 'asc'): Observable<CalEventModel[]> {
    return this.firestoreService.searchData<CalEventModel>(CalEventCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder);
  }

  /*-------------------------- event helpers --------------------------------*/
  public convertEventModelToCalendarEvent(calEvent: CalEventModel): EventInput {
    if (!calEvent.startDate || calEvent.startDate.length !== 8) die('CalEventService.convertEventModelToCalendarEvent: calEvent ' + calEvent.okey + ' has invalid start date: ' + calEvent.startDate);
    if (!calEvent.startTime || calEvent.startTime.length !== 5) {
      // fullDay CalEvent have no startTime
      return {
        title: calEvent.name,
        start: this.getIsoDate(calEvent.startDate),
        eventKey: calEvent.okey,
      };
    } else {  // not a fullday event
      const endTime = addTime(calEvent.startTime, 0, calEvent.durationMinutes);
      return {
        title: calEvent.name,
        start: this.getIsoDateTime(calEvent.startDate, calEvent.startTime),
        end: this.getIsoDateTime(calEvent.startDate, endTime),
        eventKey: calEvent.okey,
      };
    }
  }

  private getIsoDate(dateStr: string): string {
    return dateStr.substring(0, 4) + '-' + dateStr.substring(4, 6) + '-' + dateStr.substring(6, 8);
  }

  private getIsoTime(timeStr: string): string {
    return timeStr.substring(0, 2) + ':' + timeStr.substring(2, 4) + ':00';
  }

  private getIsoDateTime(dateStr: string, timeStr: string): string {
    return this.getIsoDate(dateStr) + 'T' + this.getIsoTime(timeStr);
  }
}
