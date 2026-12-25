// apps/functions/src/calendar/invitation.ts
//
// A new invitation notifies the invitee over their channels (spec 1.73 §3): push opening the
// event, and/or an email with one signed «Antworten» link to the answer page (answer-link.ts).
// Read-only on the invitation: `sentAt` is stamped by the client.
//
// Both triggers also keep the invitation part of the invitee's server badge ledger (spec 1.127
// §3.7 B1): `onInvitationCreated` recomputes it before its push (which reads the sum for
// `aps.badge`), `onInvitationWritten` on every later change that can move the count — answered,
// archived, locked, deleted, re-addressed. Recomputed, never +1: the server can read the truth.
//
// `onInvitationWritten` also tells the organisers about an answer, when the event asks for it
// (`calevent.notifyOnAnswer`). It sits on the invitation write because every answer ends there:
// InvitationService.respond in the app and the signed email link (answer.ts) alike.

import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { projectID } from 'firebase-functions/params';
import { getFirestore } from 'firebase-admin/firestore';
import { AvatarInfo } from '@okr/shared-models';
import { getEventLocationName, getCaleventLastDay, isExternalCalevent } from '@okr/shared-util-core';
import { isVideoEnabledIn } from '@okr/video-util';

import { setBadgePartForPerson } from '../badge/person-part';
import { answerFunctionUrl, invitationLinkSecret, respondUrl } from './answer-link';
import { gateOnlineMeeting, invitationIcs } from './invitation-ics';
import { toCalEventDoc } from './index';
import { brandOf, eventUrl, notifyPersons, tenantLinks } from './deliver';
import { eventWhen, invitationAnswerEmail, invitationEmail } from './mail';
import { countOpenInvitations } from './invitation-count';
import { caleventDeepLink, todayStoreDate } from './recipients';

const REGION = 'europe-west6';
const CF_NAME = 'onInvitationCreated';

export interface InvitationDoc {
  tenants?: string[];
  date?: string;
  inviteeKey?: string;
  inviteeFirstName?: string;
  inviteeLastName?: string;
  inviterKey?: string;
  inviterFirstName?: string;
  inviterLastName?: string;
  caleventKey?: string;
  notes?: string;
  state?: string;
  isArchived?: boolean;
  isLocked?: boolean;
}

export interface AnswerableEvent {
  tenants?: string[];
  /** none = a personal event (organiser + invitees only) */
  calendars?: string[];
  name?: string;
  startDate?: string;
  endDate?: string;
  startTime?: string;
  locations?: AvatarInfo[];
  isArchived?: boolean;
  isLocked?: boolean;
  state?: string;
  responsiblePersons?: AvatarInfo[];
  notifyOnAnswer?: boolean;
  /** set = imported from an external calendar (spec 1.240): read-only, never answerable */
  externalUid?: string;
}

/**
 * The event behind an invitation, only when it belongs to the invitation's tenant. `caleventKey` is
 * written by the client, and these functions read with the Admin SDK: without this check an
 * invitation pointing at another tenant's event would mail out that event's name, date and place,
 * and the answer link would write an attendee onto it.
 *
 * Exactly one tenant, because the rule on `tenants` only asks that ONE entry is the writer's: a
 * forged `['other', 'mine']` would otherwise pass as tenant `other`. The `invitations` rule refuses
 * that shape too (and any later change of `tenants` or `caleventKey`); this keeps documents written
 * before that rule from getting through.
 */
export function eventInTenant(data: unknown, tenants: string[] | undefined): AnswerableEvent | undefined {
  const event = data as AnswerableEvent | undefined;
  if (tenants?.length !== 1) return undefined;
  return event?.tenants?.includes(tenants[0]) ? event : undefined;
}

/**
 * Whether a new invitation is pushed/mailed: only when the invitee can actually answer it.
 * keep in sync with libs/shared/util-core/src/lib/invitation.util.ts:isCountableInvitation (and
 * calevent-attendance.util.ts:isCaleventAttendanceClosed) — the app badge and the dashboard
 * invitations card count with that rule, so no push announces an invitation they would not show
 * (spec 1.127 2.4). Difference: the push needs an event (no caleventKey, nothing to open). Both
 * judge an event invitation by the event's last day, so day 2 of a multi-day event counts too.
 * Legacy event docs may lack isLocked/state: undefined reads as "not locked / not cancelled".
 */
