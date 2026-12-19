import { doc, getFirestore, setDoc } from 'firebase/firestore';

import { badgeCountsPath } from '@okr/shared-models';
import { BadgeParts, DateFormat, getTodayStr, ledgerPartsFromApp } from '@okr/shared-util-core';
import { activeFirebaseApp } from '@okr/shared-config';

/** The member whose last write the server refused, see writeServerBadgeLedger. */
let refusedUid: string | undefined;

/** The app came back to the front: the next write may try again. True when one had been refused. */
export function retryServerBadgeLedger(): boolean {
  const refused = refusedUid !== undefined;
  refusedUid = undefined;
  return refused;
}

/**
 * The app's half of the server badge ledger `users/{uid}/badge/counts` (spec 1.127 N1, §3.7 B):
 * merge the parts the open app has loaded, and `fromApp: true`. Only allowed keys are written
 * (firestore.rules): chat / tasks / invitations (clamped to 0..9999), fromApp, updatedAt.
 *
 * Pass only parts whose source has loaded (readyBadgeParts): a lower sum triggers a badge-only
 * push to the member's iOS devices. Best effort: a failed write is logged, never thrown.
 *
 * After a refused write (permission-denied: the rules, or the project is locked for writing) there
 * is no further try for this member until the app starts again or comes back to the front
 * (retryServerBadgeLedger): the caller compares with the server's value, finds the old one and
 * would otherwise write again and again.
 */
export async function writeServerBadgeLedger(uid: string, parts: Partial<BadgeParts>): Promise<void> {
  if (!uid || uid === refusedUid) return;
  try {
    const db = getFirestore(activeFirebaseApp());
    await setDoc(
      doc(db, badgeCountsPath(uid)),
      { ...ledgerPartsFromApp(parts), updatedAt: getTodayStr(DateFormat.StoreDateTime) },
      { merge: true },
    );
  } catch (error) {
    if ((error as { code?: string } | undefined)?.code === 'permission-denied') refusedUid = uid;
    console.warn('writeServerBadgeLedger: ledger not written:', error);
  }
}
