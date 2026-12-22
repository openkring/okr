import { PresentationItem, PresentationItemKind, PresentationModel, PresentationStop, PresentationStopKind, UserModel } from '@okr/shared-models';
import { addIndexElement, hasRole } from '@okr/shared-util-core';

/*-------------------------- constants --------------------------------*/

/** Editing needs at least this viewport width (px); narrower screens only present. */
export const EDIT_MIN_WIDTH = 768;

/** Auto-advance time used when neither the stop nor the presentation carries one (legacy docs). */
const FALLBACK_DWELL_MS = 5000;

/** Key of the synthetic overview stop that `effectiveStops` returns for an empty path. */
const OVERVIEW_STOP_KEY = 'overview';

/** Default footprint (unscaled canvas units) of a new item, per kind. */
export const DEFAULT_ITEM_SIZE: Record<PresentationItemKind, { w: number; h: number }> = {
  text:     { w: 400,  h: 120 },
  image:    { w: 640,  h: 480 },
  video:    { w: 640,  h: 360 },
  document: { w: 480,  h: 640 },
  section:  { w: 800,  h: 600 },
  frame:    { w: 1600, h: 900 },
};

/*-------------------------- factories --------------------------------*/

/** A new, empty presentation for the tenant (no items, no stops, a draft). */
export function createPresentation(tenantId: string): PresentationModel {
  return new PresentationModel(tenantId);
}

/** A new item of the given kind with its top-left at (x, y), stacked at z, sized to the kind's default. */
export function createItem(kind: PresentationItemKind, x: number, y: number, z: number): PresentationItem {
  const size = DEFAULT_ITEM_SIZE[kind];
  return {
    key: crypto.randomUUID(),
    kind,
    x,
    y,
    w: size.w,
    h: size.h,
    rotation: 0,
    z,
    text: '',
    refKey: '',
    url: '',
    color: '',
  };
}

/** A new stop: the camera flies in for one second with ease-in-out and stays the default dwell time. */
export function createStop(kind: PresentationStopKind, itemKey = ''): PresentationStop {
  return {
    key: crypto.randomUUID(),
    kind,
    itemKey: kind === 'item' ? itemKey : '',
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    rotation: 0,
    transition: 'fly',
    durationMs: 1000,
    easing: 'ease-in-out',
    viaOverview: false,
    dwellMs: 0,
    notes: '',
  };
}

/*-------------------------- search index --------------------------------*/

/** Search index of a presentation: its name and the texts of its items. */
export function getPresentationIndex(p: PresentationModel): string {
  let index = '';
  index = addIndexElement(index, 'n', p.name);
  const texts = (p.items ?? []).map(item => item.text).filter(text => !!text && text.length > 0).join(' ');
  if (texts.length > 0) {
    index = addIndexElement(index, 'it', texts);
  }
  return index;
}

/** Human-readable explanation of the index structure (for GUI info boxes). */
export function getPresentationIndexInfo(): string {
  return 'n:name, it:itemTexts';
}

/*-------------------------- canvas --------------------------------*/

/** The stacking order for a new item: in front of all others (max z + 1), 0 for an empty canvas. */
export function nextZ(items: PresentationItem[]): number {
  if (items.length === 0) return 0;
  return Math.max(...items.map(item => item.z ?? 0)) + 1;
}

/** A copy of the presentation without the item and without every stop that frames it. */
export function removeItem(p: PresentationModel, itemKey: string): PresentationModel {
  return Object.assign(createPresentation(p.tenants[0] ?? ''), p, {
    items: p.items.filter(item => item.key !== itemKey),
    stops: p.stops.filter(stop => !(stop.kind === 'item' && stop.itemKey === itemKey)),
  });
}

/*-------------------------- path --------------------------------*/

/** A copy of the stops with the stop at `from` moved to `to`. Out-of-range indexes return an unchanged copy. */
export function moveStop(stops: PresentationStop[], from: number, to: number): PresentationStop[] {
  const out = [...stops];
  if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out;
  const [moved] = out.splice(from, 1);
  out.splice(to, 0, moved);
  return out;
}

/** The stops the player walks through: the path, or a single overview stop when the path is empty. */
export function effectiveStops(p: PresentationModel): PresentationStop[] {
  const stops = p.stops ?? [];
  if (stops.length > 0) return stops;
  return [{ ...createStop('overview'), key: OVERVIEW_STOP_KEY }];
}

/** The stop after `i`: stays on the last stop, or wraps to 0 when `loop` is on. */
export function nextStopIndex(i: number, count: number, loop: boolean): number {
  if (count <= 0) return 0;
  if (i >= count - 1) return loop ? 0 : count - 1;
  return Math.max(0, i + 1);
}

/** The stop before `i`: stays on the first stop. */
export function prevStopIndex(i: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(Math.max(0, i - 1), count - 1);
}

/** How long the auto-advance stays at a stop: its own dwell time, else the presentation's default. */
export function dwellFor(stop: PresentationStop, p: PresentationModel): number {
  if (stop.dwellMs > 0) return stop.dwellMs;
  return p.defaultDwellMs > 0 ? p.defaultDwellMs : FALLBACK_DWELL_MS;
}

/*-------------------------- permissions --------------------------------*/

/** Editing needs a tablet or desktop viewport; phones only present. */
export function canEditOnViewport(width: number): boolean {
  return width >= EDIT_MIN_WIDTH;
}

/** Only contentAdmins (and admins) create and edit presentations. */
export function canEditPresentation(user: UserModel | undefined): boolean {
  if (!user) return false;
  return hasRole('contentAdmin', user);
}
