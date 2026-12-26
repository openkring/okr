import { CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { Firestore, getFirestore } from 'firebase-admin/firestore';

import {
  AvatarInfo, JournalCollection, JournalCommentCollection, JournalFootprintCollection, JournalGuestLinksDoc, JournalGuestStats,
  JournalGuestStatsCollection, JournalGuestVisit, JournalGuestVisitCollection, JournalPrivateCollection, JournalReactionCollection,
  JournalVisitPlace, PersonCollection,
} from '@okr/shared-models';
import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';
import { GuestAccessView } from '@okr/travel-journal-util';

import { safeErrorCode } from '../_shared/error-code';
import { onSecureCall } from '../_shared/secure-call';
import { cityLookup } from '../security/geo-city';
import { linksOf, privateDoc, sub } from './guest';
import { buildGuestAccess } from './guest-access.logic';
import { isJournalKey } from './apply-journal-change.logic';
import { requireJournalAuthor } from './journal-auth';

/** The newest visits one answer looks at. */
const MAX_VISITS = 5000;
/** Writes of places, and person reads, running at once. */
const PARALLEL = 100;

/** A visit record with what is needed to store its place. */
export interface PlaceRecord {
  visit: JournalGuestVisit;
  ref: { update: (data: { place: JournalVisitPlace }) => Promise<unknown> };
}

const chunks = <T>(items: T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / PARALLEL) }, (_, i) => items.slice(i * PARALLEL, (i + 1) * PARALLEL));

/**
 * The visits with their places: each distinct address without one is looked up once and stored. A lookup that answers
 * undefined stores nothing. `update` never creates, so a record deleted meanwhile stays deleted; a failed write only
 * means that the place is looked up again next time.
 */
export async function resolvePlaces(records: PlaceRecord[], lookup: (ip: string) => Promise<JournalVisitPlace | undefined>): Promise<JournalGuestVisit[]> {
  const missing = records.filter((r) => !r.visit.place && r.visit.ip);
  const ips = [...new Set(missing.map((r) => r.visit.ip))];
  // all at once: they share one database load and answer from memory afterwards
  const places = new Map(await Promise.all(ips.map(async (ip) => [ip, await lookup(ip)] as const)));
  const errors: string[] = [];
  for (const chunk of chunks(missing)) {
    await Promise.all(chunk.map(async ({ visit, ref }) => {
      const place = places.get(visit.ip);
      if (!place) return;
      try {
        await ref.update({ place });
      } catch (error) {
        errors.push(safeErrorCode(error)); // the code only: a message can name the record
      }
    }));
  }
  if (errors.length > 0) logger.warn('journalGuestAccess: places not stored', { count: errors.length, codes: [...new Set(errors)] });
  return records.map(({ visit }) => {
    const place = visit.place ?? places.get(visit.ip);
    return place ? { ...visit, place } : visit;
  });
}

const personAvatar = (key: string, name1: unknown, name2: unknown): AvatarInfo =>
  ({ key, name1: String(name1 ?? ''), name2: String(name2 ?? ''), modelType: 'person', type: '', subType: '', label: '' });

/** The names of people who are not on the guest list, only for persons of the tenant. Nothing else leaves their document. */
export async function unlistedPeople(db: Firestore, keys: string[], tenantId: string): Promise<Map<string, AvatarInfo>> {
  const names = new Map<string, AvatarInfo>();
  for (const chunk of chunks([...new Set(keys)].filter((k) => isJournalKey(k)))) {
    const snaps = await db.getAll(...chunk.map((k) => db.collection(PersonCollection).doc(k)), { fieldMask: ['firstName', 'lastName', 'tenants'] });
    for (const snap of snaps) {
      const person = snap.data();
      const tenants: unknown = person?.['tenants'];
      if (!person || !Array.isArray(tenants) || !tenants.includes(tenantId)) continue;
      names.set(snap.id, personAvatar(snap.id, person['firstName'], person['lastName']));
    }
  }
  return names;
}

async function guestAccess(db: Firestore, journalKey: string, tenantId: string): Promise<GuestAccessView> {
  const [journalSnap, linksSnap, visitSnaps, statsSnaps, comments, reactions, footprints] = await Promise.all([
    db.collection(JournalCollection).doc(journalKey).get(),
    privateDoc(db, journalKey, JournalGuestLinksDoc).get(),
    // ordered by one field: no composite index is needed
    sub(db, journalKey, JournalGuestVisitCollection).orderBy('lastAt', 'desc').limit(MAX_VISITS)
      .select('personKey', 'startedAt', 'lastAt', 'ip', 'deviceId', 'os', 'browser', 'place', 'expireAt').get(),
    sub(db, journalKey, JournalGuestStatsCollection).select('personKey', 'firstAt', 'lastAt', 'visits', 'footprints').get(),
    sub(db, journalKey, JournalCommentCollection).select('authorKey', 'isArchived').get(),
    sub(db, journalKey, JournalReactionCollection).select('personKey', 'isArchived').get(),
    sub(db, journalKey, JournalFootprintCollection).select('title', 'isArchived').get(),
  ]);
  const journal = journalSnap.data();
  const authorKeys = Array.isArray(journal?.['authorKeys']) ? (journal['authorKeys'] as string[]) : [];
  const guests = (Array.isArray(journal?.['guests']) ? (journal['guests'] as { person?: AvatarInfo }[]) : [])
    .flatMap((g) => (g?.person?.key ? [personAvatar(g.person.key, g.person.name1, g.person.name2)] : []));
  const links = linksOf(linksSnap.data());
  const stats = statsSnaps.docs.map((d) => d.data() as JournalGuestStats);
  const known = new Set([...authorKeys, ...guests.map((g) => g.key)]);
  const [unlisted, visits] = await Promise.all([
    unlistedPeople(db, [...links, ...stats].map((x) => x.personKey).filter((k) => !known.has(k)), tenantId),
    resolvePlaces(visitSnaps.docs.map((d) => ({ visit: d.data() as JournalGuestVisit, ref: d.ref })), cityLookup),
  ]);
  return buildGuestAccess({
    now: new Date().toISOString(), authorKeys, guests, links, unlisted, visits, stats,
    comments: comments.docs.map((d) => d.data()),
    reactions: reactions.docs.map((d) => d.data()),
    footprints: footprints.docs.map((d) => ({ key: d.id, title: String(d.data()['title'] ?? ''), isArchived: d.data()['isArchived'] === true })),
  });
}

/**
 * What the authors' page about guest visits shows (spec 1.242): the guests with their totals, addresses and hints, the
 * places and the most read footprints. A function of its own because of the city database, which needs the memory.
 */
export const journalGuestAccess = onSecureCall('journalGuestAccess',
  { region: 'europe-west6', cpu: 'gcf_gen1', memory: '512MiB', maxInstances: 2, timeoutSeconds: 60, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<unknown>): Promise<GuestAccessView> => {
    checkAppCheckToken(request as never, 'journalGuestAccess');
    checkAuthentication(request as never, 'journalGuestAccess');
    const db = getFirestore();
    const caller = await requireJournalAuthor(db, request.auth?.uid ?? '', (request.data as { journalKey?: unknown } | undefined)?.journalKey);
    return guestAccess(db, caller.journalKey, caller.tenantId);
  },
);
