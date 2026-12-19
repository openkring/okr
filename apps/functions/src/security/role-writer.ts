// Who really changed the roles (spec 1.228, Plan F). setUserRoles writes users/{uid} with the Admin SDK, so the trigger
// securityUserWritten would see only the service account. In the same transaction the op leaves the note
// `security-counters/roleWriter_<random>` { target: hash16(uid), by, rolesHash, expireAt }; the trigger takes `by` as the writer.
//
// One note is good for one write: all documents of a commit carry the same update time, so the trigger takes only the note
// whose update time is exactly that of the users document in the event. A later write with the same roles (console,
// script, another admin) has another update time and never finds it, and the order of the events does not matter.
// Clients cannot write the collection, so a note is proof of our own write. Notes are not deleted after use (a trigger
// can run twice) but end with `expireAt`.
import { randomUUID } from 'node:crypto';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import type { Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityCountersCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { hash16 } from './counters';

type RoleMap = Record<string, unknown> | undefined;

/** Long enough for a trigger that is delayed or retried; after that the change is judged with the service account. */
export const ROLE_WRITER_MS = 24 * 3_600_000;

/** The true role names of a `roles` map, sorted. */
export const trueRoles = (roles: RoleMap): string[] => Object.keys(roles ?? {}).filter((k) => !!roles?.[k]).sort();

const rolesHash = (roles: RoleMap): string => hash16(trueRoles(roles).join(','));

/** Notes `by` as the writer of the roles `after`. Call it in the transaction that writes them to users/{uid}. */
export function markRoleWriter(tx: Transaction, uid: string, after: RoleMap, by: string): void {
  tx.set(getFirestore().collection(SecurityCountersCollection).doc(`roleWriter_${randomUUID()}`), {
    target: hash16(uid), by, rolesHash: rolesHash(after), expireAt: Timestamp.fromMillis(Date.now() + ROLE_WRITER_MS),
  });
}

/**
 * The uid noted in the commit that wrote users/{uid} at `updateTime` with the roles `after`, or undefined (none, expired,
 * a deleted document, or the read failed). Never throws.
 */
export async function roleWriterOf(uid: string, after: RoleMap, updateTime: Timestamp | undefined): Promise<string | undefined> {
  if (!updateTime) return undefined;
  try {
    const notes = await getFirestore().collection(SecurityCountersCollection).where('target', '==', hash16(uid)).get();
    const note = notes.docs.find((d) => d.updateTime.isEqual(updateTime))?.data() as { by?: unknown; rolesHash?: unknown; expireAt?: Timestamp } | undefined;
    if (typeof note?.by !== 'string' || !note.by || note.rolesHash !== rolesHash(after)) return undefined;
    if ((note.expireAt?.toMillis() ?? 0) <= Date.now()) return undefined; // the TTL policy deletes late
    return note.by;
  } catch (error) {
    logger.warn(`roleWriterOf: not read (${safeErrorCode(error)})`);
    return undefined;
  }
}
