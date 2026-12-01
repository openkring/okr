/**
 * Pure access decision, room name and Jitsi pass for online meetings (spec 1.184, §5 and §6).
 * No Firestore and no firebase-functions here: the callable gathers the facts and calls these.
 */
import { createHmac } from 'node:crypto';
import { JITSI_DOMAIN } from '@okr/shared-constants';
import { getOnlineMeetingPhase, getOnlineMeetingWindow, type OnlineMeetingRefusal, type OnlineMeetingWindow } from '@okr/shared-util-core';

export type OnlineMeetingFacts = {
  event:
    | {
        tenants: string[];
        isArchived?: boolean;
        state?: string;
        isOnlineMeeting?: boolean;
        startDate: string;
        startTime: string;
        durationMinutes: number;
        fullDay: boolean;
        attendees?: { person: { key: string } }[];
        responsiblePersons?: { key: string }[];
      }
    | undefined;
  videoOn: boolean;
  callerTenants: string[];
  personKey: string;
  isAdmin: boolean;
  isCalendarGroupMember: boolean;
  meetings: { isGroupMember: boolean; chairKey: string; secretaryKey: string; attendeeKeys: string[] }[];
  /** StoreDateTime, local wall clock. */
  now: string;
};

export type OnlineMeetingDecision =
  | { granted: true; moderator: boolean; window: OnlineMeetingWindow }
  | { granted: false; reason: OnlineMeetingRefusal; opensAt?: string };

const refuse = (reason: OnlineMeetingRefusal, opensAt?: string): OnlineMeetingDecision => (opensAt ? { granted: false, reason, opensAt } : { granted: false, reason });

export function decideOnlineMeetingAccess(f: OnlineMeetingFacts): OnlineMeetingDecision {
  const ev = f.event;
  if (!ev || ev.isArchived) return refuse('not-found');
  if (!f.videoOn) return refuse('not-enabled');
  if (!f.callerTenants.some((t) => ev.tenants.includes(t))) return refuse('not-found');
  if (ev.state === 'cancelled') return refuse('cancelled');
  if (ev.isOnlineMeeting !== true) return refuse('not-online');
  const window = getOnlineMeetingWindow(ev);
  if (!window) return refuse('not-online');
  const phase = getOnlineMeetingPhase(window, f.now);
  if (phase === 'before') return refuse('too-early', window.opensAt);
  if (phase === 'over') return refuse('over');

  const key = f.personKey;
  if (!key) return refuse('not-member');
  const responsible = (ev.responsiblePersons ?? []).some((p) => p.key === key);
  const moderator = f.isAdmin || responsible || f.meetings.some((m) => m.chairKey === key || m.secretaryKey === key);
  const member =
    moderator ||
    (ev.attendees ?? []).some((a) => a.person?.key === key) ||
    f.isCalendarGroupMember ||
    f.meetings.some((m) => m.isGroupMember || m.attendeeKeys.includes(key));
  if (!member) return refuse('not-member');
  return { granted: true, moderator, window };
}

export type GuestMeetingFacts = {
  invitation: { isArchived?: boolean; tenants?: string[] } | undefined;
  event:
    | {
        tenants: string[];
        isArchived?: boolean;
        state?: string;
        isOnlineMeeting?: boolean;
        startDate: string;
        startTime: string;
        durationMinutes: number;
        fullDay: boolean;
      }
    | undefined;
  videoOn: boolean;
  /** StoreDateTime, Europe/Zurich wall clock. */
  now: string;
};

export type GuestMeetingDecision = { granted: true; window: OnlineMeetingWindow } | { granted: false; reason: 'gone' | OnlineMeetingRefusal; opensAt?: string };

const refuseGuest = (reason: 'gone' | OnlineMeetingRefusal, opensAt?: string): GuestMeetingDecision => (opensAt ? { granted: false, reason, opensAt } : { granted: false, reason });

/** A guest holds a signed invitation link: the invitation is the membership, so no membership checks here. */
export function decideGuestMeetingAccess(f: GuestMeetingFacts): GuestMeetingDecision {
  const inv = f.invitation;
  if (!inv || inv.isArchived) return refuseGuest('gone');
  const ev = f.event;
  if (!ev || ev.isArchived) return refuseGuest('not-found');
  if (!f.videoOn) return refuseGuest('not-enabled');
  const tenant = inv.tenants?.[0];
  if (!tenant || !ev.tenants.includes(tenant)) return refuseGuest('not-found');
  if (ev.state === 'cancelled') return refuseGuest('cancelled');
  if (ev.isOnlineMeeting !== true) return refuseGuest('not-online');
  const window = getOnlineMeetingWindow(ev);
  if (!window) return refuseGuest('not-online');
  const phase = getOnlineMeetingPhase(window, f.now);
  if (phase === 'before') return refuseGuest('too-early', window.opensAt);
  if (phase === 'over') return refuseGuest('over');
  return { granted: true, window };
}

/** Display name on the guest's Jitsi pass. */
export function guestPassName(firstName: string, lastName: string): string {
  const name = `${firstName.trim()} ${lastName.trim()}`.trim();
  return name ? `${name} (Gast)` : 'Gast';
}

/** Derived, never stored: not guessable without the secret, stable per event. */
export function onlineMeetingRoomName(tenantId: string, calEventKey: string, secret: string): string {
  return `${tenantId}-${createHmac('sha256', secret).update(`${tenantId}|${calEventKey}`).digest('hex').slice(0, 16)}`;
}

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');

/** HS256 pass for the Jitsi server; `nbf` and `exp` are epoch seconds. */
export function signJitsiJwt(input: { room: string; personKey: string; name: string; moderator: boolean; nbf: number; exp: number }, secret: string): string {
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({
    iss: 'kring',
    aud: 'kring',
    sub: JITSI_DOMAIN,
    room: input.room,
    nbf: input.nbf,
    exp: input.exp,
    context: { user: { id: input.personKey, name: input.name, moderator: input.moderator } },
  });
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

const MAX_PASS_SECONDS = 6 * 3600;

/** Epoch seconds of a StoreDateTime `yyyyMMddHHmmss`, read as UTC: only ever used for differences. */
function wallClockSeconds(s: string): number {
  return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14)) / 1000;
}

/** `exp` of the pass: the end of the join window, but never more than 6 h from now. No time zone math. */
export function passExpiry(nowEpoch: number, nowWall: string, closesAtWall: string): number {
  const closesEpoch = nowEpoch + (wallClockSeconds(closesAtWall) - wallClockSeconds(nowWall));
  return Math.min(closesEpoch, nowEpoch + MAX_PASS_SECONDS);
}

/** A calevent okey is a single Firestore document id: non-empty, ≤ 1500 bytes, no slash, not '.' or '..'. */
export function isValidCalEventKey(k: unknown): k is string {
  return typeof k === 'string' && k.length > 0 && k.length <= 1500 && !k.includes('/') && k !== '.' && k !== '..';
}