export function shouldNotifyInvitation(inv: InvitationDoc, event: AnswerableEvent | undefined, today: string): boolean {
  if (inv.isArchived || inv.isLocked || inv.state !== 'pending') return false;
  if (!inv.tenants?.[0] || !inv.inviteeKey || !inv.caleventKey) return false;
  if (!event || event.isArchived || event.isLocked || event.state === 'cancelled') return false;
  if (isExternalCalevent(event)) return false;   // spec 1.240: an imported event takes no answers
  return getCaleventLastDay({ startDate: event.startDate ?? '', endDate: event.endDate }) >= today;
}

/** The fields `countOpenInvitations` (and so the badge) depends on. */
const COUNTED_FIELDS = ['state', 'isArchived', 'isLocked', 'inviteeKey', 'caleventKey', 'date'] as const;

/**
 * Whether a write changes an invitation the badge counts: a delete, or a change of a counted
 * field or of `tenants`. False on create — `onInvitationCreated` recomputes then — and on any
 * other field (notes, sentAt, the inviter's name).
 */
export function shouldRecomputeInvitations(before: InvitationDoc | undefined, after: InvitationDoc | undefined): boolean {
  if (!before) return false;
  if (!after) return true;
  if (COUNTED_FIELDS.some((field) => before[field] !== after[field])) return true;
  return (before.tenants ?? []).join('\u0000') !== (after.tenants ?? []).join('\u0000');
}

/** The tenants whose ledger a write can move: the previous and the new one, each once. */
export function tenantsToRecompute(before: InvitationDoc | undefined, after: InvitationDoc | undefined): string[] {
  return [...new Set([before?.tenants?.[0] ?? '', after?.tenants?.[0] ?? ''].filter((key) => key.length > 0))];
}

/** The invitees whose count a write can move: the previous and the new one, each once. */
export function inviteesToRecompute(before: InvitationDoc | undefined, after: InvitationDoc | undefined): string[] {
  return [...new Set([before?.inviteeKey ?? '', after?.inviteeKey ?? ''].filter((key) => key.length > 0))];
}

/** Recomputes the invitation part of the person's ledger in the tenant; never throws. */
export function recomputeInvitationBadge(personKey: string, tenantId: string, context: string): Promise<void> {
  return setBadgePartForPerson(personKey, tenantId, 'invitations', () => countOpenInvitations(personKey, tenantId), context);
}

export function invitationPushBody(inviterName: string, when: string): string {
  return when ? `${inviterName} lädt dich ein: ${when}` : `${inviterName} lädt dich ein`;
}

export type InvitationAnswer = 'accepted' | 'declined';

/** The answer a write records, if any: the state changed and now says yes or no. */
export function answerOfWrite(before: InvitationDoc | undefined, after: InvitationDoc | undefined): InvitationAnswer | undefined {
  if (!before || !after || after.isArchived || before.state === after.state) return undefined;
  return after.state === 'accepted' || after.state === 'declined' ? after.state : undefined;
}

/** The organisers of the event and the inviter, each once, without the person who answered. */
export function answerRecipients(inv: InvitationDoc, event: AnswerableEvent): string[] {
  const keys = [...(event.responsiblePersons ?? []).map((person) => person.key), inv.inviterKey ?? ''];
  return [...new Set(keys)].filter((key) => key.length > 0 && key !== inv.inviteeKey);
}

export function invitationAnswerPushBody(inviteeName: string, answer: InvitationAnswer): string {
  return answer === 'accepted' ? `${inviteeName} hat zugesagt` : `${inviteeName} hat abgesagt`;
}

/** Tells the organisers about an answer, when the event asks for it. Same channels as any calendar notification. */
async function notifyAnswer(inv: InvitationDoc, invitationKey: string, answer: InvitationAnswer): Promise<void> {
  const tenantId = inv.tenants?.[0] ?? '';
  const caleventKey = inv.caleventKey ?? '';
  if (!tenantId || !caleventKey) return;
  const eventSnap = await getFirestore().collection('calevents').doc(caleventKey).get();
  const event = eventInTenant(eventSnap.data(), inv.tenants);
  if (!event?.notifyOnAnswer || event.isArchived) return;
  const personKeys = answerRecipients(inv, event);
  if (personKeys.length === 0) return;

  const inviteeName = `${inv.inviteeFirstName ?? ''} ${inv.inviteeLastName ?? ''}`.trim();
  const links = await tenantLinks(tenantId);
  await notifyPersons({
    personKeys,
    tenantId,
    ruleKey: `calevent:${caleventKey}`,
    context: 'onInvitationWritten',
    push: {
      source: 'event',
      type: 'calevent',
      tenantId,
      title: event.name ?? '',
      body: invitationAnswerPushBody(inviteeName, answer),
      url: caleventDeepLink(caleventKey),
      // per invitation: a changed answer replaces the banner, two people answering do not
      channelId: `invitation.${invitationKey}.answer`,
    },
    email: () => invitationAnswerEmail({
      ...brandOf(links),
      eventName: event.name ?? '',
      when: eventWhen(event.startDate, event.startTime),
      location: getEventLocationName(event),
      inviteeName,
      answer,
      eventUrl: eventUrl(links, caleventKey),
    }),
  });
}

