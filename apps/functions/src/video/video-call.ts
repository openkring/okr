/**
 * The five ad-hoc video-call callables (spec 1.187 §5–§6, §8). Each one: auth → `users/{uid}`
 * (person, tenant) → the tenant's fail-closed `video` gate → (start, invite) rate limit →
 * a transaction that reads the call, runs `expireRinging` through the pure logic and writes the
 * result → after the commit the pushes, which never fail the call. Refusals are a normal result.
 */
import { HttpsError, type CallableOptions, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { JITSI_DOMAIN } from '@okr/shared-constants';
import { CallCollection, type CallModel } from '@okr/shared-models';
import {
  VIDEO_CALL_MAX_MS,
  VIDEO_CHAT_RING_LIMIT,
  type AnswerVideoCallResponse,
  type InviteToVideoCallResponse,
  type LeaveVideoCallResponse,
  type RejoinVideoCallResponse,
  type StartVideoCallResponse,
  type VideoCallPass,
  type VideoCallRefusal,
  type VideoCallRefused,
} from '@okr/video-util';
import { jitsiAppSecret } from '../calendar/online-meeting';
import { isValidCalEventKey, signJitsiJwt } from '../calendar/online-meeting.logic';
import { matrixAdminToken } from '../matrix-simple/shared';
import { answer, invite, leave, newCall, rejoin, videoCallRoomName, type CallPerson } from './video-call.logic';
import {
  busyKeysAmong, callableKeysAmong, callablePersons, callFromDoc, callToDoc, checkRingRateLimit, isCallableAccount, isVideoOnFor, readCaller, roomMemberKeys,
  tenantCallAccounts, withNames, type VideoCaller,
} from './video-call.facts';
import { sendMissedPush, sendRingPush } from './video-call.push';
import { calleeTenantOf, checkUhuParty, uhuRequestKeyOf, uhuRoomName, type UhuCall } from './video-call.uhu';

import { onSecureCall } from '../_shared/secure-call';
const OPTIONS: CallableOptions = { cors: true, region: 'europe-west6', enforceAppCheck: true, secrets: [jitsiAppSecret] };

/** Upper bound of keys one request may name — the picker never sends more; a guard against fan-out. */
const MAX_INVITEE_KEYS = 50;

const refuse = (reason: VideoCallRefusal): VideoCallRefused => ({ ok: false, reason });

/** A personKey or callId: one Firestore document id. */
const isDocId = (v: unknown): v is string => isValidCalEventKey(v);

function isKeyList(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= MAX_INVITEE_KEYS && v.every(isDocId);
}

/**
 * auth → users/{uid} → video gate. Returns the caller, or a refusal. `uhu` (1.188, O12) names the UHU
 * request a call belongs to: that call needs no `video` add-on, only a request that is `accepted` with the
 * caller as one of its two parties.
 */
async function gate(
  request: CallableRequest<unknown>, db: Firestore, uhu?: { requestKey: string },
): Promise<VideoCaller | VideoCallRefused> {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Must be authenticated');
  const caller = await readCaller(db, uid);
  if (!caller) return refuse('no-account');
  if (uhu) {
    const party = await checkUhuParty(db, uhu.requestKey, caller.personKey);
    return party.ok ? caller : refuse(party.reason);
  }
  if (!(await isVideoOnFor(db, caller.tenantId))) return refuse('not-enabled');
  return caller;
}

/** The UHU request key of an existing call (read outside the transaction, to pick the gate); undefined for any other call. */
async function uhuKeyOfCallId(db: Firestore, callId: unknown): Promise<string | undefined> {
  if (!isDocId(callId)) return undefined;
  const snap = await db.collection(CallCollection).doc(callId).get();
  return snap.exists ? uhuRequestKeyOf(snap.data() as unknown as CallModel) : undefined;
}

const isRefused = (v: VideoCaller | VideoCallRefused): v is VideoCallRefused => 'ok' in v;

/** A Jitsi pass for this call: moderator, `exp` = min(now + 6 h, created + 6 h). */
function passFor(call: CallModel, caller: VideoCaller): VideoCallPass {
  const secret = jitsiAppSecret.value();
  const maxSeconds = VIDEO_CALL_MAX_MS / 1000;
  const now = Math.floor(Date.now() / 1000);
  const exp = Math.min(now + maxSeconds, Math.floor(Date.parse(call.createdAt) / 1000) + maxSeconds);
  const uhuKey = uhuRequestKeyOf(call);
  const roomName = uhuKey ? uhuRoomName(uhuKey) : videoCallRoomName(call.tenants[0], call.okey, secret);
  const jwt = signJitsiJwt({ room: roomName, personKey: caller.personKey, name: caller.name, moderator: true, nbf: now - 60, exp }, secret);
  return { domain: JITSI_DOMAIN, roomName, jwt };
}

type Step<R> = { call: CallModel; missedKeys: string[]; result: R };

/**
 * Read the call in a transaction, apply `step` (which runs `expireRinging` first through the
 * logic function) and write the result. 'gone' when the document does not exist (never created,
 * or deleted by TTL) or belongs to another tenant than the caller's app. `missedKeys` and the
 * result come from the attempt that committed.
 */
async function updateCall<R>(
  db: Firestore,
  callId: string,
  tenantId: string,
  step: (call: CallModel, nowIso: string) => Step<R>,
): Promise<Step<R> | 'gone'> {
  const ref = db.collection(CallCollection).doc(callId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return 'gone' as const;
    const call = callFromDoc(snap.id, snap.data() ?? {});
    // a UHU call lists both clubs (the callee's app finds it by its own tenant); any other call has exactly one
    if (!call.tenants.includes(tenantId)) return 'gone' as const;
    const out = step(call, new Date().toISOString());
    tx.set(ref, callToDoc(out.call));
    return out;
  });
}

