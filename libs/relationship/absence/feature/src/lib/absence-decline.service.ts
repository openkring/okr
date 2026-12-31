import { inject, Injectable } from '@angular/core';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { CalEventCollection, CalEventModel, UserModel } from '@okr/shared-models';
import { DateFormat, getAvatarInfoForCurrentUser, getSystemQuery, getTodayStr, warn } from '@okr/shared-util-core';

import { CalEventService } from '@okr/calendar-calevent-data-access';
import { DeclineItem, DeclinePlan, declineQueryStart, planDeclines } from '@okr/relationship-absence-util';
import { InvitationService } from '@okr/relationship-invitation-data-access';

/** Without a connection a Firestore call may never settle; after this time it counts as failed. */
const TIME_LIMIT_MS = 15_000;

class TimeLimitError extends Error {}

/** Finds and declines a person's events during their absence, through the same paths as a single answer. */
@Injectable({ providedIn: 'root' })
export class AbsenceDeclineService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly calEventService = inject(CalEventService);
  private readonly invitationService = inject(InvitationService);

  /**
   * The person's events of `from`..`to` in all calendars of the tenant. Read from the server, never from the cache;
   * throws when the server does not answer in time.
   */
  public async find(personKey: string, from: string, to: string): Promise<DeclinePlan> {
    const [events, invitations] = await withTimeLimit(Promise.all([
      this.firestoreService.getDataFromServerStrict<CalEventModel>(CalEventCollection, [
        ...getSystemQuery(this.env.tenantId),
        { key: 'startDate', operator: '>=', value: declineQueryStart(from) },
        { key: 'startDate', operator: '<=', value: to },
      ], 'startDate'),
      this.invitationService.readOfInvitee(personKey),
    ]));
    return planDeclines(events, invitations, personKey, from, to, getTodayStr(DateFormat.StoreDate));
  }

  /**
   * Declines the events for the signed-in person, one after the other and without a toast.
   *
   * A failed event does not stop the others. One that gets no answer in time does: the connection is gone, so nothing
   * further is written. That one write may still arrive later.
   * @param items the `open` group of a plan; the locks are not checked again here
   * @returns the items that failed or were not tried any more. An invitation among them may be answered although the
   *          event's attendee list was not written, so `state` does not tell whether to try again.
   */
  public async decline(items: DeclineItem[], currentUser: UserModel): Promise<DeclineItem[]> {
    const failed: DeclineItem[] = [];
    for (const [index, item] of items.entries()) {
      try {
        if (!await withTimeLimit(this.answer(item, currentUser))) failed.push(item);
      } catch (ex) {
        warn(`AbsenceDeclineService.decline(${item.event.okey}): ${ex}`);
        if (ex instanceof TimeLimitError) return [...failed, ...items.slice(index)];
        failed.push(item);
      }
    }
    return failed;
  }

  private async answer({ event, invitation }: DeclineItem, currentUser: UserModel): Promise<boolean> {
    if (invitation) {
      // respond changes what it gets
      return await this.invitationService.respond(structuredClone(invitation), 'declined', currentUser, undefined, undefined, { silent: true });
    }
    // an existing entry keeps its stored person
    const key = currentUser.personKey?.toLowerCase();
    const subject = event.attendees?.find((a) => a.person?.key?.toLowerCase() === key)?.person ?? getAvatarInfoForCurrentUser(currentUser);
    if (!subject?.key) return false;
    return !!await this.calEventService.answerAttendance(event.okey, subject, 'declined', { silent: true });
  }
}

/** Rejects with a TimeLimitError when `work` has not settled in time. `work` itself cannot be stopped. */
function withTimeLimit<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeLimitError(`no answer after ${TIME_LIMIT_MS} ms`)), TIME_LIMIT_MS);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
