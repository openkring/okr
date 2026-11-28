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
  integrationOn: boolean;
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
  if (!f.integrationOn) return refuse('not-enabled');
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