/** After the commit: the missed-call notice for everyone whose ring just timed out or was cancelled. */
async function notifyMissed(call: CallModel, missedKeys: string[]): Promise<void> {
  // a UHU call rings the other club (tenants[1]); everyone else's call rings its own
  await sendMissedPush(missedKeys, uhuRequestKeyOf(call) ? call.tenants[1] : call.tenants[0], call.callerName, call.okey);
}

// ---------------------------------------------------------------------------------------------

export const startVideoCall = onSecureCall('startVideoCall',
  { ...OPTIONS, secrets: [jitsiAppSecret, matrixAdminToken] },
  async (request): Promise<StartVideoCallResponse> => {
    const db = getFirestore();
    const input = (request.data ?? {}) as { inviteeKeys?: unknown; origin?: unknown; matrixRoomId?: unknown; uhuRequestKey?: unknown };
    const uhuRequestKey = input.uhuRequestKey;
    // The UHU key swaps the `video` gate for the party check, so it only ever goes with a person call.
    if (uhuRequestKey !== undefined && (!isDocId(uhuRequestKey) || input.origin !== 'person')) return refuse('invalid');
    const caller = await gate(request, db, uhuRequestKey === undefined ? undefined : { requestKey: uhuRequestKey });
    if (isRefused(caller)) return caller;
    if (!isCallableAccount(caller.account)) return refuse('no-account');
    checkRingRateLimit(caller.uid);

    const origin = input.origin;
    let callTenants: string[] | undefined;
    let ringTenantId = caller.tenantId;
    let invitees: CallPerson[] = [];
    let extraParticipantKeys: string[] = [];
    let matrixRoomId: string | undefined;

    if (origin === 'person' && uhuRequestKey !== undefined) {
      // UHU (1.188): the callee is the request's other party, named exactly — in THEIR club, which needs no `video` block.
      if (!isKeyList(input.inviteeKeys) || input.inviteeKeys.length === 0) return refuse('invalid');
      const party = await checkUhuParty(db, uhuRequestKey as string, caller.personKey);
      if (!party.ok) return refuse(party.reason);
      if (input.inviteeKeys.length !== 1 || input.inviteeKeys[0] !== party.otherPersonKey) return refuse('not-participant');
      const calleeTenant = await calleeTenantOf(party.request, caller.personKey);
      if (!calleeTenant) return refuse('no-account');
      invitees = await callablePersons(db, [party.otherPersonKey], calleeTenant, caller.personKey);
      callTenants = [caller.tenantId, calleeTenant];
      ringTenantId = calleeTenant;
    } else if (origin === 'person') {
      if (!isKeyList(input.inviteeKeys) || input.inviteeKeys.length === 0) return refuse('invalid');
      invitees = await callablePersons(db, input.inviteeKeys, caller.tenantId, caller.personKey);
    } else if (origin === 'chat') {
      if (typeof input.matrixRoomId !== 'string' || !/^![^\s/]{1,255}$/.test(input.matrixRoomId)) return refuse('invalid');
      matrixRoomId = input.matrixRoomId;
      // The invitees come from the server, never from the client's member list.
      // One users query maps the members' localparts back to real keys and says who is callable.
      const accounts = await tenantCallAccounts(db, caller.tenantId);
      const members = await roomMemberKeys(matrixRoomId, accounts);
      if (!members) return refuse('invalid');
      if (!members.includes(caller.personKey)) return refuse('not-participant');
      const others = callableKeysAmong(members, accounts, caller.personKey);
      // A room too big to ring needs no names: its members only become participants.
      if (others.length > VIDEO_CHAT_RING_LIMIT) extraParticipantKeys = others;
      else invitees = await withNames(db, others);
    } else {
      return refuse('invalid');
    }
    if (invitees.length === 0 && extraParticipantKeys.length === 0) return refuse('no-account');

    // R13: whoever is in a conversation in another call is not rung (and not interrupted); a big room's
    // members are rung by nobody, so only the invitees are checked.
    const busy = await busyKeysAmong(db, invitees.map((p) => p.key), ringTenantId, new Date().toISOString());
    invitees = invitees.filter((p) => !busy.has(p.key));
    if (invitees.length === 0 && extraParticipantKeys.length === 0) {
      logger.info('startVideoCall', { uid: caller.uid, origin, busy: busy.size });
      return refuse('busy');
    }
    const busyKeys = [...busy];

    const ref = db.collection(CallCollection).doc();
    const newCallDoc = newCall({
      callId: ref.id,
      tenantId: caller.tenantId,
      caller: { key: caller.personKey, name: caller.name },
      invitees,
      origin,
      matrixRoomId,
      extraParticipantKeys,
      nowIso: new Date().toISOString(),
    });
    const call: UhuCall = callTenants
      ? { ...newCallDoc, tenants: callTenants, uhuRequestKey: uhuRequestKey as string }
      : newCallDoc;
    await ref.create(callToDoc(call));

    const rungKeys = call.ringingKeys;
    await sendRingPush(rungKeys, ringTenantId, caller.name, call.okey);
    const ringLimitExceeded = extraParticipantKeys.length > 0;
    logger.info('startVideoCall', { uid: caller.uid, callId: call.okey, origin: call.origin, rung: rungKeys.length, busy: busyKeys.length, ringLimitExceeded });
    return { ok: true, callId: call.okey, ...passFor(call, caller), rungKeys, ringLimitExceeded, busyKeys };
  },
);

