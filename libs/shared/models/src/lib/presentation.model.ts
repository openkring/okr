import { DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { AvatarInfo } from './avatar-info';
import { NamedModel, OkrModel, PersistedModel, SearchableModel, TaggedModel } from './base.model';

/**
 * The kind of object placed on a presentation canvas.
 *
 * - `text`     — free text.
 * - `image`    — an image (`url` = storage path, rendered through imgix).
 * - `video`    — a video (`refKey` = DocumentModel okey, `url` = DocumentModel.url).
 * - `document` — a file (`refKey` = DocumentModel okey, `url` = DocumentModel.url).
 * - `section`  — an embedded CMS section (`refKey` = SectionModel okey).
 * - `frame`    — a titled rectangle that groups content; the frame's title is `text`.
 */
export type PresentationItemKind = 'text' | 'image' | 'video' | 'document' | 'section' | 'frame';

/**
 * One object on the canvas. Embedded in `PresentationModel.items` (embedded array, not a
 * subcollection — a presentation is small and always loaded whole, like `WhiteboardModel.items`).
 *
 * Positions are in **unscaled canvas coordinates**; the camera (pan/zoom/rotation) is applied by
 * the viewport, not stored on the item.
 */
export interface PresentationItem {
  key: string;               // local id, unique within the document
  kind: PresentationItemKind;
  x: number;                 // top-left in unscaled canvas coordinates
  y: number;
  w: number;
  h: number;
  rotation: number;          // degrees, clockwise, around the item's centre
  z: number;                 // stacking order, higher = in front
  text: string;              // text: the text; frame: its title; others: caption ('' = none)
  refKey: string;            // section: SectionModel okey; document/video: DocumentModel okey; else ''
  url: string;               // image: storage path (imgix); video/document: DocumentModel.url; else ''
  color: string;             // text colour / frame border; '' = theme default
}

/**
 * What the camera frames at a stop.
 *
 * - `item`     — the item named by `itemKey`.
 * - `viewport` — a free rectangle (`x`/`y`/`w`/`h`/`rotation`).
 * - `overview` — the whole canvas.
 */
export type PresentationStopKind = 'item' | 'viewport' | 'overview';

/** How the camera travels INTO a stop. */
export type PresentationTransition = 'fly' | 'cut' | 'fade' | 'pan';

export type PresentationEasing = 'linear' | 'ease-in-out';

/**
 * One stop ("slide") on the presentation path. The order of `PresentationModel.stops` is the
 * order of the path; each stop carries the configuration of the leg that leads INTO it.
 */
export interface PresentationStop {
  key: string;
  kind: PresentationStopKind;
  itemKey: string;           // kind 'item': the item the camera frames ('' otherwise)
  x: number;                 // kind 'viewport' only
  y: number;
  w: number;
  h: number;
  rotation: number;
  transition: PresentationTransition; // the leg INTO this stop
  durationMs: number;        // leg duration
  easing: PresentationEasing;
  viaOverview: boolean;      // zoom out to the overview halfway through the leg
  dwellMs: number;           // auto-advance time at this stop; 0 = the presentation's defaultDwellMs
  notes: string;             // presenter notes
}

/**
 * A Prezi-like presentation: content placed on a free canvas plus a path of stops the camera
 * travels along. Editors (contentAdmins) create and edit it; viewers only play it.
 *
 * Separate primitive from `WhiteboardModel` (own renderer, camera path), sharing only the
 * base-model defaults.
 */
export class PresentationModel implements OkrModel, PersistedModel, NamedModel, SearchableModel, TaggedModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;
  public name = DEFAULT_NAME;
  public index = DEFAULT_INDEX;
  public tags = DEFAULT_TAGS;
  public notes = DEFAULT_NOTES;

  public description = '';
  public author: AvatarInfo | undefined; // the person who created/owns the presentation

  public isPublished = false;            // false: editors only; true: all registered users of the tenant
  public autoAdvance = false;            // the player starts in automatic mode
  public defaultDwellMs = 5000;          // auto-advance time for stops with dwellMs 0
  public loop = false;                   // automatic mode starts over after the last stop
  public background = '';                // canvas colour; '' = theme default

  public items: PresentationItem[] = [];
  public stops: PresentationStop[] = [];

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const PresentationCollection = 'presentations';
export const PresentationModelName = 'presentation';
