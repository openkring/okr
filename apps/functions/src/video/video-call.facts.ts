/**
 * The facts the video-call callables (spec 1.187 §5) need from Firestore and Synapse: the caller,
 * the tenant's `video` gate, who can be rung, the members of a chat room, and the call document's
 * conversion to and from Firestore. No decisions here — those live in `video-call.logic.ts`.
 */
import { logger } from 'firebase-functions/v2';
import { Timestamp, type DocumentData, type Firestore } from 'firebase-admin/firestore';
import { CallModel, type UserModel } from '@okr/shared-models';
import { isKioskOnly } from '@okr/shared-util-core';
import { isVideoEnabledIn } from '@okr/video-util';
import { accountsInTenant, type UserAccount } from '../srv/push';
import { checkRateLimit, matrixAdminToken, personKeysByLocalpart } from '../matrix-simple/shared';
import { readRoomMemberState, SERVICE_ACCOUNT_LOCALPARTS } from '../matrix-simple/membership-sync';
import { personKeysOfRoomMembers, type CallPerson } from './video-call.logic';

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

/**
 * The persons among `personKeys` that can be rung in this tenant: at least one non-archived,
 * non-kiosk-only account there, and not `excludeKey` (the caller). Order of the input, no repeats.
 */
export async function callablePersons(db: Firestore, personKeys: string[], tenantId: string, excludeKey: string): Promise<CallPerson[]> {
  const unique = [...new Set(personKeys.filter((k) => k.length > 0 && k !== excludeKey))];
  const keep = await Promise.all(
    unique.map(async (key) => (await accountsInTenant([key], tenantId)).some(isCallableAccount)),
  );
  const keys = unique.filter((_, i) => keep[i]);
  const names = await personNames(db, keys);
  return keys.map((key) => ({ key, name: names.get(key) || 'Gast' }));
}

/**
 * The joined or invited members of a Matrix room as real (case-sensitive) personKeys of the
 * tenant, service accounts excluded — the same exclusion the membership sync applies. Matrix
 * lowercases localparts, so each one is mapped back through the tenant's persons. `undefined`
 * when Synapse cannot read the room (unknown or purged room id, homeserver failure).
 */
export async function roomMemberKeys(db: Firestore, matrixRoomId: string, tenantId: string): Promise<string[] | undefined> {
  let localparts: string[];
  try {
    const members = await readRoomMemberState(matrixRoomId, matrixAdminToken.value());
    localparts = [...members.keys()].filter((lp) => !SERVICE_ACCOUNT_LOCALPARTS.has(lp));
  } catch (err) {
    logger.warn('videoCall: room state unreadable', { matrixRoomId, err: String(err) });
    return undefined;
  }
  return personKeysOfRoomMembers(localparts, await personKeysByLocalpart(db, [tenantId]));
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