export const answerVideoCall = onSecureCall('answerVideoCall', OPTIONS, async (request): Promise<AnswerVideoCallResponse> => {
  const db = getFirestore();
  const { callId, accept } = (request.data ?? {}) as { callId?: unknown; accept?: unknown };
  const uhuKey = await uhuKeyOfCallId(db, callId);
  const caller = await gate(request, db, uhuKey === undefined ? undefined : { requestKey: uhuKey });
  if (isRefused(caller)) return caller;
  if (!isDocId(callId) || typeof accept !== 'boolean') return refuse('invalid');

  const out = await updateCall(db, callId, caller.tenantId, (call, now) => answer(call, caller.personKey, accept, now));
  if (out === 'gone') return refuse('ended');
  await notifyMissed(out.call, out.missedKeys);
  logger.info('answerVideoCall', { uid: caller.uid, callId, result: out.result });
  switch (out.result) {
    case 'accepted': return { ok: true, ...passFor(out.call, caller) };
    case 'declined': return { ok: true, declined: true };
    // A lone late answer: the doc may still say 'ringing', but there is nothing to join.
    case 'ended': return refuse('ended');
    default: return refuse('not-participant');
  }
});

export const inviteToVideoCall = onSecureCall('inviteToVideoCall', OPTIONS, async (request): Promise<InviteToVideoCallResponse> => {
  const db = getFirestore();
  const { callId, inviteeKeys } = (request.data ?? {}) as { callId?: unknown; inviteeKeys?: unknown };
  // A UHU call is between the two parties of the request; nobody is added to it.
  if (await uhuKeyOfCallId(db, callId)) return refuse('not-participant');
  const caller = await gate(request, db);
  if (isRefused(caller)) return caller;
  if (!isCallableAccount(caller.account)) return refuse('no-account');
  checkRingRateLimit(caller.uid);
  if (!isDocId(callId) || !isKeyList(inviteeKeys) || inviteeKeys.length === 0) return refuse('invalid');

  // Only an accepted participant of a running call of this tenant may add someone — checked BEFORE anybody's busy
  // state is looked up, so «Besetzt» is never an answer to someone outside the call. The transaction checks again.
  const current = await db.collection(CallCollection).doc(callId).get();
  if (!current.exists) return refuse('ended');
  const before = callFromDoc(current.id, current.data() ?? {});
  if (!before.tenants.includes(caller.tenantId)) return refuse('ended');
  const allowed = invite(before, caller.personKey, [], new Date().toISOString()).result;
  if (allowed !== 'ok') return refuse(allowed);

  const callable = await callablePersons(db, inviteeKeys, caller.tenantId, caller.personKey);
  if (callable.length === 0) return refuse('no-account');
  // R13: whoever is in a conversation in another call is not rung; someone already in this call is skipped by `invite`
  const busy = await busyKeysAmong(db, callable.map((p) => p.key), caller.tenantId, new Date().toISOString(), callId);
  const persons = callable.filter((p) => !busy.has(p.key));
  if (persons.length === 0) {
    logger.info('inviteToVideoCall', { uid: caller.uid, callId, busy: busy.size });
    return refuse('busy');
  }
  const out = await updateCall(db, callId, caller.tenantId, (call, now) => {
    const r = invite(call, caller.personKey, persons, now);
    return { call: r.call, missedKeys: r.missedKeys, result: r };
  });
  if (out === 'gone') return refuse('ended');
  await notifyMissed(out.call, out.missedKeys);
  logger.info('inviteToVideoCall', { uid: caller.uid, callId, result: out.result.result, rung: out.result.rungKeys.length, busy: busy.size });
  if (out.result.result !== 'ok') return refuse(out.result.result);
  await sendRingPush(out.result.rungKeys, caller.tenantId, caller.name, callId);
  return { ok: true, rungKeys: out.result.rungKeys, busyKeys: [...busy] };
});

