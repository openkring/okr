// apps/functions/src/calendar/answer-modes.ts
//
// The GET-only modes of invitationAnswer (spec 1.191 §7, §8): the personal calendar download
// (`format=ics`), the meeting block on the answer page, and «Beitreten» (`join=1`), which mints a
// short guest pass and redirects into the members' Jitsi room. Pure: answer.ts gathers the facts.

import { JITSI_DOMAIN } from '@okr/shared-constants';

import { eventInTenant } from './invitation';
import { MEETING_OVER_TEXT, MeetingBlock, meetingOpensText } from './mail';
import { decideGuestMeetingAccess, GuestMeetingDecision, GuestMeetingFacts, guestPassName, onlineMeetingRoomName, passExpiry, signJitsiJwt } from './online-meeting.logic';
import { REFUSAL_TEXT } from './refusal';

export type { MeetingBlock };

export type AnswerMode = 'page' | 'ics' | 'join';

/** Which mode a GET asks for. Only the exact values count; anything else is the answer page. */
export function answerModeOf(query: Record<string, unknown>): AnswerMode {
  if (query['format'] === 'ics') return 'ics';
  if (query['join'] === '1') return 'join';
  return 'page';
}

/** The meeting block of the answer page; undefined for gone, cancelled, not enabled, not online, not found. */
export function meetingBlockOf(d: GuestMeetingDecision, joinUrl: string): MeetingBlock | undefined {
  if (d.granted) return { kind: 'open', joinUrl };
  if (d.reason === 'too-early' && d.opensAt) return { kind: 'before', opensAt: d.opensAt };
  if (d.reason === 'over') return { kind: 'over' };
  return undefined;
}

/** «Beitreten»: the personal respond link with `join=1`. */
export function joinUrlOf(respondLink: string): string {
  const url = new URL(respondLink);
  url.searchParams.set('join', '1');
  return url.toString();
}

/** The personal calendar download: the personal respond link with `format=ics` (as in the email). */
export function calendarUrlOf(respondLink: string): string {
  const url = new URL(respondLink);
  url.searchParams.set('format', 'ics');
  return url.toString();
}

const NO_VIDEO_ROOM = { title: 'Kein Video-Raum', message: 'Für diesen Anlass gibt es keinen Video-Raum.' };

/** The result page of a refused «Beitreten». */
export function joinRefusalText(reason: Exclude<GuestMeetingDecision, { granted: true }>['reason'], opensAt?: string): { title: string; message: string } {
  switch (reason) {
    case 'too-early': return opensAt ? { title: 'Video-Raum noch nicht offen', message: meetingOpensText(opensAt) } : NO_VIDEO_ROOM;
    case 'over': return { title: 'Treffen vorbei', message: MEETING_OVER_TEXT };
    case 'cancelled': return REFUSAL_TEXT.cancelled;
    case 'gone': return REFUSAL_TEXT.gone;
    default: return NO_VIDEO_ROOM;
  }
}

/** The invitation fields the guest path reads. */
export interface GuestInvitation {
  isArchived?: boolean;
  tenants?: string[];
  inviteeKey?: string;
  caleventKey?: string;
  inviteeFirstName?: string;
  inviteeLastName?: string;
}

/**
 * The facts for decideGuestMeetingAccess. The event counts only when it belongs to the invitation's
 * single tenant (eventInTenant, as for answering); otherwise it is treated as missing.
 */
export function guestMeetingFactsOf(inv: GuestInvitation | undefined, eventData: Record<string, unknown> | undefined, videoOn: boolean, now: string): GuestMeetingFacts {
  const inTenant = inv ? eventInTenant(eventData, inv.tenants) : undefined;
  const ev = inTenant ? (eventData as Record<string, unknown>) : undefined;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  return {
    invitation: inv ? { isArchived: inv.isArchived, tenants: inv.tenants } : undefined,
    event: ev
      ? {
          tenants: Array.isArray(ev['tenants']) ? (ev['tenants'] as string[]) : [],
          isArchived: ev['isArchived'] === true,
          state: str(ev['state']),
          isOnlineMeeting: ev['isOnlineMeeting'] === true,
          startDate: str(ev['startDate']),
          startTime: str(ev['startTime']),
          durationMinutes: typeof ev['durationMinutes'] === 'number' ? (ev['durationMinutes'] as number) : 0,
          fullDay: ev['fullDay'] === true,
        }
      : undefined,
    videoOn,
    now,
  };
}

/**
 * «Beitreten»: the redirect into the members' room with a guest pass, or the refusal text. Decides
 * with decideGuestMeetingAccess only — never decideAnswer: a locked or declined invitation, or one
 * past the answer cut-off, can still be joined (spec 1.191 §7).
 */
export function guestJoinOutcome(p: {
  inv: GuestInvitation;
  eventData: Record<string, unknown> | undefined;
  videoOn: boolean;
  /** StoreDateTime, Zurich wall clock. */
  nowWall: string;
  /** Epoch seconds. */
  nowEpoch: number;
  jitsiSecret: string;
}): { redirect: string } | { title: string; message: string } {
  const d = decideGuestMeetingAccess(guestMeetingFactsOf(p.inv, p.eventData, p.videoOn, p.nowWall));
  if (!d.granted) return joinRefusalText(d.reason, d.opensAt);
  const tenantId = p.inv.tenants?.[0] ?? '';
  const caleventKey = p.inv.caleventKey ?? '';
  const personKey = p.inv.inviteeKey ?? '';
  if (!tenantId || !caleventKey || !personKey) return NO_VIDEO_ROOM;
  const room = onlineMeetingRoomName(tenantId, caleventKey, p.jitsiSecret);
  const jwt = signJitsiJwt({
    room,
    personKey,
    name: guestPassName(p.inv.inviteeFirstName ?? '', p.inv.inviteeLastName ?? ''),
    moderator: false,
    nbf: p.nowEpoch - 60,
    exp: passExpiry(p.nowEpoch, p.nowWall, d.window.closesAt),
  }, p.jitsiSecret);
  return { redirect: `https://${JITSI_DOMAIN}/${room}?jwt=${jwt}` };
}
