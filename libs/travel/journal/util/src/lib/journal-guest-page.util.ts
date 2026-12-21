import { PlannedStop, TransportMode } from '@okr/shared-models';

import { FlyStop, stopTime } from './journal-flyover.util';
import { routeLengthKm } from './journal-map.util';
import { PlannedStopState, planRouteParts, planStopDetail } from './journal-plan.util';

/** Where the guest page keeps the guest's List / Karten choice (1.234). */
export const GUEST_LIST_VIEW_KEY = 'okr.journal.guest.view';
export type GuestListView = 'list' | 'cards';

/** The stored choice; anything else (nothing stored, an old value) is the card view. */
export function guestListViewOf(stored: string | null | undefined): GuestListView {
  return stored === 'list' ? 'list' : 'cards';
}

/**
 * The guest page's layouts (1.234), in the order the layout button steps through them: the map on the whole screen, the
 * map as a top row with the footprints below, the footprints in a right or in a left column beside the map.
 */
export const GUEST_LAYOUTS = ['full', 'top', 'right', 'left'] as const;
export type GuestLayout = typeof GUEST_LAYOUTS[number];

/** Where the guest page keeps a person's layout: per person, a shared browser keeps each guest's own choice. */
export function guestLayoutKey(personKey: string): string {
  return `okr.journal.guest.layout.${personKey}`;
}

/** Where the author's journal page keeps the author's layout (1.234): the same four layouts as the guest page. */
export function journalLayoutKey(personKey: string): string {
  return `okr.journal.layout.${personKey}`;
}

/** The stored layout; nothing stored or anything unknown is `fallback` (the guest page: the full map). */
export function guestLayoutOf(stored: string | null | undefined, fallback: GuestLayout = 'full'): GuestLayout {
  return (GUEST_LAYOUTS as readonly string[]).includes(stored ?? '') ? stored as GuestLayout : fallback;
}

/** The layout after `current`; a screen too narrow for two columns only switches between the full map and the top row. */
export function nextGuestLayout(current: GuestLayout, columns: boolean): GuestLayout {
  if (!columns) return current === 'full' ? 'top' : 'full';
  return GUEST_LAYOUTS[(GUEST_LAYOUTS.indexOf(current) + 1) % GUEST_LAYOUTS.length];
}

/** The summary above the footprints, as on the author's overview: Tage, km, Footprints, Fotos. */
export interface GuestStats { days: number; km: number; footprints: number; photos: number }

interface GuestStatsPhoto { latitude?: number; longitude?: number; takenAt?: string }

/** Days with a footprint, km along the photo positions in time order, the published footprints and their photos. */
export function guestStats(footprints: { date: string; sections?: { photos: GuestStatsPhoto[] }[] }[]): GuestStats {
  const photos = footprints.flatMap((f) => (f.sections ?? []).flatMap((s) => s.photos));
  const route = photos
    .filter((p) => typeof p.latitude === 'number' && typeof p.longitude === 'number')
    .sort((a, b) => ((a.takenAt ?? '') < (b.takenAt ?? '') ? -1 : 1))
    .map((p) => [p.latitude as number, p.longitude as number] as [number, number]);
  return {
    days: new Set(footprints.map((f) => f.date).filter((d) => d !== '')).size,
    km: routeLengthKm(route), footprints: footprints.length, photos: photos.length,
  };
}

/** What the guest page reads of the `journalGuest` payload (structural: the util lib does not see data-access). */
export interface GuestPageInput {
  footprints: {
    key: string; title: string; placeName: string; date: string; time: string; latitude?: number; longitude?: number;
    transport?: TransportMode; plannedStopKey?: string;
  }[];
  /** absent from a server older than 1.234 */
  plan?: (PlannedStop & { state: PlannedStopState })[];
}

/** The plan as the embedded flyover draws it, positions `[lng, lat]` (the shape of the ui's `FlyoverPlan`). */
export interface GuestFlyPlan {
  behind: [number, number][];
  ahead: [number, number][];
  /** `detail`: planned dates · transport · note, for the card a tap on the stop opens */
  stops: { key: string; lat: number; lng: number; label: string; detail: string; skipped: boolean }[];
}

export interface GuestPageModel {
  /** footprints with a position, in travel order */
  stops: FlyStop[];
  /** the planned stops not yet reached, flown after the last footprint (or alone) */
  planAhead: FlyStop[];
  plan: GuestFlyPlan;
  /** the next planned stop: «Geplant als Nächstes» */
  next?: PlannedStop & { state: PlannedStopState };
  /** the latest footprint with a position: the banner's centre and «jetzt: …» */
  current?: { key: string; label: string; lat: number; lng: number; date: string };
}

const lngLat = ([lat, lng]: [number, number]): [number, number] => [lng, lat];

/** The guest page's flyover and plan from the payload (1.234); a view without `plan` has none. */
export function guestPageModel<F extends GuestPageInput['footprints'][number]>(
  view: { footprints: F[]; plan?: GuestPageInput['plan'] }, thumb: (fp: F) => string | undefined,
  transportLabels: Partial<Record<TransportMode, string>> = {},
): GuestPageModel {
  const positioned = view.footprints.filter((f) => typeof f.latitude === 'number' && typeof f.longitude === 'number');
  const stops = positioned.map((f): FlyStop => ({
    key: f.key, lat: f.latitude as number, lng: f.longitude as number, at: stopTime(f.date, f.time), title: f.title,
    transport: f.transport, thumb: thumb(f),
  }));
  const plan = view.plan ?? [];
  const states = new Map(plan.map((s) => [s.key, s.state]));
  const last = positioned[positioned.length - 1] as F | undefined;
  const parts = planRouteParts(plan, states, last ? [last.latitude as number, last.longitude as number] : undefined);
  return {
    stops,
    planAhead: plan.filter((s) => s.state === 'ahead').map((s): FlyStop => ({
      key: s.key, lat: s.latitude, lng: s.longitude, at: '', title: s.placeName, ...(s.transport ? { transport: s.transport } : {}),
    })),
    plan: {
      behind: parts.behind.map(lngLat), ahead: parts.ahead.map(lngLat),
      stops: plan.map((s) => ({ key: s.key, lat: s.latitude, lng: s.longitude, label: s.placeName, detail: planStopDetail(s, transportLabels), skipped: s.state === 'skipped' })),
    },
    next: plan.find((s) => s.state === 'ahead'),
    current: last
      ? { key: last.key, label: last.placeName || last.title, lat: last.latitude as number, lng: last.longitude as number, date: last.date }
      : undefined,
  };
}
