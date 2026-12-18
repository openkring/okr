/**
 * Callable `getOnlineMeetingToken` (spec 1.184, §5 and §6): gathers the facts from Firestore, lets the pure
 * logic decide, and hands out a short-lived Jitsi pass. Refusals are a normal result, not an error.
 */
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { defineSecret } from 'firebase-functions/params';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { JITSI_DOMAIN } from '@okr/shared-constants';
import { isVideoEnabledIn } from '@okr/video-util';
import { zurichStoreDate, zurichStoreDateTime, type OnlineMeetingTokenResponse } from '@okr/shared-util-core';
import { isActiveMembership } from '../newsletter/tenant-link.logic';
import { decideOnlineMeetingAccess, isValidCalEventKey, onlineMeetingRoomName, passExpiry, signJitsiJwt, type OnlineMeetingFacts } from './online-meeting.logic';

import { onSecureCall } from '../_shared/secure-call';
export const jitsiAppSecret = defineSecret('JITSI_APP_SECRET');

type Doc = Record<string, any>;

async function isActiveMemberOf(db: Firestore, personKey: string, groupKey: string, today: string): Promise<boolean> {
  if (!personKey || !groupKey) return false;
  const snap = await db
    .collection('memberships')
    .where('memberKey', '==', personKey)
    .where('orgKey', '==', groupKey)
    .where('orgModelType', '==', 'group')
    .get();
  return snap.docs.some((d) => isActiveMembership(d.data(), today));
}

async function gatherFacts(db: Firestore, uid: string, calEventKey: string, user: Doc, now: string): Promise<OnlineMeetingFacts> {
  const personKey: string = user['personKey'] ?? '';
  const today = zurichStoreDate();
  const evSnap = await db.collection('calevents').doc(calEventKey).get();
  const ev = evSnap.exists ? (evSnap.data() as Doc) : undefined;
  const base = { personKey, callerTenants: (user['tenants'] ?? []) as string[], now };
  if (!ev) return { ...base, event: undefined, videoOn: false, isAdmin: false, isCalendarGroupMember: false, meetings: [] };

  const eventTenant: string = (ev['tenants'] ?? [])[0] ?? '';
  const cfg = eventTenant ? await db.collection('app-config').doc(eventTenant).get() : undefined;
  const videoOn = isVideoEnabledIn(cfg?.data()?.['enabledFeatures']);

  let isCalendarGroupMember = false;
  for (const calKey of (ev['calendars'] ?? []) as string[]) {
    const owner: string = (await db.collection('calendars').doc(calKey).get()).data()?.['owner'] ?? '';
    if (owner.startsWith('group.') && (await isActiveMemberOf(db, personKey, owner.slice('group.'.length), today))) {
      isCalendarGroupMember = true;
      break;
    }
  }

  const meetingsSnap = eventTenant
    ? await db.collection('meetings').where('calEventKey', '==', calEventKey).where('tenants', 'array-contains', eventTenant).get()
    : undefined;
  const meetings = await Promise.all(
    (meetingsSnap?.docs ?? []).map(async (d) => {
      const m = d.data() as Doc;
      return {
        isGroupMember: await isActiveMemberOf(db, personKey, m['groupKey'] ?? '', today),
        chairKey: m['chair']?.key ?? '',
        secretaryKey: m['secretary']?.key ?? '',
        attendeeKeys: ((m['attendees'] ?? []) as Doc[]).map((a) => a['person']?.key).filter((k): k is string => !!k),
      };
    }),
  );

  return {
    ...base,
    event: {
      tenants: ev['tenants'] ?? [],
      isArchived: ev['isArchived'],
      state: ev['state'],
      isOnlineMeeting: ev['isOnlineMeeting'],
      startDate: ev['startDate'] ?? '',
      startTime: ev['startTime'] ?? '',
      durationMinutes: ev['durationMinutes'] ?? 0,
      fullDay: ev['fullDay'] === true,
      attendees: ev['attendees'] ?? [],
      responsiblePersons: ev['responsiblePersons'] ?? [],
    },
    videoOn,
    isAdmin: user['roles']?.['admin'] === true,
    isCalendarGroupMember,
    meetings,
  };
}

export const getOnlineMeetingToken = onSecureCall('getOnlineMeetingToken',
  { cors: true, region: 'europe-west6', enforceAppCheck: true, secrets: [jitsiAppSecret] },
  async (request): Promise<OnlineMeetingTokenResponse> => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'Must be authenticated');
    const calEventKey = (request.data as { calEventKey?: string } | undefined)?.calEventKey;
    if (!calEventKey || typeof calEventKey !== 'string') throw new HttpsError('invalid-argument', 'calEventKey required');
    if (!isValidCalEventKey(calEventKey)) return { ok: false, reason: 'not-found' };

    const db = getFirestore();
    const userSnap = await db.collection('users').doc(uid).get();
    if (!userSnap.exists) return { ok: false, reason: 'not-member' };
    const user = userSnap.data() as Doc;
    if (user['isArchived']) throw new HttpsError('permission-denied', 'User is archived');

    const now = zurichStoreDateTime();
    const facts = await gatherFacts(db, uid, calEventKey, user, now);
    const decision = decideOnlineMeetingAccess(facts);
    if (!decision.granted) {
      logger.info('getOnlineMeetingToken', { uid, calEventKey, granted: false, reason: decision.reason });
      return decision.opensAt ? { ok: false, reason: decision.reason, opensAt: decision.opensAt } : { ok: false, reason: decision.reason };
    }

    const secret = jitsiAppSecret.value();
    const personKey = facts.personKey;
    const personSnap = await db.collection('persons').doc(personKey).get();
    const p = personSnap.data() as Doc | undefined;
    const name = `${p?.['firstName'] ?? ''} ${p?.['lastName'] ?? ''}`.trim() || 'Gast';
    const nowEpoch = Math.floor(Date.now() / 1000);
    const exp = passExpiry(nowEpoch, now, decision.window.closesAt);
    const room = onlineMeetingRoomName(facts.event!.tenants[0], calEventKey, secret);
    const jwt = signJitsiJwt({ room, personKey, name, moderator: decision.moderator, nbf: nowEpoch - 60, exp }, secret);
    logger.info('getOnlineMeetingToken', { uid, calEventKey, granted: true, reason: decision.moderator ? 'moderator' : 'member' });
    return { ok: true, domain: JITSI_DOMAIN, roomName: room, jwt, expiresAt: decision.window.closesAt };
  },
);
