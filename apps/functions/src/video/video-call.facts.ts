/**
 * The facts the video-call callables (spec 1.187 §5) need from Firestore and Synapse: the caller,
 * the tenant's `video` gate, who can be rung, the members of a chat room, and the call document's
 * conversion to and from Firestore. No decisions here — those live in `video-call.logic.ts`.
 */
import { logger } from 'firebase-functions/v2';
import { Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { CallCollection, CallModel, type UserModel } from '@okr/shared-models';
import { isKioskOnly } from '@okr/shared-util-core';
import { isVideoEnabledIn } from '@okr/video-util';
import { selectUserDocs, type UserAccount } from '../srv/push';
import { checkRateLimit, matrixAdminToken } from '../matrix-simple/shared';
import { readRoomMemberState, SERVICE_ACCOUNT_LOCALPARTS } from '../matrix-simple/membership-sync';
import { isBusyIn, personKeysOfRoomMembers, type CallPerson } from './video-call.logic';

type Doc = Record<string, unknown>;

/** The caller as `users/{uid}` names them — role claims are never minted, so this is the source. */
export type VideoCaller = { uid: string; personKey: string; tenantId: string; name: string; account: UserAccount };

/** "<firstName> <lastName>", as `getOnlineMeetingToken` builds it; '' for an unknown person. */
export function personDisplayName(p: Doc | undefined): string {
  return `${p?.['firstName'] ?? ''} ${p?.['lastName'] ?? ''}`.trim();
}

/** Display names of the given persons, one batched read. A missing person keeps ''. */
export async function personNames(db: Firestore, personKeys: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(personKeys.filter((k) => k.length > 0))];
  const names = new Map<string, string>();
  if (unique.length === 0) return names;
  const snaps = await db.getAll(...unique.map((k) => db.collection('persons').doc(k)));
  for (const snap of snaps) names.set(snap.id, personDisplayName(snap.data()));
  return names;
}

/** The caller's person and tenant from `users/{uid}`; undefined without a usable account. */
export async function readCaller(db: Firestore, uid: string): Promise<VideoCaller | undefined> {
  const snap = await db.collection('users').doc(uid).get();
  if (!snap.exists) return undefined;
  const user = snap.data() as Doc;
  const personKey = typeof user['personKey'] === 'string' ? user['personKey'] : '';
  const tenants = Array.isArray(user['tenants']) ? (user['tenants'] as string[]) : [];
  const tenantId = tenants[0] ?? '';
  if (!personKey || !tenantId || user['isArchived'] === true) return undefined;
  const name = (await personNames(db, [personKey])).get(personKey) || 'Gast';
  const account: UserAccount = { uid, tenants, isArchived: false, roles: (user['roles'] ?? {}) as Record<string, boolean> };
  return { uid, personKey, tenantId, name, account };
}

/** The fail-closed `video` gate of the tenant (only an `enabledFeatures` array with 'video'). */
export async function isVideoOnFor(db: Firestore, tenantId: string): Promise<boolean> {
  const cfg = await db.collection('app-config').doc(tenantId).get();
  return isVideoEnabledIn(cfg.data()?.['enabledFeatures']);
}

/** Rings per uid and window, shared by startVideoCall and inviteToVideoCall (spec 1.187 §5: 30 / hour). */
export const VIDEO_RING_RATE_LIMIT = 30;
export const VIDEO_RING_RATE_WINDOW_MS = 3_600_000;

/** Burst brake against ringing spam; throws `resource-exhausted` past 30 rings per hour. */
export function checkRingRateLimit(uid: string): void {
  checkRateLimit(uid, 'startVideoCall', VIDEO_RING_RATE_LIMIT, VIDEO_RING_RATE_WINDOW_MS);
}

/** An account that may take part in a video call — caller or invitee: anything but a kiosk-only account. */
export function isCallableAccount(account: UserAccount): boolean {
  return !isKioskOnly({ roles: account.roles ?? {} } as unknown as UserModel);
}

/** The `users` fields `isCallableAccount` and the tenant rule (`selectUserDocs`) read — nothing else is loaded. */
const ACCOUNT_FIELDS = ['personKey', 'tenants', 'isArchived', 'roles'] as const;

/** Firestore `in` takes at most 30 values per query. */
const IN_LIMIT = 30;

/**
 * The accounts of a tenant as the calls need them: lowercased personKey → the real (case-sensitive)
 * personKey and whether that person can be rung here (at least one non-archived, non-kiosk-only
 * account in the tenant). Matrix lowercases localparts; this map is how they get their real key back.
 */
export type CallAccounts = Map<string, { key: string; callable: boolean }>;

function addAccounts(out: CallAccounts, docs: { id: string; data(): DocumentData }[], tenantId: string): CallAccounts {
  for (const doc of docs) {
    const data = doc.data();
    const key = typeof data['personKey'] === 'string' ? data['personKey'] : '';
    if (!key) continue;
    const account: UserAccount = {
      uid: doc.id,
      tenants: data['tenants'] as string[] | undefined,
      isArchived: data['isArchived'] as boolean | undefined,
      roles: data['roles'] as Record<string, boolean> | undefined,
    };
    const callable = selectUserDocs([account], tenantId).length > 0 && isCallableAccount(account);
    const lower = key.toLowerCase();
    out.set(lower, { key, callable: (out.get(lower)?.callable ?? false) || callable });
  }
  return out;
}

