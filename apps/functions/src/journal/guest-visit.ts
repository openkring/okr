import { randomUUID } from 'node:crypto';
import { Firestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';

import {
  JournalCollection, JournalGuestLink, JournalGuestLinksDoc, JournalGuestStats, JournalGuestStatsCollection, JournalGuestVisit, JournalGuestVisitCollection, JournalPrivateCollection,
} from '@okr/shared-models';
import { findGuestLink, guestLinkState } from '@okr/travel-journal-util';

import { safeErrorCode } from '../_shared/error-code';
import { planVisit, RECENT_VISITS_MS, VISIT_RETENTION_DAYS, VisitInput } from './guest-visit.logic';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Under Firestore's limit of 500 writes per batch. */
const DELETE_BATCH = 400;

/**
 * Records one call of the guest page: the visit and the guest's totals, in one transaction so two tabs do not count twice.
 * Writes nothing when the link does not work any more: it may have been revoked since the caller checked it.
 */
export async function recordVisit(db: Firestore, journalKey: string, code: string, input: VisitInput): Promise<void> {
  const journalRef = `${JournalCollection}/${journalKey}`;
  const linksRef = db.doc(`${journalRef}/${JournalPrivateCollection}/${JournalGuestLinksDoc}`);
  const statsRef = db.doc(`${journalRef}/${JournalGuestStatsCollection}/${input.personKey}`);
  const visits = db.collection(`${journalRef}/${JournalGuestVisitCollection}`);
  // a range on one field only: guest and device are filtered in planVisit, so no composite index is needed
  const recent = visits.where('lastAt', '>', new Date(Date.parse(input.now) - RECENT_VISITS_MS).toISOString());
  await db.runTransaction(async (tx) => {
    const [linksSnap, statsSnap, recentSnap] = await Promise.all([tx.get(linksRef), tx.get(statsRef), tx.get(recent)]);
    const links = (linksSnap.data()?.['links'] ?? []) as JournalGuestLink[];
    if (guestLinkState(findGuestLink(links, code), input.now) !== 'ok') return;
    const write = planVisit(input, recentSnap.docs.map((d) => ({ key: d.id, visit: d.data() as JournalGuestVisit })), statsSnap.data() as JournalGuestStats | undefined);
    if (!write) return;
    const { key, visit, stats } = write;
    if (key) {
      tx.update(visits.doc(key), { lastAt: visit.lastAt, footprintKeys: visit.footprintKeys });
    } else {
      tx.create(visits.doc(randomUUID()), { ...visit, expireAt: Timestamp.fromMillis(Date.parse(visit.startedAt) + VISIT_RETENTION_DAYS * DAY_MS) });
    }
    // the whole document, not a field path per footprint: a key may hold characters a path does not allow
    tx.set(statsRef, stats);
  });
}

/** `recordVisit` for the callable: skips the journal's authors, and never fails the guest's request. */
export async function reportVisit(db: Firestore, journalKey: string, code: string, authorKeys: unknown, input: VisitInput): Promise<void> {
  if (Array.isArray(authorKeys) && authorKeys.includes(input.personKey)) return;
  try {
    await recordVisit(db, journalKey, code, input);
  } catch (error) {
    // the code only: a message can contain the IP address
    logger.warn('journalGuest: visit not recorded', { journalKey, error: safeErrorCode(error) });
  }
}

/**
 * Deletes what was recorded about a removed guest: the visits and the totals. Does nothing and returns false while the
 * guest has a live link. Safe to call again: a failed run leaves the rest for the next one.
 */
export async function deleteGuestHistory(db: Firestore, journalKey: string, personKey: string): Promise<boolean> {
  const journalRef = `${JournalCollection}/${journalKey}`;
  const links = ((await db.doc(`${journalRef}/${JournalPrivateCollection}/${JournalGuestLinksDoc}`).get()).data()?.['links'] ?? []) as JournalGuestLink[];
  // live as for `release`: not revoked, an expired link can be reopened
  if (links.some((l) => l.personKey === personKey && !l.revokedAt)) return false;
  const visits = (await db.collection(`${journalRef}/${JournalGuestVisitCollection}`).where('personKey', '==', personKey).get()).docs;
  const refs = [...visits.map((d) => d.ref), db.doc(`${journalRef}/${JournalGuestStatsCollection}/${personKey}`)];
  for (let i = 0; i < refs.length; i += DELETE_BATCH) {
    const batch = db.batch();
    for (const ref of refs.slice(i, i + DELETE_BATCH)) batch.delete(ref);
    await batch.commit();
  }
  return true;
}
