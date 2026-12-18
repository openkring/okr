import { computed, inject, Injectable, Injector, Signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { AlertController, ToastController } from '@ionic/angular';
import { combineLatest, map, of } from 'rxjs';

import { applyAttendanceFor, CALEVENT_I18N_KEYS, formatDateTimeLabel, grantorAttendOptions, GrantorContext, isAttendanceClosed, mayJoinOpenCalevent } from '@okr/calendar-calevent-util';
import { InvitationService } from '@okr/relationship-invitation-data-access';
import { MandateService, notifyGrantor } from '@okr/relationship-mandate-data-access';
import { MANDATE_I18N_KEYS } from '@okr/relationship-mandate-util';
import { MembershipService } from '@okr/relationship-membership-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { CalendarCollection, CalendarModel, CalEventCollection, CalEventModel, CalEventModelName, InvitationModel, InvitationModelName, MandateAction, MandateModel } from '@okr/shared-models';
import { lazyService, notify, resourceParams, showToast } from '@okr/shared-util-angular';
import { fill, getAvatarInfoForCurrentUser, getSystemQuery, newAvatarInfo, warn } from '@okr/shared-util-core';

import { MandateStore } from './mandate.store';
import { loadTaskService } from '@okr/project-task-data-access';

const NO_ORGS: { key: string; orgKeys: string[] }[] = [];
const NO_INVITATIONS: InvitationModel[] = [];
const NO_CALENDARS: CalendarModel[] = [];

/**
 * Signing a grantor up for an event, or off it, under a family Vollmacht (spec 1.180 §5.2). There is one place for it,
 * so the calendar list (`CalEventStore`) and the calendar section (`CalendarStore`) behave the same way.
 *
 * - **What the checks need per grantor** (`contexts`): first name, the calendars of the orgs they belong to (their
 *   group reach) and their invitations. All of it is loaded only for grantors whose `calevent.attend` Vollmacht is
 *   active today. The calendar and invitation reads reuse the stores' cached tenant queries.
 * - **Which rows the ActionSheet offers** (`options`): every check that runs for the user's own sign-up runs for the
 *   grantor.
 * - **The write** (`changeAttendanceFor`): it re-reads the Vollmacht from the server, honours the event's lock and
 *   closed state, answers the grantor's invitation if there is one (otherwise it writes `attendees` only), stamps
 *   `actedByKey`, and tells the grantor with a task (§5.3).
 * - **Answering a grantor's invitation** (`answerInvitationFor`): the same re-read, for `invitation.answer`, used by the
 *   invitations list and the invitations section.
 */
@Injectable({ providedIn: 'root' })
export class GrantorAttendanceService {
  private readonly appStore = inject(AppStore);
  private readonly mandateStore = inject(MandateStore);
  private readonly mandateService = inject(MandateService);
  private readonly membershipService = inject(MembershipService);
  private readonly invitationService = inject(InvitationService);
  private readonly toastController = inject(ToastController);
  private readonly alertController = inject(AlertController);
  private readonly i18n = inject(I18nService).translateAll(CALEVENT_I18N_KEYS);
  private readonly mandateI18n = inject(I18nService).translateAll(MANDATE_I18N_KEYS);
  // Lazy: the notice is the only use, and only after a delegated change.
  private readonly taskService = lazyService(inject(Injector), loadTaskService);

  /** grantors who gave me `calevent.attend` and whose Vollmacht is active today */
  private readonly grantorKeys: Signal<string[]> = this.mandateStore.grantorKeysFor('calevent.attend');
  private readonly params = resourceParams(() => ({ grantorKeys: this.grantorKeys(), tenantId: this.appStore.tenantId() }));

  private readonly membershipsResource = rxResource({
    params: this.params,
    stream: ({ params }) => params.grantorKeys.length === 0 ? of(NO_ORGS) : combineLatest(params.grantorKeys.map(key =>
      this.membershipService.listOrgsOfMember(key, 'person').pipe(map(orgKeys => ({ key, orgKeys }))))),
  });

  /** only the grantors' invitations, one live query per grantor */
  private readonly invitationsResource = rxResource({
    params: this.params,
    stream: ({ params }) => params.grantorKeys.length === 0 ? of(NO_INVITATIONS)
      : this.invitationService.listOfInvitees(params.grantorKeys),
  });

  /** the same cached tenant stream as the stores' `calendarsResource` */
  private readonly calendarsResource = rxResource({
    params: this.params,
    stream: ({ params }) => params.grantorKeys.length === 0 ? of(NO_CALENDARS)
      : this.appStore.firestoreService.searchData<CalendarModel>(CalendarCollection, getSystemQuery(params.tenantId), 'name', 'asc'),
  });

  private readonly groupCalendarKeys = computed(() => (this.calendarsResource.value() ?? NO_CALENDARS)
    .filter(cal => cal.owner?.startsWith('group.') === true)
    .map(cal => cal.okey));

  /** per active `calevent.attend` grantor: first name, the calendars of their orgs, their invitations */
  public readonly contexts: Signal<GrantorContext[]> = computed(() => {
    const calendars = this.calendarsResource.value() ?? NO_CALENDARS;
    const memberships = this.membershipsResource.value() ?? NO_ORGS;
    const invitations = this.invitationsResource.value() ?? NO_INVITATIONS;
    const mandates = this.mandateStore.activeAsGrantee();
    return this.grantorKeys().map(key => {
      const orgKeys = memberships.find(m => m.key === key)?.orgKeys ?? [];
      return {
        key,
        name: mandates.find(m => m.grantorKey === key)?.grantor?.name1 || this.appStore.getPerson(key)?.firstName || '',
        calendarKeys: calendars.filter(cal => orgKeys.includes(cal.owner)).map(cal => cal.okey),
        invitations: invitations.filter(inv => inv.inviteeKey === key),
      };
    });
  });

  /** The grantors I may sign up or off for on this event, each with their current state. */
  public options(calEvent: CalEventModel): { key: string; name: string; state: string }[] {
    const contexts = this.contexts();
    if (contexts.length === 0) return [];
    const groupCalendarKeys = this.groupCalendarKeys();
    return grantorAttendOptions(calEvent, contexts.map(ctx => ({
      key: ctx.key,
      name: ctx.name,
      hasInvitation: ctx.invitations.some(inv => inv.caleventKey === calEvent.okey),
      mayJoinOpen: mayJoinOpenCalevent(calEvent.calendars, groupCalendarKeys, ctx.calendarKeys),
    })));
  }

  /**
   * Signs `grantorKey` up for `calEvent`, or off it, in my name.
   *
   * The Vollmacht is re-read from the server first. A Vollmacht revoked elsewhere since the list loaded is refused
   * with a toast, and so is a check that cannot reach the server. The re-read Vollmacht must be a family Vollmacht of
   * exactly this grantor, given to me, that includes `calevent.attend`. The person written onto the event is built
   * from `grantorKey`, never from the avatar stored on the Vollmacht.
   * @returns true when the change was written (the notice is best effort), false when it was refused or failed
   */
  public async changeAttendanceFor(calEvent: CalEventModel, grantorKey: string, newState: 'accepted' | 'declined'): Promise<boolean> {
    const currentUser = this.appStore.currentUser();
    const actor = currentUser ? getAvatarInfoForCurrentUser(currentUser) : undefined;
    if (!currentUser || !actor?.key || !grantorKey) return false;
    if (calEvent.isLocked) {
      await notify(this.alertController, this.i18n.locked_title(), this.i18n.locked_hint(), this.i18n.ok());
      return false;
    }
    if (isAttendanceClosed(calEvent)) return false;
    const context = this.contexts().find(ctx => ctx.key === grantorKey);
    if (!context) return false;
    const mandate = await this.checkedMandate(grantorKey, actor.key, 'calevent.attend', context.name);
    if (!mandate) return false;
    // the same name the grantor's own answer writes (the person's first and last name); a grantor the app has not
    // loaded is named as on the Vollmacht, never ''
    const person = this.appStore.getPerson(grantorKey);
    const subject = person
      ? newAvatarInfo(grantorKey, person.firstName, person.lastName, 'person', '', '', '')
      : newAvatarInfo(grantorKey, mandate.grantor?.name1 || context.name, mandate.grantor?.name2 ?? '', 'person', '', '', '');

    // the waiting-list hint is read from the event as loaded, before the write — as for my own sign-up
    const { waitlisted } = applyAttendanceFor(calEvent.attendees, subject, newState, actor.key, calEvent.maxAttendees);
    const invitation = context.invitations.find(inv => inv.caleventKey === calEvent.okey);
    if (invitation) {
      if (invitation.isLocked) {
        await notify(this.alertController, this.i18n.invitation_locked_title(), this.i18n.invitation_locked_hint(), this.i18n.ok());
        return false;
      }
      if (!await this.invitationService.respond(invitation, newState, currentUser, undefined, actor.key)) return false;
    } else {
      // computed from the STORED list, never from calEvent.attendees: a stale copy would erase every answer
      // given since it was loaded (2026-12-17)
      const written = await this.appStore.firestoreService.updateFieldsFromStored<CalEventModel>(CalEventCollection, calEvent.okey, stored =>
        ({ attendees: applyAttendanceFor(stored.attendees, subject, newState, actor.key, stored.maxAttendees).attendees }),
        this.i18n.update_error());
      if (!written) return false;
      calEvent.attendees = written['attendees'] as CalEventModel['attendees'];
      await showToast(this.toastController, this.i18n.update_conf());
    }
    if (waitlisted) await showToast(this.toastController, this.i18n.attendance_waitlist_hint());

    const text = fill(newState === 'accepted' ? this.mandateI18n.notice_attend() : this.mandateI18n.notice_unattend(), {
      actor: actor.name1,
      event: `${calEvent.name}, ${formatDateTimeLabel(calEvent.startDate, calEvent.startTime)}`,
    });
    try {
      await notifyGrantor(await this.taskService(), mandate, actor, subject, text, { modelType: CalEventModelName, key: calEvent.okey });
    } catch (ex) {
      warn(`GrantorAttendanceService.changeAttendanceFor(notice): ${(ex as Error).message}`);
    }
    return true;
  }

  /**
   * Answers the invitation of a grantor in my name (spec 1.180 §5.2, Invitations): the same checks as the invitee's own
   * answer (lock, event cancelled / locked / over), then the Vollmacht re-read with `invitation.answer`, then
   * `InvitationService.respond` with me as `actedByKey`, then the notice to the grantor (§5.3).
   * @returns true when the answer was written
   */
  public async answerInvitationFor(invitation: InvitationModel, newState: 'accepted' | 'declined'): Promise<boolean> {
    const currentUser = this.appStore.currentUser();
    const actor = currentUser ? getAvatarInfoForCurrentUser(currentUser) : undefined;
    const grantorKey = invitation.inviteeKey;
    if (!currentUser || !actor?.key || !grantorKey || grantorKey === actor.key) return false;
    if (invitation.isLocked) {
      await notify(this.alertController, this.i18n.invitation_locked_title(), this.i18n.invitation_locked_hint(), this.i18n.ok());
      return false;
    }
    if (!await this.invitationService.isAnswerable(invitation)) return false;   // the event was cancelled, locked or is over
    const name = this.mandateStore.activeAsGrantee().find(m => m.grantorKey === grantorKey)?.grantor?.name1
      || invitation.inviteeFirstName || this.appStore.getPerson(grantorKey)?.firstName || '';
    const mandate = await this.checkedMandate(grantorKey, actor.key, 'invitation.answer', name);
    if (!mandate) return false;

    if (!await this.invitationService.respond(invitation, newState, currentUser, undefined, actor.key)) return false;

    const subject = newAvatarInfo(grantorKey, invitation.inviteeFirstName || name, invitation.inviteeLastName ?? '', 'person', '', '', '');
    // the same wording as a sign-up or sign-off from the event list: the grantor learns what was answered
    const text = fill(newState === 'accepted' ? this.mandateI18n.notice_attend() : this.mandateI18n.notice_unattend(), {
      actor: actor.name1,
      event: `${invitation.name}, ${formatDateTimeLabel(invitation.date)}`,
    });
    const link = invitation.caleventKey
      ? { modelType: CalEventModelName, key: invitation.caleventKey }
      : { modelType: InvitationModelName, key: invitation.okey };
    try {
      await notifyGrantor(await this.taskService(), mandate, actor, subject, text, link);
    } catch (ex) {
      warn(`GrantorAttendanceService.answerInvitationFor(notice): ${(ex as Error).message}`);
    }
    return true;
  }

  /**
   * The family Vollmacht of `grantorKey` to me that includes `action`, re-read from the server. A Vollmacht revoked
   * elsewhere since the list loaded is refused with a toast (and the store reloads), and so is a check that cannot
   * reach the server. The re-read Vollmacht must be a family Vollmacht of exactly this grantor, given to me.
   * @returns the checked Vollmacht, or undefined after the user was told why not
   */
  private async checkedMandate(grantorKey: string, granteeKey: string, action: MandateAction, name: string): Promise<MandateModel | undefined> {
    const held = this.mandateStore.activeAsGrantee()
      .find(m => m.kind === 'family' && m.grantorKey === grantorKey && m.actions.includes(action));
    if (!held) return undefined;
    let mandate: MandateModel | undefined;
    try {
      mandate = await this.mandateService.readActive(held.okey, this.appStore.tenantId());
    } catch (ex) {
      warn(`GrantorAttendanceService.checkedMandate: ${(ex as Error).message}`);
      await showToast(this.toastController, this.mandateI18n.mandate_check_error());
      return undefined;
    }
    if (!mandate || mandate.kind !== 'family' || mandate.grantorKey !== grantorKey
        || mandate.granteeKey !== granteeKey || !mandate.actions.includes(action)) {
      await showToast(this.toastController, fill(this.mandateI18n.mandate_inactive(), { name }));
      this.mandateStore.reload();
      return undefined;
    }
    return mandate;
  }
}
