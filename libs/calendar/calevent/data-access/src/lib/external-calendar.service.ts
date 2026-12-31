import { Injectable } from '@angular/core';

import type { ExternalCalendarSubscribeData } from '@okr/calendar-calevent-util';
import { activeFirebaseApp } from '@okr/shared-config';

export interface ExternalCalendarSubscribeResult { calendarKey: string; written: number; skipped: number }
export interface ExternalCalendarRefreshResult { written: number; archived: number; skipped: number }
export interface ExternalCalendarUnsubscribeResult { archived: number }

/**
 * Client of the three «Externen Kalender abonnieren» callables (spec 1.240 §6.1, europe-west6, App Check enforced).
 * A subscribed calendar is written only by these functions: the client never writes its doc (the rules deny it).
 *
 * Errors are not caught here: the callables throw `HttpsError(code, '<error code>')` and the caller maps the
 * message with `externalCalendarErrorCode` to its text. `firebase/functions` is imported on demand, as in
 * `CalendarFeedService`, so the service is safe to construct during SSR.
 */
@Injectable({ providedIn: 'root' })
export class ExternalCalendarService {
  /** Checks and test-loads the feed, then creates the calendar; nothing is created when the feed fails. */
  public subscribe(input: ExternalCalendarSubscribeData): Promise<ExternalCalendarSubscribeResult> {
    return this.call<ExternalCalendarSubscribeData, ExternalCalendarSubscribeResult>('subscribeExternalCalendar', {
      url: input.url.trim(), name: input.name.trim(), owner: input.owner, isPublic: input.isPublic,
    });
  }

  /** «Jetzt aktualisieren»: at most once per 5 minutes per calendar (`too-soon` otherwise). */
  public refresh(calendarKey: string): Promise<ExternalCalendarRefreshResult> {
    return this.call<{ calendarKey: string }, ExternalCalendarRefreshResult>('refreshExternalCalendar', { calendarKey });
  }

  /** «Abo beenden»: archives the calendar and all its imported events. */
  public unsubscribe(calendarKey: string): Promise<ExternalCalendarUnsubscribeResult> {
    return this.call<{ calendarKey: string }, ExternalCalendarUnsubscribeResult>('unsubscribeExternalCalendar', { calendarKey });
  }

  private async call<I, O>(name: string, data: I): Promise<O> {
    const { getFunctions, httpsCallable } = await import('firebase/functions');
    const fn = httpsCallable<I, O>(getFunctions(activeFirebaseApp(), 'europe-west6'), name);
    return (await fn(data)).data;
  }
}
