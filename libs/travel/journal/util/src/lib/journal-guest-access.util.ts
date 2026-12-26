/** What the authors' page about guest visits shows. The server builds it, the page reads it. */
import { AvatarInfo } from '@okr/shared-models';

/** `none` = the person holds no link. */
export type GuestAccessState = 'live' | 'expired' | 'blocked' | 'none';

/** One IP address with one kind of device; `visits` counts the visit records. */
export interface GuestAccessAddress { ip: string; city: string; country: string; os: string; browser: string; visits: number; lastAt: string }

/** Why a link was probably passed on; `kinds` of device and `countries` are filled for either reason. */
export interface GuestAccessHint { reason: 'sameTime' | 'spread'; kinds: number; countries: number }

/** `firstAt` and `lastAt` are '' when the guest never opened the journal. */
export interface GuestAccessRow {
  person: AvatarInfo; state: GuestAccessState; firstAt: string; lastAt: string; visits: number;
  comments: number; reactions: number; ipCount: number; addresses: GuestAccessAddress[]; hint?: GuestAccessHint;
}

export interface GuestAccessPlace { city: string; country: string; latitude: number; longitude: number; visits: number; guests: number }

export interface GuestAccessFootprint { key: string; title: string; visits: number; guests: number }

export interface GuestAccessView { rows: GuestAccessRow[]; places: GuestAccessPlace[]; unknownPlaceVisits: number; footprints: GuestAccessFootprint[] }

/** The numbers above the list; `opened` = guests with at least one visit. */
export function guestAccessTotals(rows: GuestAccessRow[]): { guests: number; opened: number; visits: number; comments: number; reactions: number } {
  const totals = { guests: rows.length, opened: 0, visits: 0, comments: 0, reactions: 0 };
  for (const row of rows) {
    if (row.visits > 0) totals.opened++;
    totals.visits += row.visits;
    totals.comments += row.comments;
    totals.reactions += row.reactions;
  }
  return totals;
}
