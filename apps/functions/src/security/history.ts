// Case history of a security event (spec 1.228 §3.1): `security-events/{id}/history/{nnnnnn}`,
// an append-only sha256 hash chain that makes an edited or deleted entry evident.
//
// The chain head (`historyCount`, `historyHash`) lives on the event doc. appendHistory reads AND
// writes that doc inside its transaction, so two concurrent appends conflict on it and one retries —
// a transaction that only queried the newest entry would not conflict with a concurrent insert.
// (The project lock keeps no head: it takes the last entry and conflicts on the lock doc, see lock.ts.)
// Entry ids are the zero-padded sequence number, so ordering by document id is the chain order.
import { createHash } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import { canonicalHistoryEntry } from '@okr/security-event-util';
import { SecurityEventCollection, SecurityEventHistoryCollection } from '@okr/shared-models';
import type { SecurityEventHistoryEntry } from '@okr/shared-models';

export type HistoryInput = Omit<SecurityEventHistoryEntry, 'at' | 'prevHash' | 'hash'>;

/** Document id of the n-th (1-based) history entry. */
export const historyId = (n: number): string => String(n).padStart(6, '0');

function hashOf(entry: Omit<SecurityEventHistoryEntry, 'hash'>): string {
  return createHash('sha256').update(canonicalHistoryEntry(entry)).digest('hex');
}

/** The complete entry that follows `prevHash`, stamped now. */
export function chainedEntry(entry: HistoryInput, prevHash: string): SecurityEventHistoryEntry {
  const unhashed = { ...entry, at: new Date().toISOString(), prevHash };
  return { ...unhashed, hash: hashOf(unhashed) };
}

/** The end of a chain: how many entries it has, and the hash of the last one ('' before the first). */
export interface ChainHead { count: number; hash: string }

/** The head as stored on the doc that owns the history. */
export const chainHeadOf = (snap: DocumentSnapshot): ChainHead =>
  ({ count: Number(snap.get('historyCount')) || 0, hash: String(snap.get('historyHash') ?? '') });

/**
 * Creates the entry that follows `head` in `<owner>/history` (an existing one is never overwritten: the commit fails) and
 * returns the new head fields, which the caller writes to an owner doc that stores them, in the same transaction. `head`
 * must have been read in that transaction too (see the top of this file).
 */
export function appendHistoryAt(tx: Transaction, owner: DocumentReference, head: ChainHead, entry: HistoryInput): { historyCount: number; historyHash: string } {
  const n = head.count + 1;
  const full = chainedEntry(entry, head.hash);
  tx.create(owner.collection(SecurityEventHistoryCollection).doc(historyId(n)), { ...full });
  return { historyCount: n, historyHash: full.hash };
}

/**
 * Changes to the event doc that must land together with the history entry. A function sees the
 * event as read inside the transaction (e.g. the status before a change) and may add to the entry.
 */
export type EventPatch =
  | Record<string, unknown>
  | ((event: Record<string, unknown>) => { patch: Record<string, unknown>; entry?: Partial<HistoryInput> });

/**
 * Appends one entry to the chain. With `eventPatch` the patch is written to the event doc in the
 * same transaction, so an action's effect on the event and its history entry are atomic.
 */
export async function appendHistory(eventKey: string, entry: HistoryInput, eventPatch?: EventPatch): Promise<void> {
  const db = getFirestore();
  const eventRef = db.collection(SecurityEventCollection).doc(eventKey);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(eventRef);
    if (!snap.exists) throw new Error(`appendHistory: security event ${eventKey} not found`);
    const resolved = typeof eventPatch === 'function' ? eventPatch(snap.data() ?? {}) : { patch: eventPatch ?? {} };
    const extra = resolved.entry ?? {};
    const input: HistoryInput = { ...entry, ...extra, details: { ...entry.details, ...(extra.details ?? {}) } };
    tx.update(eventRef, { ...resolved.patch, ...appendHistoryAt(tx, eventRef, chainHeadOf(snap), input) });
  });
}

/** The result of recomputing a chain; `brokenAt` is the 1-based number of the first bad entry. */
export interface HistoryCheck { ok: boolean; brokenAt?: number }

export interface HistoryRead {
  /** in chain order; `entry` is the stored entry as it is, so its hash can be recomputed */
  entries: { id: string; entry: SecurityEventHistoryEntry }[];
  /** the head stored on the owner (0 and '' when it keeps none) */
  head: ChainHead;
  check: HistoryCheck;
}

/**
 * Reads `<owner>/history` and recomputes its chain. `brokenAt` is the 1-based number of the first entry (as the
 * page shows it, and as in its id 000001…) whose hash does not match its content or whose prevHash does not link to
 * its predecessor; a missing tail (the head on the owner differs from the last entry) reports the number after the
 * last entry. With `headOnOwner: false` (the project lock keeps no head) a missing tail cannot be noticed.
 */
export async function readHistory(owner: DocumentReference, { headOnOwner = true } = {}): Promise<HistoryRead> {
  // head and entries from one consistent snapshot: two separate reads could straddle a concurrent
  // append and report a chain as broken that is not
  const { snap, docs } = await getFirestore().runTransaction(async (tx) => {
    const ownerSnap = await tx.get(owner);
    return { snap: ownerSnap, docs: (await tx.get(owner.collection(SecurityEventHistoryCollection))).docs };
  }, { readOnly: true });
  const entries = docs.map((doc) => ({ id: doc.id, entry: doc.data() as SecurityEventHistoryEntry }));
  const head: ChainHead = headOnOwner ? chainHeadOf(snap) : { count: 0, hash: '' };
  return { entries, head, check: checkChain(entries, headOnOwner ? head : undefined) };
}

function checkChain(entries: HistoryRead['entries'], head: ChainHead | undefined): HistoryCheck {
  let prev = '';
  for (const [i, { id, entry }] of entries.entries()) {
    if (id !== historyId(i + 1) || entry.prevHash !== prev || entry.hash !== hashOf(entry)) return { ok: false, brokenAt: i + 1 };
    prev = entry.hash;
  }
  return head && (prev !== head.hash || head.count !== entries.length) ? { ok: false, brokenAt: entries.length + 1 } : { ok: true };
}

/** Recomputes the chain of a security event (see readHistory). */
export async function verifyHistory(eventKey: string): Promise<HistoryCheck> {
  return (await readHistory(getFirestore().collection(SecurityEventCollection).doc(eventKey))).check;
}