export const rejoinVideoCall = onSecureCall('rejoinVideoCall', OPTIONS, async (request): Promise<RejoinVideoCallResponse> => {
  const db = getFirestore();
  const { callId } = (request.data ?? {}) as { callId?: unknown };
  const uhuKey = await uhuKeyOfCallId(db, callId);
  const caller = await gate(request, db, uhuKey === undefined ? undefined : { requestKey: uhuKey });
  if (isRefused(caller)) return caller;
  if (!isDocId(callId)) return refuse('invalid');

  const out = await updateCall(db, callId, caller.tenantId, (call, now) => rejoin(call, caller.personKey, now, caller.name));
  if (out === 'gone') return refuse('ended');
  await notifyMissed(out.call, out.missedKeys);
  logger.info('rejoinVideoCall', { uid: caller.uid, callId, result: out.result });
  return out.result === 'ok' ? { ok: true, ...passFor(out.call, caller) } : refuse(out.result);
});

/**
 * Hang up. Answers `{ ok: true }` whatever the state — leaving a call that is gone, ended or that
 * one was never part of changes nothing. The `video` gate is not applied: a call must always be
 * closable, even when the add-on was switched off meanwhile.
 */
export const leaveVideoCall = onSecureCall('leaveVideoCall', OPTIONS, async (request): Promise<LeaveVideoCallResponse> => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Must be authenticated');
  const db = getFirestore();
  const caller = await readCaller(db, uid);
  const { callId } = (request.data ?? {}) as { callId?: unknown };
  if (!caller || !isDocId(callId)) return { ok: true };

  const out = await updateCall(db, callId, caller.tenantId, (call, now) =>
    call.participantKeys.includes(caller.personKey)
      ? { ...leave(call, caller.personKey, now), result: true }
      : { call, missedKeys: [], result: false });
  if (out === 'gone') return { ok: true };
  await notifyMissed(out.call, out.missedKeys);
  logger.info('leaveVideoCall', { uid, callId, participant: out.result, state: out.call.state });
  return { ok: true };
});
