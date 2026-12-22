/**
 * Pure state logic of an ad-hoc video call (spec 1.187 §4–§6). No Firestore and no
 * firebase-functions here: the callables (plan Task 4) read the call in a transaction, run
 * `expireRinging` and one of these functions, and write the result.
 *
 * Every function returns a new object and never mutates its input. Invariants kept by all of them:
 * `ringingKeys` = the invitee keys whose state is 'ringing'; `participantKeys` = every key ever
 * invited (caller included, never shrinks). Expiry is lazy (no scheduler): a ringing invitee older
 * than the ring timeout is 'missed', a call older than the pass lifetime counts as ended.
 */
import { createHmac } from 'node:crypto';
import { CALL_RETENTION_DAYS, CallModel, type CallInvitee } from '@okr/shared-models';
import { VIDEO_CALL_MAX_MS, VIDEO_RING_TIMEOUT_MS } from '@okr/video-util';

export type CallPerson = { key: string; name: string };

const DAY_MS = 24 * 3600_000;

/** Derived, never stored. The `call|` prefix and the `-c-` infix keep it apart from 1.184's event rooms. */
export function videoCallRoomName(tenantId: string, callId: string, secret: string): string {
  return `${tenantId}-c-${createHmac('sha256', secret).update(`call|${tenantId}|${callId}`).digest('hex').slice(0, 16)}`;
}

const ms = (iso: string): number => Date.parse(iso);

/** Shallow-copies the call and its invitee map; entries are replaced, never mutated. */
function copy(call: CallModel): CallModel {
  return { ...call, tenants: [...call.tenants], invitees: { ...call.invitees }, ringingKeys: [...call.ringingKeys], participantKeys: [...call.participantKeys] };
}

/** Recomputes ringingKeys from the invitees and appends new invitee keys to participantKeys. */
function withKeys(call: CallModel): CallModel {
  const keys = Object.keys(call.invitees);
  const participantKeys = [...call.participantKeys];
  for (const k of keys) if (!participantKeys.includes(k)) participantKeys.push(k);
  return { ...call, ringingKeys: keys.filter((k) => call.invitees[k].state === 'ringing'), participantKeys };
}

function setState(call: CallModel, key: string, state: CallInvitee['state'], extra: Partial<CallInvitee> = {}): void {
  call.invitees[key] = { ...call.invitees[key], state, ...extra };
}

function hasAccepted(call: CallModel): boolean {
  return Object.values(call.invitees).some((i) => i.state === 'accepted');
}

/** Distinct new people: not the excluded key, not already in `present`, not repeated in the input. */
function distinct(people: CallPerson[], exclude: string, present: (key: string) => boolean): CallPerson[] {
  const seen = new Set<string>();
  return people.filter((p) => {
    if (!p.key || p.key === exclude || present(p.key) || seen.has(p.key)) return false;
    seen.add(p.key);
    return true;
  });
}

export function newCall(input: {
  callId: string;
  tenantId: string;
  caller: CallPerson;
  invitees: CallPerson[];
  origin: 'person' | 'chat';
  matrixRoomId?: string;
  /**
   * Big chat room (more than VIDEO_CHAT_RING_LIMIT other members): the members are nobody's
   * invitee and nobody rings — they only go into participantKeys, so `rejoin` admits them later.
   */
  extraParticipantKeys?: string[];
  nowIso: string;
}): CallModel {
  const { caller, nowIso } = input;
  const invitees: Record<string, CallInvitee> = {
    [caller.key]: { state: 'accepted', name: caller.name, invitedBy: caller.key, invitedAt: nowIso, answeredAt: nowIso },
  };
  for (const p of distinct(input.invitees, caller.key, () => false)) {
    invitees[p.key] = { state: 'ringing', name: p.name, invitedBy: caller.key, invitedAt: nowIso };
  }
  const call: CallModel = {
    ...new CallModel(),
    okey: input.callId,
    tenants: [input.tenantId],
    callerKey: caller.key,
    callerName: caller.name,
    origin: input.origin,
    matrixRoomId: input.matrixRoomId ?? '',
    state: 'ringing',
    invitees,
    participantKeys: [],
    createdAt: nowIso,
    endedAt: '',
    expireAt: new Date(ms(nowIso) + CALL_RETENTION_DAYS * DAY_MS),
  };
  const withInvitees = withKeys(call);
  for (const k of input.extraParticipantKeys ?? []) {
    if (k && !withInvitees.participantKeys.includes(k)) withInvitees.participantKeys.push(k);
  }
  return withInvitees;
}

/**
 * Matrix room members → personKeys. Matrix localparts are lowercased, Firestore person keys are
 * not, so a localpart is looked up in `byLocalpart` (lowercased key → real key). Unknown
 * localparts (no person in the tenant) drop out; the order of the room state is kept, no repeats.
 */
