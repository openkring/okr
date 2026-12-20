import { PlannedStop, TransportMode } from '@okr/shared-models';

import { FlyStop, stopTime } from './journal-flyover.util';
import { PlannedStopState, planRouteParts, planStopDetail } from './journal-plan.util';

/** Where the guest page keeps the guest's List / Karten choice (1.234). */
export const GUEST_LIST_VIEW_KEY = 'okr.journal.guest.view';
export type GuestListView = 'list' | 'cards';

/** The stored choice; anything else (nothing stored, an old value) is the card view. */
export function guestListViewOf(stored: string | null | undefined): GuestListView {
  return stored === 'list' ? 'list' : 'cards';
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