/** Every account of the tenant in ONE query (`users where tenants array-contains`), field-masked. */
export async function tenantCallAccounts(db: Firestore, tenantId: string): Promise<CallAccounts> {
  const snap = await db.collection('users').where('tenants', 'array-contains', tenantId).select(...ACCOUNT_FIELDS).get();
  return addAccounts(new Map(), snap.docs, tenantId);
}

/** The accounts of the given persons, one `personKey in […]` query per 30 keys — never one query per person. */
export async function callAccountsOf(db: Firestore, personKeys: string[], tenantId: string): Promise<CallAccounts> {
  const unique = [...new Set(personKeys.filter((k) => k.length > 0))];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += IN_LIMIT) chunks.push(unique.slice(i, i + IN_LIMIT));
  const snaps = await Promise.all(chunks.map((chunk) =>
    db.collection('users').where('personKey', 'in', chunk).select(...ACCOUNT_FIELDS).get()));
  const out: CallAccounts = new Map();
  for (const snap of snaps) addAccounts(out, snap.docs, tenantId);
  return out;
}

/** The callable persons among `personKeys` (real keys), not `excludeKey`. Order of the input, no repeats. */
export function callableKeysAmong(personKeys: string[], accounts: CallAccounts, excludeKey: string): string[] {
  const keys: string[] = [];
  for (const k of personKeys) {
    const account = accounts.get(k.toLowerCase());
    if (k === excludeKey || account?.key !== k || !account.callable || keys.includes(k)) continue;
    keys.push(k);
  }
  return keys;
}

/** The given persons with their display names (one batched read); a missing person is 'Gast'. */
export async function withNames(db: Firestore, keys: string[]): Promise<CallPerson[]> {
  const names = await personNames(db, keys);
  return keys.map((key) => ({ key, name: names.get(key) || 'Gast' }));
}

/**
 * The persons among `personKeys` that can be rung in this tenant: at least one non-archived,
 * non-kiosk-only account there, and not `excludeKey` (the caller). Order of the input, no repeats.
 */
export async function callablePersons(db: Firestore, personKeys: string[], tenantId: string, excludeKey: string): Promise<CallPerson[]> {
  const candidates = personKeys.filter((k) => k !== excludeKey);
  const accounts = await callAccountsOf(db, candidates, tenantId);
  return withNames(db, callableKeysAmong(candidates, accounts, excludeKey));
}

/**
 * The joined members of a Matrix room (`join` only — an outstanding invite neither makes the caller a
 * member nor gets rung, spec 1.187 §5) as real (case-sensitive) personKeys of the
 * tenant, service accounts excluded — the same exclusion the membership sync applies. Matrix
 * lowercases localparts, so each one is mapped back through the tenant's accounts (`accounts`,
 * from `tenantCallAccounts`). A member without an account in the tenant drops out. `undefined`
 * when Synapse cannot read the room (unknown or purged room id, homeserver failure).
 */
export async function roomMemberKeys(matrixRoomId: string, accounts: CallAccounts): Promise<string[] | undefined> {
  let localparts: string[];
  try {
    const members = await readRoomMemberState(matrixRoomId, matrixAdminToken.value(), ['join']);
    localparts = [...members.keys()].filter((lp) => !SERVICE_ACCOUNT_LOCALPARTS.has(lp));
  } catch (err) {
    logger.warn('videoCall: room state unreadable', { matrixRoomId, err: String(err) });
    return undefined;
  }
  return personKeysOfRoomMembers(localparts, new Map([...accounts].map(([lp, a]) => [lp, a.key] as [string, string])));
}

/** Firestore data → CallModel (okey re-attached, `expireAt` Timestamp → Date). */
export function callFromDoc(okey: string, data: DocumentData): CallModel {
  const expireAt = data['expireAt'];
  return {
    ...new CallModel(),
    ...(data as Partial<CallModel>),
    okey,
    expireAt: expireAt instanceof Timestamp ? expireAt.toDate() : expireAt instanceof Date ? expireAt : null,
  };
}

/** CallModel → Firestore data (okey stripped, `expireAt` written as a Timestamp for the TTL policy). */
export function callToDoc(call: CallModel): DocumentData {
  const rest: Partial<CallModel> = { ...call };
  delete rest.okey;
  return { ...rest, expireAt: call.expireAt ? Timestamp.fromDate(call.expireAt) : null };
}

/**
 * The given persons who are in a conversation in another call of `tenantId` right now (R13,
 * «Besetzt»; see `isBusyIn`). Only calls that list the tenant count: a call in another club's app
 * is that club's business and is never disclosed (tenant isolation) — such a person is rung as
 * usual. One query per person, on the ringing listener's index (`participantKeys` array-contains +
 * `state` in): the request names at most a handful. `exceptCallId` is the call someone is being
 * added to — being in it is not busy, `invite` skips them anyway.
 */
export async function busyKeysAmong(
  db: Firestore, personKeys: string[], tenantId: string, nowIso: string, exceptCallId = '',
): Promise<Set<string>> {
  const unique = [...new Set(personKeys.filter((k) => k.length > 0))];
  const busy = await Promise.all(unique.map(async (key) => {
    const snap = await db.collection(CallCollection)
      .where('participantKeys', 'array-contains', key)
      .where('state', 'in', ['ringing', 'active'])
      .get();
    return snap.docs.some((d) => {
      if (d.id === exceptCallId) return false;
      const call = callFromDoc(d.id, d.data());
      return call.tenants.includes(tenantId) && isBusyIn(call, key, nowIso);
    }) ? key : '';
  }));
  return new Set(busy.filter((k) => k !== ''));
}
