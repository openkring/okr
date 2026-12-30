import { inject, Injectable } from '@angular/core';
import { combineLatest, map, Observable } from 'rxjs';
import { deleteField } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { NON_TRACKER_TRIP_TYPES, TripCollection, TripModel, UserModel } from '@okr/shared-models';
import { getSystemQuery } from '@okr/shared-util-core';

import { getTripIndex, mergeTrips, newTripName, OPEN_TRIP_STATES, TripRange, withoutTrackLink } from '@okr/trip-util';
import { PFX } from './scope';

/** Payload of the `reportIncident` callable — mirrors ReportIncidentData in apps/functions/src/trip/report.ts. */
export interface ReportIncidentPayload {
  tenantId: string;
  kind: 'damage' | 'bug';
  message: string;
  personKey?: string;
  personName?: string;
  boatKey?: string;
  boatName?: string;
  tripKey?: string;
  tripName?: string;
}

@Injectable({ providedIn: 'root' })
export class TripService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly env = inject(ENV);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    create_conf:  PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf:  PFX + 'update.conf',
    update_error: PFX + 'update.error',
  });

  /**
   * Report a damage ('Schadenmeldung') or a bug ('Fehlermeldung').
   *
   * The report is NOT written here: the `reportIncident` callable emits the workflow event
   * ('trip.damageReported' / 'trip.bugReported') and the tenant's workflow rules decide what
   * happens — a task for the responsible person, an email, a chat message. What used to be a
   * hard-coded responsibility lookup by name in TripStore is now configuration.
   */
  public async reportIncidentViaFunction(payload: ReportIncidentPayload): Promise<string> {
    const fn = httpsCallable(getFunctions(activeFirebaseApp(), 'europe-west6'), 'reportIncident');
    const result = await fn(payload);
    return (result.data as { event: string }).event;
  }

  /** Every trip of the tenant (thousands): only for a screen that really shows them all. Otherwise use listRange(). */
  public list(orderBy = 'startDate', sortOrder: 'asc' | 'desc' = 'desc'): Observable<TripModel[]> {
    return this.firestoreService.searchData<TripModel>(
      TripCollection, [...getSystemQuery(this.env.tenantId), { key: 'type', operator: 'in', value: NON_TRACKER_TRIP_TYPES }], orderBy, sortOrder
    );
  }

  /** The trips whose startDate lies in the range, newest first. Without `to` the range stays open. */
  public listRange(from: string, to?: string): Observable<TripModel[]> {
    return this.firestoreService.searchData<TripModel>(TripCollection, [
      ...getSystemQuery(this.env.tenantId),
      { key: 'type', operator: 'in', value: NON_TRACKER_TRIP_TYPES },
      { key: 'startDate', operator: '>=', value: from },
      ...(to ? [{ key: 'startDate', operator: '<=', value: to }] : []),
    ], 'startDate', 'desc');
  }

  /** The trips of several ranges, one listener each (see getTripRanges); undefined = no bound, load them all. */
  public listRanges(ranges: TripRange[] | undefined): Observable<TripModel[]> {
    if (!ranges) return this.list();
    return combineLatest(ranges.map(range => this.listRange(range.from, range.to))).pipe(map(mergeTrips));
  }

  /**
   * The trips that are still on the water, whatever their date: a boat is blocked by its open trip
   * even when that trip is older than the loaded months. orderBy 'none' needs no composite index.
   */
  public listOpen(): Observable<TripModel[]> {
    return this.firestoreService.searchData<TripModel>(TripCollection, [
      ...getSystemQuery(this.env.tenantId),
      { key: 'type', operator: 'in', value: NON_TRACKER_TRIP_TYPES },
      { key: 'state', operator: 'in', value: OPEN_TRIP_STATES },
    ], 'none');
  }

  /**
   * The trips of one year, or all of them, once and from the server: an export must be complete, and a failed read must
   * reach the user instead of looking like an empty Logbuch (searchData turns errors into an empty list).
   */
  public readForExport(year?: number): Promise<TripModel[]> {
    return this.firestoreService.getDataFromServerStrict<TripModel>(TripCollection, [
      ...getSystemQuery(this.env.tenantId),
      { key: 'type', operator: 'in', value: NON_TRACKER_TRIP_TYPES },
      ...(year === undefined ? [] : [
        { key: 'startDate', operator: '>=' as const, value: `${year}0101` },
        { key: 'startDate', operator: '<=' as const, value: `${year}1231` },
      ]),
    ], 'startDate', 'desc');
  }

  /** Re-open the live trip queries on screen (see FirestoreService.refreshCollection). */
  public refresh(): Promise<boolean> {
    return this.firestoreService.refreshCollection(TripCollection);
  }

  public read(key: string): Observable<TripModel | undefined> {
    return this.firestoreService.readTenantModel<TripModel>(TripCollection, key, this.env.tenantId);
  }

  public async create(trip: TripModel, currentUser?: UserModel): Promise<string | undefined> {
    trip.name = newTripName(trip);
    trip.index = getTripIndex(trip);
    return this.firestoreService.createModel<TripModel>(
      TripCollection, trip, this.i18n.create_conf(), this.i18n.create_error(), currentUser
    );
  }

  public async update(trip: TripModel, currentUser?: UserModel): Promise<string | undefined> {
    trip.name = newTripName(trip);
    trip.index = getTripIndex(trip);
    // every edit/end/delete/maintenance save goes through here: never write the crew-track link fields
    // (owned by the tracker's link transaction and the nightly cleanup; a stale modal copy would redirect the stop push)
    return this.firestoreService.updateModel<TripModel>(
      TripCollection, withoutTrackLink(trip) as TripModel, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser
    );
  }

  /**
   * Removes a stored cox: update() merges, so a cox dropped from the model would otherwise stay in
   * the document. Called by the edit modal only when the stored trip had one.
   */
  public async removeCox(tripKey: string): Promise<string | undefined> {
    // updateObject (not updateModel): the deleteField() sentinel must reach updateDoc un-cloned
    return this.firestoreService.updateObject(TripCollection, tripKey, { cox: deleteField() });
  }

  public async softDelete(trip: TripModel, reason: string, photoUrl: string | undefined, currentUser?: UserModel): Promise<void> {
    trip.deletedAt = new Date().toISOString();
    trip.deletedBy = currentUser?.okey ?? null;
    trip.state = 'deleted';
    trip.notes = trip.notes
      ? `${trip.notes}\n[Gelöscht: ${reason}${photoUrl ? ` | ${photoUrl}` : ''}]`
      : `[Gelöscht: ${reason}${photoUrl ? ` | ${photoUrl}` : ''}]`;
    await this.update(trip, currentUser);
  }
}
