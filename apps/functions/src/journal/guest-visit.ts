import { randomUUID } from 'node:crypto';
import { Firestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';

import {
  JournalCollection, JournalGuestLink, JournalGuestLinksDoc, JournalGuestStats, JournalGuestStatsCollection, JournalGuestVisit, JournalGuestVisitCollection, JournalPrivateCollection,
} from '@okr/shared-models';
import { findGuestLink, guestLinkState } from '@okr/travel-journal-util';

import { safeErrorCode } from '../_shared/error-code';
import { GuestChanges, guestChanges, planSeen } from './guest-mark.logic';
import { planVisit, RECENT_VISITS_MS, VISIT_RETENTION_DAYS, VisitInput } from './guest-visit.logic';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Under Firestore's limit of 500 writes per batch. */
const DELETE_BATCH = 400;

/** `planSeen` passes on what it keeps, so a comparison by reference finds every change. */
const SEEN_FIELDS = ['seen', 'baseline', 'seenAt'] as const;

const noChanges = (): GuestChanges => ({ new: [], changed: [] });

/**
 * Records one call of the guest page: the visit, the guest's totals and what the guest has seen, in one transaction so
 * two tabs do not count twice. Answers what is new or changed since the guest's previous visit.
 * Writes nothing when the link does not work any more: it may have been revoked since the caller checked it.
 * At the hourly limit no visit is recorded, but what was seen still is, if the call changes it.
 */
export async function recordVisit(db: Firestore, journalKey: string, code: string, input: VisitInput): Promise<GuestChanges> {
  const journalRef = `${JournalCollection}/${journalKey}`;
  const linksRef = db.doc(`${journalRef}/${JournalPrivateCollection}/${JournalGuestLinksDoc}`);
  const statsRef = db.doc(`${journalRef}/${JournalGuestStatsCollection}/${input.personKey}`);
  const visits = db.collection(`${journalRef}/${JournalGuestVisitCollection}`);
  // a range on one field only: guest and device are filtered in planVisit, so no composite index is needed
  const recent = visits.where('lastAt', '>', new Date(Date.parse(input.now) - RECENT_VISITS_MS).toISOString());
  return db.runTransaction(async (tx) => {
    const [linksSnap, statsSnap, recentSnap] = await Promise.all([tx.get(linksRef), tx.get(statsRef), tx.get(recent)]);
    const links = (linksSnap.data()?.['links'] ?? []) as JournalGuestLink[];
    if (guestLinkState(findGuestLink(links, code), input.now) !== 'ok') return noChanges();
    const stored = statsSnap.data() as JournalGuestStats | undefined;
    const seen = planSeen(stored ?? {}, input.marks, input.now);
    const changes = guestChanges(seen.baseline, input.marks ?? {});
    const write = planVisit(input, recentSnap.docs.map((d) => ({ key: d.id, visit: d.data() as JournalGuestVisit })), stored);
    if (!write) {
      // only the three fields, each as a whole: a merge would keep the old marks inside `seen`
      if (SEEN_FIELDS.some((field) => seen[field] !== stored?.[field])) {
        if (stored) tx.update(statsRef, { ...seen });
        else tx.set(statsRef, { personKey: input.personKey, ...seen });
      }
      return changes;
    }
    const { key, visit, stats } = write;
    if (key) {
      tx.update(visits.doc(key), { lastAt: visit.lastAt, footprintKeys: visit.footprintKeys });
    } else {
      tx.create(visits.doc(randomUUID()), { ...visit, expireAt: Timestamp.fromMillis(Date.parse(visit.startedAt) + VISIT_RETENTION_DAYS * DAY_MS) });
    }
    // the whole document, not a field path per footprint: a key may hold characters a path does not allow
    tx.set(statsRef, { ...stats, ...seen });
    return changes;
  });
}

/** `recordVisit` for the callable: skips the journal's authors, and never fails the guest's request. */
export async function reportVisit(db: Firestore, journalKey: string, code: string, authorKeys: unknown, input: VisitInput): Promise<GuestChanges> {
  if (Array.isArray(authorKeys) && authorKeys.includes(input.personKey)) return noChanges();
  try {
    return await recordVisit(db, journalKey, code, input);
  } catch (error) {
    // the code only: a message can contain the IP address
    logger.warn('journalGuest: visit not recorded', { journalKey, error: safeErrorCode(error) });
    return noChanges();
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
