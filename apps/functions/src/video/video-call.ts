/**
 * The five ad-hoc video-call callables (spec 1.187 §5–§6, §8). Each one: auth → `users/{uid}`
 * (person, tenant) → the tenant's fail-closed `video` gate → (start, invite) rate limit →
 * a transaction that reads the call, runs `expireRinging` through the pure logic and writes the
 * result → after the commit the pushes, which never fail the call. Refusals are a normal result.
 */
import { onCall, HttpsError, type CallableOptions, type CallableRequest } from 'firebase-functions/v2/https';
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
  callableKeysAmong, callablePersons, callFromDoc, callToDoc, checkRingRateLimit, isCallableAccount, isVideoOnFor, readCaller, roomMemberKeys,
  tenantCallAccounts, withNames, type VideoCaller,
} from './video-call.facts';
import { sendMissedPush, sendRingPush } from './video-call.push';

const OPTIONS: CallableOptions = { cors: true, region: 'europe-west6', enforceAppCheck: true, secrets: [jitsiAppSecret] };

/** Upper bound of keys one request may name — the picker never sends more; a guard against fan-out. */
const MAX_INVITEE_KEYS = 50;

const refuse = (reason: VideoCallRefusal): VideoCallRefused => ({ ok: false, reason });

/** A personKey or callId: one Firestore document id. */
const isDocId = (v: unknown): v is string => isValidCalEventKey(v);

function isKeyList(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= MAX_INVITEE_KEYS && v.every(isDocId);
}

/** auth → users/{uid} → video gate. Returns the caller, or a refusal. */
async function gate(request: CallableRequest<unknown>, db: Firestore): Promise<VideoCaller | VideoCallRefused> {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Must be authenticated');
  const caller = await readCaller(db, uid);
  if (!caller) return refuse('no-account');
  if (!(await isVideoOnFor(db, caller.tenantId))) return refuse('not-enabled');
  return caller;
}

const isRefused = (v: VideoCaller | VideoCallRefused): v is VideoCallRefused => 'ok' in v;

/** A Jitsi pass for this call: moderator, `exp` = min(now + 6 h, created + 6 h). */
function passFor(call: CallModel, caller: VideoCaller): VideoCallPass {
  const secret = jitsiAppSecret.value();
  const maxSeconds = VIDEO_CALL_MAX_MS / 1000;
  const now = Math.floor(Date.now() / 1000);
  const exp = Math.min(now + maxSeconds, Math.floor(Date.parse(call.createdAt) / 1000) + maxSeconds);
  const roomName = videoCallRoomName(call.tenants[0], call.okey, secret);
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
    if (call.tenants[0] !== tenantId) return 'gone' as const;
    const out = step(call, new Date().toISOString());
    tx.set(ref, callToDoc(out.call));
    return out;
  });
}

/** After the commit: the missed-call notice for everyone whose ring just timed out or was cancelled. */
async function notifyMissed(call: CallModel, missedKeys: string[]): Promise<void> {
  await sendMissedPush(missedKeys, call.tenants[0], call.callerName, call.okey);
}

// ---------------------------------------------------------------------------------------------

export const startVideoCall = onCall(
  { ...OPTIONS, secrets: [jitsiAppSecret, matrixAdminToken] },
  async (request): Promise<StartVideoCallResponse> => {
    const db = getFirestore();
    const caller = await gate(request, db);
    if (isRefused(caller)) return caller;
    if (!isCallableAccount(caller.account)) return refuse('no-account');
    checkRingRateLimit(caller.uid);

    const input = (request.data ?? {}) as { inviteeKeys?: unknown; origin?: unknown; matrixRoomId?: unknown };
    const origin = input.origin;
    let invitees: CallPerson[] = [];
    let extraParticipantKeys: string[] = [];
    let matrixRoomId: string | undefined;

    if (origin === 'person') {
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

    const ref = db.collection(CallCollection).doc();
    const call = newCall({
      callId: ref.id,
      tenantId: caller.tenantId,
      caller: { key: caller.personKey, name: caller.name },
      invitees,
      origin,
      matrixRoomId,
      extraParticipantKeys,
      nowIso: new Date().toISOString(),
    });
    await ref.create(callToDoc(call));

    const rungKeys = call.ringingKeys;
    await sendRingPush(rungKeys, caller.tenantId, caller.name, call.okey);
    const ringLimitExceeded = extraParticipantKeys.length > 0;
    logger.info('startVideoCall', { uid: caller.uid, callId: call.okey, origin: call.origin, rung: rungKeys.length, ringLimitExceeded });
    return { ok: true, callId: call.okey, ...passFor(call, caller), rungKeys, ringLimitExceeded };
  },
);

export const answerVideoCall = onCall(OPTIONS, async (request): Promise<AnswerVideoCallResponse> => {
  const db = getFirestore();
  const caller = await gate(request, db);
  if (isRefused(caller)) return caller;
  const { callId, accept } = (request.data ?? {}) as { callId?: unknown; accept?: unknown };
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

export const inviteToVideoCall = onCall(OPTIONS, async (request): Promise<InviteToVideoCallResponse> => {
  const db = getFirestore();
  const caller = await gate(request, db);
  if (isRefused(caller)) return caller;
  if (!isCallableAccount(caller.account)) return refuse('no-account');
  checkRingRateLimit(caller.uid);
  const { callId, inviteeKeys } = (request.data ?? {}) as { callId?: unknown; inviteeKeys?: unknown };
  if (!isDocId(callId) || !isKeyList(inviteeKeys) || inviteeKeys.length === 0) return refuse('invalid');

  const persons = await callablePersons(db, inviteeKeys, caller.tenantId, caller.personKey);
  if (persons.length === 0) return refuse('no-account');
  const out = await updateCall(db, callId, caller.tenantId, (call, now) => {
    const r = invite(call, caller.personKey, persons, now);
    return { call: r.call, missedKeys: r.missedKeys, result: r };
  });
  if (out === 'gone') return refuse('ended');
  await notifyMissed(out.call, out.missedKeys);
  logger.info('inviteToVideoCall', { uid: caller.uid, callId, result: out.result.result, rung: out.result.rungKeys.length });
  if (out.result.result !== 'ok') return refuse(out.result.result);
  await sendRingPush(out.result.rungKeys, caller.tenantId, caller.name, callId);
  return { ok: true, rungKeys: out.result.rungKeys };
});

export const rejoinVideoCall = onCall(OPTIONS, async (request): Promise<RejoinVideoCallResponse> => {
  const db = getFirestore();
  const caller = await gate(request, db);
  if (isRefused(caller)) return caller;
  const { callId } = (request.data ?? {}) as { callId?: unknown };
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
export const leaveVideoCall = onCall(OPTIONS, async (request): Promise<LeaveVideoCallResponse> => {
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
