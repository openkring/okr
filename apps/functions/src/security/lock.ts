// The project write lock (spec 1.228 §4.9, Plan E): the single doc `security/lock`. While it exists, whatever it holds,
// the Firestore and Storage rules refuse every client write except the operator's. Unlocking deletes it: the rules only
// ask whether it exists, because every further read would count against the limits of each client write.
//
// - The rules bind clients only. Our functions write with the Admin SDK, which bypasses the rules: they keep writing
//   while the project is locked (events, sessions, scheduled jobs), and so does setSecurityLock itself.
// - Every change writes one entry of the lock's own hash chain `security/lock/history/{nnnnnn}` in the same transaction.
//   Unlike on a security event, the head of the chain is not on the doc, which is gone while writes are open: it is
//   always the last entry. The history stays when the doc is deleted. Two concurrent changes conflict on the lock doc,
//   which both read, and an entry is only ever created, never overwritten.
// - Setting a state that already holds changes nothing: the first lock keeps `since`, `by` and `reason`.
// - Only the operator unlocks (setSecurityLock). lockForEvent, the automatic lock, only ever locks.
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentReference, Transaction } from 'firebase-admin/firestore';
import { SecurityEventCollection, SecurityEventHistoryCollection, SecurityLockCollection, SecurityLockDocId } from '@okr/shared-models';
import type { SecurityLockModel } from '@okr/shared-models';
import { claimOf, claimRef } from './counters';
import { appendHistoryAt, chainHeadOf } from './history';
import type { ChainHead } from './history';

export interface LockInput {
  readOnly: boolean;
  /** uid of the operator, or `auto:<rule>` */
  by: string;
  reason: string;
  /** the security event that led to it, '' = none */
  eventKey: string;
}

interface LockState {
  ref: DocumentReference;
  isLocked: boolean;
  head: ChainHead;
}

async function readLock(tx: Transaction): Promise<LockState> {
  const ref = getFirestore().collection(SecurityLockCollection).doc(SecurityLockDocId);
  const isLocked = (await tx.get(ref)).exists;
  // all entries in id order, two per lock ever set: `orderBy(documentId(), 'desc').limit(1)` would need an index in production
  const last = (await tx.get(ref.collection(SecurityEventHistoryCollection))).docs.slice(-1)[0];
  return { ref, isLocked, head: last ? { count: Number(last.id), hash: String(last.get('hash') ?? '') } : { count: 0, hash: '' } };
}

function writeLock(tx: Transaction, lock: LockState, { readOnly, by, reason, eventKey }: LockInput): void {
  appendHistoryAt(tx, lock.ref, lock.head, {
    by, kind: 'action', text: `${readOnly ? 'Schreiben gesperrt' : 'Schreiben freigegeben'}: ${reason}`,
    details: { action: readOnly ? 'lock' : 'unlock', ...(eventKey ? { eventKey } : {}) },
  });
  if (!readOnly) {
    tx.delete(lock.ref);
    return;
  }
  const doc: SecurityLockModel = { readOnly: true, since: new Date().toISOString(), by, reason, eventKey };
  tx.create(lock.ref, { ...doc });
}

/** Locks or unlocks. False when that state held already: then nothing was written. */
export async function setLock(input: LockInput): Promise<boolean> {
  return getFirestore().runTransaction(async (tx) => {
    const lock = await readLock(tx);
    if (lock.isLocked === input.readOnly) return false;
    writeLock(tx, lock, input);
    return true;
  });
}

/**
 * The automatic lock of a finding: locks once per event, also after the operator lifted the lock. True when it locked.
 *
 * Whether it may lock is decided by a claim on the event and one on the activity, written in the transaction of the lock:
 * a failed attempt leaves no claim, so its retry locks. The claim on the activity covers a redelivery after the event was
 * handled, which lands in a follow-up event with another key. Claims last 7 days (TTL on `expireAt`), longer than any
 * redelivery or the sweep's pickup of failed raises (24 h). A lock that is already set stays as it is, and the claims
 * are taken: the event does not lock later, when that lock is lifted.
 */
export async function lockForEvent({ eventKey, activityKey, rule }: { eventKey: string; activityKey: string; rule: string }): Promise<boolean> {
  const db = getFirestore();
  const eventClaimRef = claimRef(`lock:event:${eventKey}`);
  const activityClaimRef = claimRef(`lock:activity:${activityKey}`);
  const eventRef = db.collection(SecurityEventCollection).doc(eventKey);
  return db.runTransaction(async (tx) => {
    const [eventClaim, activityClaim, event] = [await tx.get(eventClaimRef), await tx.get(activityClaimRef), await tx.get(eventRef)];
    const lock = await readLock(tx);
    if (activityClaim.exists) return false;
    tx.set(activityClaimRef, claimOf(1));
    if (eventClaim.exists) return false;
    tx.set(eventClaimRef, claimOf(1));
    if (lock.isLocked) return false;
    const by = `auto:${rule}`;
    writeLock(tx, lock, { readOnly: true, by, reason: `Automatische Sperre durch die Regel ${rule}`, eventKey });
    if (event.exists) {
      tx.update(eventRef, { ...appendHistoryAt(tx, eventRef, chainHeadOf(event), {
        by, kind: 'action', text: 'Schreiben automatisch gesperrt', details: { action: 'lock', rule },
      }) });
    }
    return true;
  });
}
