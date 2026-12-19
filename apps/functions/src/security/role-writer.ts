// Who really changed the roles (spec 1.228, Plan F). setUserRoles writes users/{uid} with the Admin SDK, so the trigger
// securityUserWritten would see only the service account. In the same transaction the op leaves the note
// `security-counters/roleWriter_<hash>` { by, rolesHash, expireAt }; the trigger takes `by` as the writer and deletes it.
//
// The id is a hash of the user, the roles before and the roles after: each of two quick changes of one user finds its own
// note, in whatever order the events arrive. Clients cannot write the collection, so a note is proof of our own write.
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import type { DocumentReference, Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { SecurityCountersCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { hash16 } from './counters';

type RoleMap = Record<string, unknown> | undefined;

/** A trigger that has not run by then judges the change with the service account. */
export const ROLE_WRITER_MS = 10 * 60_000;

/** The true role names of a `roles` map, sorted. */
export const trueRoles = (roles: RoleMap): string[] => Object.keys(roles ?? {}).filter((k) => !!roles?.[k]).sort();

const rolesHash = (roles: RoleMap): string => hash16(trueRoles(roles).join(','));

const noteRef = (uid: string, before: RoleMap, after: RoleMap): DocumentReference =>
  getFirestore().collection(SecurityCountersCollection).doc(`roleWriter_${hash16(`${uid}:${rolesHash(before)}:${rolesHash(after)}`)}`);

/** Notes `by` as the writer of this role change. Call it in the transaction that writes the roles. */
export function markRoleWriter(tx: Transaction, uid: string, before: RoleMap, after: RoleMap, by: string): void {
  tx.set(noteRef(uid, before, after), { by, rolesHash: rolesHash(after), expireAt: Timestamp.fromMillis(Date.now() + ROLE_WRITER_MS) });
}

export interface RoleWriterNote {
  by: string;
  /** deletes the note; call it once the change is recorded. Never throws. */
  done: () => Promise<void>;
}

/** The note of this role change, or undefined (none, expired, or the read failed). Never throws. */
export async function roleWriterNote(uid: string, before: RoleMap, after: RoleMap): Promise<RoleWriterNote | undefined> {
  try {
    const ref = noteRef(uid, before, after);
    const note = (await ref.get()).data() as { by?: unknown; rolesHash?: unknown; expireAt?: Timestamp } | undefined;
    if (typeof note?.by !== 'string' || !note.by || note.rolesHash !== rolesHash(after)) return undefined;
    if ((note.expireAt?.toMillis() ?? 0) <= Date.now()) return undefined;
    const done = async (): Promise<void> => {
      try {
        await ref.delete();
      } catch (error) {
        logger.warn(`roleWriterNote: not deleted (${safeErrorCode(error)})`); // it expires
      }
    };
    return { by: note.by, done };
  } catch (error) {
    logger.warn(`roleWriterNote: not read (${safeErrorCode(error)})`);
    return undefined;
  }
}