export function personKeysOfRoomMembers(localparts: string[], byLocalpart: Map<string, string>): string[] {
  const keys: string[] = [];
  for (const lp of localparts) {
    const key = byLocalpart.get(lp.toLowerCase());
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** Ended explicitly, or older than the pass lifetime (6 h) — whoever never closed it. */
export function isCallEnded(call: CallModel, nowIso: string): boolean {
  return call.state === 'ended' || ms(nowIso) - ms(call.createdAt) >= VIDEO_CALL_MAX_MS;
}

/**
 * «Besetzt» (spec 1.187 §12 R13): `key` is in a conversation in this call right now, so a new call
 * must not ring them. True when the call has not ended, they are 'accepted' in it and someone else
 * is with them — another accepted participant, or, while they are calling, an invitee whose ring has
 * not timed out. Someone left alone in a call (the others hung up, or a crashed app never left) is
 * not busy: nobody would be interrupted.
 */
export function isBusyIn(call: CallModel, key: string, nowIso: string): boolean {
  const { call: next } = expireRinging(call, nowIso);
  if (next.state === 'ended' || next.invitees[key]?.state !== 'accepted') return false;
  return Object.entries(next.invitees).some(([k, inv]) => k !== key && (inv.state === 'accepted' || inv.state === 'ringing'));
}

/**
 * Lazy expiry: ringing invitees whose ring timeout (45 s) has passed become 'missed' and are listed
 * in `missedKeys` (for the missed-call push); a call past the 6 h hard end gets state 'ended' with
 * `endedAt` = createdAt + 6 h.
 */
export function expireRinging(call: CallModel, nowIso: string): { call: CallModel; missedKeys: string[] } {
  if (call.state === 'ended') return { call: copy(call), missedKeys: [] };
  const next = copy(call);
  const now = ms(nowIso);
  const missedKeys: string[] = [];
  for (const [key, inv] of Object.entries(next.invitees)) {
    if (inv.state === 'ringing' && now - ms(inv.invitedAt) >= VIDEO_RING_TIMEOUT_MS) {
      setState(next, key, 'missed');
      missedKeys.push(key);
    }
  }
  if (isCallEnded(next, nowIso)) {
    next.state = 'ended';
    next.endedAt = next.endedAt || new Date(ms(next.createdAt) + VIDEO_CALL_MAX_MS).toISOString();
  }
  return { call: withKeys(next), missedKeys };
}

/**
 * An invitee answers. Only a 'ringing' invitee within the ring timeout may; accepting makes the
 * call 'active'. A late answer is refused and leaves the invitee 'missed': the result is 'ended'
 * when the call is over or no conversation is left to join (nobody but the caller ever accepted and
 * nobody else still rings), else 'not-ringing'. `missedKeys` lists the invitees whose ring timed
 * out just now (for the missed-call push), whatever the result.
 */
export function answer(
  call: CallModel,
  key: string,
  accept: boolean,
  nowIso: string,
): { call: CallModel; missedKeys: string[]; result: 'accepted' | 'declined' | 'ended' | 'not-ringing' } {
  const { call: next, missedKeys } = expireRinging(call, nowIso);
  if (isCallEnded(next, nowIso)) return { call: next, missedKeys, result: 'ended' };
  const inv = next.invitees[key];
  if (inv?.state !== 'ringing') {
    const late = inv?.state === 'missed';
    const nothingLeft = next.state === 'ringing' && next.ringingKeys.length === 0;
    return { call: next, missedKeys, result: late && nothingLeft ? 'ended' : 'not-ringing' };
  }
  if (accept) {
    setState(next, key, 'accepted', { answeredAt: nowIso });
    next.state = 'active';
    return { call: withKeys(next), missedKeys, result: 'accepted' };
  }
  setState(next, key, 'declined', { answeredAt: nowIso });
  return { call: withKeys(next), missedKeys, result: 'declined' };
}

/**
 * An 'accepted' participant rings more people. Keys already ringing or in the call, the inviter
 * and repeated keys are skipped (no second ring). Someone who declined, missed, left or was
 * cancelled may be rung again — that is a fresh, deliberate «Person hinzufügen» (ruling R7).
 * `missedKeys` lists the invitees whose ring timed out just now.
 */
export function invite(
  call: CallModel,
  inviterKey: string,
  invitees: CallPerson[],
  nowIso: string,
): { call: CallModel; missedKeys: string[]; rungKeys: string[]; result: 'ok' | 'not-participant' | 'ended' } {
  const { call: next, missedKeys } = expireRinging(call, nowIso);
  if (isCallEnded(next, nowIso)) return { call: next, missedKeys, rungKeys: [], result: 'ended' };
  if (next.invitees[inviterKey]?.state !== 'accepted') return { call: next, missedKeys, rungKeys: [], result: 'not-participant' };
  const present = (k: string) => next.invitees[k]?.state === 'ringing' || next.invitees[k]?.state === 'accepted';
  const fresh = distinct(invitees, inviterKey, present);
  for (const p of fresh) {
    next.invitees[p.key] = { state: 'ringing', name: p.name, invitedBy: inviterKey, invitedAt: nowIso };
  }
  return { call: withKeys(next), missedKeys, rungKeys: fresh.map((p) => p.key), result: 'ok' };
}

/**
 * Back into a call that has not ended — after a dropped connection or a killed app. Allowed for an
 * 'accepted' or 'left' participant, and for a member of a big chat room whose key is in
 * participantKeys without an invitee entry (nobody was rung there); `name` labels that new entry.
 * `missedKeys` lists the invitees whose ring timed out just now.
 */
export function rejoin(
  call: CallModel,
  key: string,
  nowIso: string,
  name = '',
): { call: CallModel; missedKeys: string[]; result: 'ok' | 'not-participant' | 'ended' } {
  const { call: next, missedKeys } = expireRinging(call, nowIso);
  if (isCallEnded(next, nowIso)) return { call: next, missedKeys, result: 'ended' };
  const inv = next.invitees[key];
  if (inv) {
    if (inv.state !== 'accepted' && inv.state !== 'left') return { call: next, missedKeys, result: 'not-participant' };
    setState(next, key, 'accepted');
  } else {
    if (!next.participantKeys.includes(key)) return { call: next, missedKeys, result: 'not-participant' };
    next.invitees[key] = { state: 'accepted', name, invitedBy: next.callerKey, invitedAt: nowIso, answeredAt: nowIso };
  }
  if (key !== next.callerKey) next.state = 'active';
  return { call: withKeys(next), missedKeys, result: 'ok' };
}

/**
 * A participant hangs up ('accepted' → 'left'). When no accepted participant is left, the call
 * ends: still-ringing invitees become 'cancelled'. `missedKeys` lists everyone who should get the
 * missed-call push — invitees that just timed out and the ones just cancelled.
 */
export function leave(call: CallModel, key: string, nowIso: string): { call: CallModel; missedKeys: string[] } {
  if (call.state === 'ended') return { call: copy(call), missedKeys: [] };
  const expired = expireRinging(call, nowIso);
  const next = expired.call;
  const missedKeys = [...expired.missedKeys];
  if (next.state === 'ended') return { call: next, missedKeys };
  if (next.invitees[key]?.state === 'accepted') setState(next, key, 'left');
  if (!hasAccepted(next)) {
    for (const [k, inv] of Object.entries(next.invitees)) {
      if (inv.state === 'ringing') {
        setState(next, k, 'cancelled');
        missedKeys.push(k);
      }
    }
    next.state = 'ended';
    next.endedAt = nowIso;
  }
  return { call: withKeys(next), missedKeys };
}

/**
 * Privacy erasure of one participant (spec 1.187 §12 R6), as the `calls` row of the subject-data map
 * runs it: the executor has already removed the subject's key from `participantKeys` and
 * `ringingKeys` (plain key arrays); this function, its `recomputeDerived`, gets that anonymized
 * document and removes everything else that names them. Invitees are always a subset of
 * `participantKeys` (`withKeys`), so an invitee entry, a `callerKey` or an `invitedBy` whose key
 * is no longer listed is the erased person: their entry leaves the map, `invitedBy` on the other
 * entries is cleared, and if they started the call `callerKey` and `callerName` are cleared. The
 * other participants' entries, names and times stay. Returns only the fields that change.
 */
export function callAfterErasure(doc: Record<string, unknown>): Record<string, unknown> {
  const listed = new Set(Array.isArray(doc['participantKeys']) ? (doc['participantKeys'] as unknown[]).filter((k): k is string => typeof k === 'string') : []);
  const patch: Record<string, unknown> = {};
  const raw = doc['invitees'];
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const invitees: Record<string, unknown> = {};
    let changed = false;
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!listed.has(key)) { changed = true; continue; }
      const entry = value as Record<string, unknown> | null;
      const by = entry?.['invitedBy'];
      if (entry && typeof by === 'string' && by !== '' && !listed.has(by)) {
        invitees[key] = { ...entry, invitedBy: '' };
        changed = true;
      } else {
        invitees[key] = value;
      }
    }
    if (changed) patch['invitees'] = invitees;
  }
  const callerKey = doc['callerKey'];
  if (typeof callerKey === 'string' && callerKey !== '' && !listed.has(callerKey)) {
    patch['callerKey'] = '';
    patch['callerName'] = '';
  }
  return patch;
}
