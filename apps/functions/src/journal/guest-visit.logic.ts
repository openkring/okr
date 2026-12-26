import { JournalGuestStats, JournalGuestVisit } from '@okr/shared-models';
import { isSameVisit } from '@okr/travel-journal-util';

import { GuestMarks } from './guest-mark.logic';

/** Every new record counts, also one for a changed IP address. */
export const MAX_NEW_VISITS_PER_HOUR = 30;
export const VISIT_RETENTION_DAYS = 90;
/** How far back `recent` has to reach: the hourly limit is the longest look back. */
export const RECENT_VISITS_MS = 60 * 60 * 1000;

export interface VisitInput {
  now: string; // ISO timestamp
  personKey: string;
  ip: string; // '' when unknown
  deviceId: string;
  os: string;
  browser: string;
  footprintKey?: string;
  marks?: GuestMarks; // of `visit`: for the badges (guest-mark.logic), no part of the visit
}

export interface StoredVisit {
  key: string;
  visit: JournalGuestVisit;
}

/** `key` absent = a new record. */
export interface VisitWrite {
  key?: string;
  visit: JournalGuestVisit;
  stats: JournalGuestStats;
}

const later = (a: string, b: string): string => (a > b ? a : b);
const earlier = (a: string, b: string): string => (a < b ? a : b);

/** Newest first; at the same time the one with more footprints, because a newer record carries those of the older one. */
const newestFirst = (a: StoredVisit, b: StoredVisit): number =>
  a.visit.lastAt === b.visit.lastAt ? b.visit.footprintKeys.length - a.visit.footprintKeys.length : a.visit.lastAt < b.visit.lastAt ? 1 : -1;

/**
 * What one call of the guest page changes. `recent` are the journal's visits of the last hour, of any guest.
 * A changed IP address starts a new record within the same visit. undefined = record nothing (hourly limit).
 */
export function planVisit(input: VisitInput, recent: StoredVisit[], stats: JournalGuestStats | undefined): VisitWrite | undefined {
  const { now, personKey, ip, deviceId, os, browser, footprintKey } = input;
  const ofGuest = recent.filter((r) => r.visit.personKey === personKey);
  const newest = ofGuest.filter((r) => r.visit.deviceId === deviceId).sort(newestFirst)[0];
  const current = newest && isSameVisit(newest.visit.lastAt, now) ? newest : undefined;

  const opened = current?.visit.footprintKeys ?? [];
  const isNewlyOpened = footprintKey !== undefined && !opened.includes(footprintKey);
  const footprintKeys = isNewlyOpened ? [...opened, footprintKey] : opened;
  // requests can arrive out of order: time never runs backwards within a visit
  const lastAt = current ? later(current.visit.lastAt, now) : now;

  let key: string | undefined;
  let visit: JournalGuestVisit;
  if (current && current.visit.ip === ip) {
    key = current.key;
    visit = { ...current.visit, lastAt, footprintKeys };
  } else {
    const hourAgo = new Date(Date.parse(now) - RECENT_VISITS_MS).toISOString();
    if (ofGuest.filter((r) => r.visit.startedAt > hourAgo).length >= MAX_NEW_VISITS_PER_HOUR) return undefined;
    visit = { personKey, startedAt: lastAt, lastAt, ip, deviceId, os, browser, footprintKeys };
  }

  // a Map, because a key such as `__proto__` is no ordinary property of an object
  const footprints = new Map(Object.entries(stats?.footprints ?? {}));
  if (isNewlyOpened) footprints.set(footprintKey, (footprints.get(footprintKey) ?? 0) + 1);
  return {
    ...(key === undefined ? {} : { key }),
    visit,
    stats: {
      personKey,
      firstAt: earlier(stats?.firstAt ?? now, now),
      lastAt: later(stats?.lastAt ?? lastAt, lastAt),
      visits: (stats?.visits ?? 0) + (current ? 0 : 1),
      footprints: Object.fromEntries(footprints),
    },
  };
}
