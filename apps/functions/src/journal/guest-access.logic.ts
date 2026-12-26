import { AvatarInfo, JournalGuestLink, JournalGuestStats, JournalGuestVisit } from '@okr/shared-models';
import { distanceKm } from '@okr/shared-util-core';
import {
  GuestAccessAddress, GuestAccessFootprint, GuestAccessHint, GuestAccessPlace, GuestAccessRow, GuestAccessState, GuestAccessView, guestLinkState,
} from '@okr/travel-journal-util';

/** Two devices this close in time cannot be one person travelling between far places. */
const SAME_TIME_MS = 3 * 60 * 60 * 1000;
/** Mobile networks often show Zurich for all of Switzerland. */
const FAR_KM = 200;
const SPREAD_KINDS = 3;
const TOP_FOOTPRINTS = 10;

interface Point { lat: number; lng: number }

/** A place counts for distances and the map only with both coordinates; 0 is a coordinate. */
function pointOf(visit: JournalGuestVisit): Point | undefined {
  const { latitude, longitude } = visit.place ?? {};
  return Number.isFinite(latitude) && Number.isFinite(longitude) ? { lat: latitude as number, lng: longitude as number } : undefined;
}

/**
 * The hint needs a city: of a country alone the database gives the centre, which can lie far from the city that another
 * device of the same home shows.
 */
const cityPointOf = (visit: JournalGuestVisit): Point | undefined => (visit.place?.city ? pointOf(visit) : undefined);

const pointKey = (p: Point): string => `${p.lat},${p.lng}`;
const isFar = (a: Point, b: Point): boolean => distanceKm(a, b) >= FAR_KM;

/** Whether any two of the places are far apart: what both reasons for a hint need. */
function hasFarPlaces(points: Point[]): boolean {
  const unique = [...new Map(points.map((p) => [pointKey(p), p])).values()];
  return unique.some((a, i) => unique.some((b, j) => j > i && isFar(a, b)));
}

/** Two devices in far places within a short time. Overlapping visits are no time apart. */
function isUsedAtTwoPlaces(visits: JournalGuestVisit[]): boolean {
  const placed = visits
    .flatMap((v) => {
      const point = cityPointOf(v);
      return point ? [{ deviceId: v.deviceId, start: Date.parse(v.startedAt), end: Date.parse(v.lastAt), point }] : [];
    })
    .sort((a, b) => a.start - b.start);
  for (let i = 0; i < placed.length; i++) {
    const a = placed[i];
    // sorted by start: the first one that starts too late ends the search for `a`
    for (let j = i + 1; j < placed.length && placed[j].start - a.end <= SAME_TIME_MS; j++) {
      if (placed[j].deviceId !== a.deviceId && isFar(a.point, placed[j].point)) return true;
    }
  }
  return false;
}

/** System and browser together. The unknown browser beside a known one (in a mail app, say) is no further kind. */
function kindCount(visits: JournalGuestVisit[]): number {
  const browsersByOs = new Map<string, Set<string>>();
  for (const { os, browser } of visits) browsersByOs.set(os, (browsersByOs.get(os) ?? new Set<string>()).add(browser));
  let count = 0;
  for (const browsers of browsersByOs.values()) count += browsers.size > 1 && browsers.has('other') ? browsers.size - 1 : browsers.size;
  return count;
}

/** Whether the link of one guest was probably passed on. `visits` are the kept ones of this guest that count for the link. */
export function accessHint(visits: JournalGuestVisit[]): GuestAccessHint | undefined {
  const points = visits.flatMap((v) => cityPointOf(v) ?? []);
  if (!hasFarPlaces(points)) return undefined;
  const kinds = kindCount(visits);
  const reason = isUsedAtTwoPlaces(visits) ? 'sameTime' : kinds >= SPREAD_KINDS ? 'spread' : undefined;
  if (!reason) return undefined;
  const countries = new Set(visits.flatMap((v) => (v.place?.city && v.place.country) || [])).size;
  return { reason, kinds, countries };
}

