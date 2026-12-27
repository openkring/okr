import { inject, Injectable } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { Observable } from 'rxjs';

import { activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { CalendarSyncCollection, CalendarSyncModel } from '@okr/shared-models';

/** connectFinish and syncNow fill the whole Google calendar: the server allows 540 s, the client default is 70 s. */
const SYNC_RUN_TIMEOUT_MS = 540_000;

/**
 * Google calendar sync (spec 1.244): the member's own `calendar-syncs` doc (read only, written by Cloud
 * Functions) and the `calendarSync` callable for every change. Errors stay HttpsErrors whose message is an
 * i18n key (`googleSyncErrorCode`). Never log a grant.
 */
@Injectable({ providedIn: 'root' })
export class CalendarSyncService {
  private readonly firestoreService = inject(FirestoreService);

  /** `syncId` is '<uid>_<tenantId>'; emits undefined while there is no connection. */
  public read(syncId: string): Observable<CalendarSyncModel | undefined> {
    return this.firestoreService.readObject<CalendarSyncModel>(CalendarSyncCollection, syncId);
  }

  /** The Google consent url; the browser leaves the app for it. */
  public connectStart(returnOrigin: string): Promise<{ url: string }> {
    return this.call('connectStart', { returnOrigin });
  }

  /** Activates the grant the OAuth callback parked and fills the calendar. */
  public connectFinish(grant: string): Promise<{ ok: true }> {
    return this.call('connectFinish', { grant }, SYNC_RUN_TIMEOUT_MS);
  }

  public syncNow(): Promise<{ written: number; removed: number }> {
    return this.call('syncNow', {}, SYNC_RUN_TIMEOUT_MS);
  }

  public disconnect(): Promise<{ ok: true }> {
    return this.call('disconnect', {}, SYNC_RUN_TIMEOUT_MS);
  }

  private async call<R>(op: string, data: Record<string, unknown>, timeout?: number): Promise<R> {
    const fn = httpsCallable<Record<string, unknown>, R>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'calendarSync', timeout ? { timeout } : undefined);
    return (await fn({ op, ...data })).data;
  }
}