export const onInvitationCreated = onDocumentCreated(
  { document: 'invitations/{invitationId}', region: REGION, secrets: [invitationLinkSecret] },
  async (trigger) => {
    const inv = trigger.data?.data() as InvitationDoc | undefined;
    if (!inv) return;
    const invitationKey = trigger.params.invitationId;
    // Before the push below: it reads the ledger sum for the native badge.
    await recomputeInvitationBadge(inv.inviteeKey ?? '', inv.tenants?.[0] ?? '', CF_NAME);
    const eventSnap = inv.caleventKey ? await getFirestore().collection('calevents').doc(inv.caleventKey).get() : undefined;
    const event = eventInTenant(eventSnap?.data(), inv.tenants);
    if (!shouldNotifyInvitation(inv, event, todayStoreDate()) || !event) return;

    const tenantId = inv.tenants?.[0] ?? '';
    const caleventKey = inv.caleventKey ?? '';
    const inviteeKey = inv.inviteeKey ?? '';
    const inviterName = `${inv.inviterFirstName ?? ''} ${inv.inviterLastName ?? ''}`.trim();
    const when = eventWhen(event.startDate, event.startTime);
    const links = await tenantLinks(tenantId);
    const secret = invitationLinkSecret.value();
    const base = answerFunctionUrl(projectID.value());
    const personalUrl = respondUrl(base, invitationKey, inviteeKey, secret);
    const calendarLink = new URL(personalUrl);
    calendarLink.searchParams.set('format', 'ics');
    const eventData = eventSnap?.data() ?? {};
    // online wording only while the tenant's video block is on (same read as answer.ts / online-meeting.ts)
    const videoOn = isVideoEnabledIn((await getFirestore().collection('app-config').doc(tenantId).get()).data()?.['enabledFeatures']);
    const icsEvent = gateOnlineMeeting(toCalEventDoc(eventSnap?.id ?? caleventKey, eventData), videoOn);

    await notifyPersons({
      personKeys: [inviteeKey],
      tenantId,
      ruleKey: `calevent:${caleventKey}`,
      context: CF_NAME,
      // a guest without an app account answers through the signed links in the email
      emailWithoutAccount: true,
      push: {
        source: 'invitation',
        type: 'calevent',
        tenantId,
        title: event.name ?? '',
        body: invitationPushBody(inviterName, when),
        url: caleventDeepLink(caleventKey),
        channelId: `invitation.${invitationKey}`,
        // web: one new open invitation → +1 in the device ledger, de-duplicated by key (spec
        // 1.93); the service worker needs it. Native badges use the recomputed server ledger.
        badgeAdd: 'invitation',
        badgeId: invitationKey,
      },
      email: () => ({
        ...invitationEmail({
          ...brandOf(links),
          eventName: event.name ?? '',
          when,
          location: getEventLocationName(event),
          inviterName,
          note: inv.notes ?? '',
          respondUrl: personalUrl,
          calendarUrl: calendarLink.toString(),
          isOnlineMeeting: icsEvent.isOnlineMeeting === true,
        }),
        attachment: { ...invitationIcs(icsEvent, personalUrl), contentType: 'text/calendar; charset=utf-8; method=PUBLISH' },
      }),
    });
  },
);

/**
 * Keeps the invitation part of the server badge ledger on every later change (see file head).
 * Creates are skipped — `onInvitationCreated` handles them. A change of tenant recomputes the
 * old and the new tenant.
 */
export const onInvitationWritten = onDocumentWritten(
  // explicit cap (europe-west6 CPU quota is full, see init.ts)
  { document: 'invitations/{invitationId}', region: REGION, maxInstances: 5 },
  async (trigger) => {
    const before = trigger.data?.before?.exists ? (trigger.data.before.data() as InvitationDoc) : undefined;
    const after = trigger.data?.after?.exists ? (trigger.data.after.data() as InvitationDoc) : undefined;
    if (!shouldRecomputeInvitations(before, after)) return;
    for (const tenantId of tenantsToRecompute(before, after)) {
      for (const personKey of inviteesToRecompute(before, after)) {
        await recomputeInvitationBadge(personKey, tenantId, 'onInvitationWritten');
      }
    }
    const answer = answerOfWrite(before, after);
    if (answer && after) await notifyAnswer(after, trigger.params.invitationId, answer);
  },
);