export interface AccessInput {
  now: string; authorKeys: string[]; guests: AvatarInfo[]; links: JournalGuestLink[];
  unlisted: Map<string, AvatarInfo>; // names of people who are not on the guest list
  visits: JournalGuestVisit[]; stats: JournalGuestStats[];
  comments: { authorKey?: string; isArchived?: boolean }[]; reactions: { personKey?: string; isArchived?: boolean }[];
  footprints: { key: string; title: string; isArchived?: boolean }[];
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

const newestFirst = (a: { lastAt: string }, b: { lastAt: string }): number => b.lastAt.localeCompare(a.lastAt);

/** A person who is not known any more still gets a row, without a name. */
const namelessPerson = (key: string): AvatarInfo => ({ key, name1: '', name2: '', modelType: 'person', type: '', subType: '', label: '' });

function stateOf(links: JournalGuestLink[], now: string): GuestAccessState {
  const states = links.map((l) => guestLinkState(l, now));
  if (states.includes('ok')) return 'live';
  if (states.includes('expired')) return 'expired';
  return links.length > 0 ? 'blocked' : 'none';
}

/** The person's link that counts now: the one not blocked, one that still works first; else the one blocked last. */
function currentLink(links: JournalGuestLink[], now: string): JournalGuestLink | undefined {
  const open = links.filter((l) => !l.revokedAt);
  if (open.length > 0) return open.find((l) => guestLinkState(l, now) === 'ok') ?? open[open.length - 1];
  return links.reduce<JournalGuestLink | undefined>((last, l) => ((l.revokedAt ?? '') >= (last?.revokedAt ?? '') ? l : last), undefined);
}

/**
 * The visits that can tell whether the current link was passed on: those since the person's previous link ended. With a
 * new link the author has dealt with the older ones.
 */
function visitsOfCurrentLink(visits: JournalGuestVisit[], links: JournalGuestLink[], now: string): JournalGuestVisit[] {
  const current = currentLink(links, now);
  const ends = links.filter((l) => l !== current && guestLinkState(l, now) !== 'ok').map((l) => Date.parse(l.revokedAt || l.expiresAt || ''));
  const previousEnd = Math.max(...ends.filter((end) => !Number.isNaN(end)));
  return visits.filter((v) => !(Date.parse(v.startedAt) <= previousEnd));
}

/** The place of the first of these visits that has a name. */
const namedPlaceOf = (visits: JournalGuestVisit[]): JournalGuestVisit['place'] => visits.find((v) => v.place?.city || v.place?.country)?.place;

/** Of a name or a title, which old documents can lack. */
const compareText = (a: string | undefined, b: string | undefined): number => (a ?? '').localeCompare(b ?? '');

/** One line per IP address and kind of device, newest first, with the place last seen there. */
function addressesOf(visits: JournalGuestVisit[]): GuestAccessAddress[] {
  const groups = groupBy(visits, (v) => JSON.stringify([v.ip, v.os, v.browser]));
  return [...groups.values()]
    .map((group) => {
      group.sort(newestFirst);
      const { ip, os, browser, lastAt } = group[0];
      const place = namedPlaceOf(group);
      return { ip, city: place?.city ?? '', country: place?.country ?? '', os, browser, visits: group.length, lastAt };
    })
    .sort(newestFirst);
}

/** One entry per pair of coordinates, the busiest first, with the name last seen there. */
function placesOf(visits: JournalGuestVisit[]): GuestAccessPlace[] {
  const placed = visits.flatMap((visit) => {
    const point = pointOf(visit);
    return point ? [{ visit, point }] : [];
  });
  return [...groupBy(placed, (p) => pointKey(p.point)).values()]
    .map((group) => {
      const place = namedPlaceOf(group.map((p) => p.visit).sort(newestFirst));
      return {
        city: place?.city ?? '', country: place?.country ?? '',
        latitude: group[0].point.lat, longitude: group[0].point.lng,
        visits: group.length, guests: new Set(group.map((p) => p.visit.personKey)).size,
      };
    })
    .sort((a, b) => b.visits - a.visits || compareText(a.city, b.city));
}

/** The most read footprints, from the totals, which outlive the visit records. */
function rankingOf(stats: JournalGuestStats[], footprints: AccessInput['footprints']): GuestAccessFootprint[] {
  const byKey = new Map<string, GuestAccessFootprint>(
    footprints.filter((f) => !f.isArchived).map((f) => [f.key, { key: f.key, title: f.title ?? '', visits: 0, guests: 0 }]),
  );
  for (const guest of stats) {
    for (const [key, visits] of Object.entries(guest.footprints ?? {})) {
      const entry = byKey.get(key);
      if (!entry || !(visits > 0)) continue;
      entry.visits += visits;
      entry.guests++;
    }
  }
  return [...byKey.values()]
    .filter((f) => f.visits > 0)
    .sort((a, b) => b.visits - a.visits || b.guests - a.guests || compareText(a.title, b.title))
    .slice(0, TOP_FOOTPRINTS);
}

/** Everything the authors' page shows. Authors are no guests: what they did counts nowhere. */
export function buildGuestAccess(input: AccessInput): GuestAccessView {
  const { now, guests, links, unlisted } = input;
  const authors = new Set(input.authorKeys);
  const nowMs = Date.parse(now);
  // the TTL policy deletes late
  const visits = input.visits.filter((v) => !authors.has(v.personKey) && (!v.expireAt || v.expireAt.toMillis() > nowMs));
  const stats = input.stats.filter((s) => !authors.has(s.personKey));

  const listed = new Map(guests.map((g) => [g.key, g]));
  const linksOf = groupBy(links, (l) => l.personKey);
  const statsOf = new Map(stats.map((s) => [s.personKey, s]));
  const visitsOf = groupBy(visits, (v) => v.personKey);
  const commentsOf = groupBy(input.comments.filter((c) => !c.isArchived), (c) => c.authorKey ?? '');
  const reactionsOf = groupBy(input.reactions.filter((r) => !r.isArchived), (r) => r.personKey ?? '');

  const keys = new Set([
    ...listed.keys(),
    ...links.filter((l) => !l.revokedAt).map((l) => l.personKey),
    // totals keep a blocked person on the page; a document without any says nothing about a person without a link
    ...stats.filter((s) => (s.visits ?? 0) > 0 || linksOf.has(s.personKey)).map((s) => s.personKey),
  ]);

  const rows: GuestAccessRow[] = [...keys].filter((key) => !authors.has(key)).map((key) => {
    const totals = statsOf.get(key);
    const own = visitsOf.get(key) ?? [];
    const ownLinks = linksOf.get(key) ?? [];
    const hint = accessHint(visitsOfCurrentLink(own, ownLinks, now));
    return {
      person: listed.get(key) ?? unlisted.get(key) ?? namelessPerson(key),
      state: stateOf(ownLinks, now),
      firstAt: totals?.firstAt ?? '',
      lastAt: totals?.lastAt ?? '',
      visits: totals?.visits ?? 0,
      comments: commentsOf.get(key)?.length ?? 0,
      reactions: reactionsOf.get(key)?.length ?? 0,
      ipCount: new Set(own.map((v) => v.ip).filter(Boolean)).size,
      addresses: addressesOf(own),
      ...(hint ? { hint } : {}),
    };
  });
  rows.sort((a, b) =>
    Number(!!b.hint) - Number(!!a.hint) || newestFirst(a, b) ||
    compareText(a.person.name2, b.person.name2) || compareText(a.person.name1, b.person.name1));

  return {
    rows,
    places: placesOf(visits),
    unknownPlaceVisits: visits.filter((v) => !pointOf(v)).length,
    footprints: rankingOf(stats, input.footprints),
  };
}
