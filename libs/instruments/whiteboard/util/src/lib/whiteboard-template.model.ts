import { WhiteboardItem } from '@okr/shared-models';

/**
 * A named region of a template's canvas. Zones make the blank whiteboard into a Persona / Journey /
 * Context / … canvas without new code (spec "Templates"). Which zone an item belongs to is derived
 * from its position (`zoneAtPoint`), never stored — dragging a note from zone A to zone B is
 * therefore a reclassification for free, not extra logic.
 *
 * Rectangles are in the same **unscaled canvas coordinates** as `WhiteboardItem` positions.
 */
export interface WhiteboardZone {
  id: string;        // stable zone key
  labelKey: string;  // i18n key for the zone caption (resolved via the store pattern, tenant-overridable)
  hintKey: string;   // i18n key for an explanation of what belongs here, shown by the (i) button; '' = none
  symbol?: string;   // emoji drawn large and faint in the zone, and next to its explanation
  x: number;         // zone rectangle, canvas coordinates
  y: number;
  w: number;
  h: number;
  color: string;     // zone tint; '' = no tint
}

/** Fixed text on the canvas outside the zones, e.g. an axis title or «high» / «low» along an axis. Centred in its box. */
export interface WhiteboardCaption {
  id: string;            // unique across all templates, like the zone ids
  labelKey: string;      // i18n key
  x: number;             // box, canvas coordinates
  y: number;
  w: number;
  h: number;
  isVertical?: boolean;  // reads from bottom to top
  isAxis?: boolean;      // axis title: larger
  arrow?: 'start' | 'end'; // the direction the axis grows in, seen in reading direction
}

/**
 * A declarative whiteboard template: a background (image/SVG url or drawn zones), a canvas size,
 * named zones and optional starter items. `WhiteboardModel.templateKey` references `key`.
 *
 * Templates are **code constants** in this lib (the shape is code; the placed items are data),
 * mirroring how the grid instruments keep their `GridDefinition`s in `util`. A future tenant-override
 * / CMS catalogue can layer on top without changing this contract.
 */
export interface WhiteboardTemplate {
  key: string;             // referenced by WhiteboardModel.templateKey; '' = the blank canvas
  labelKey: string;        // template display name (i18n key)
  descriptionKey: string;  // instruction / description (i18n key); '' = none
  backgroundUrl: string;   // background image/SVG url; '' = none (zones are drawn instead)
  width: number;           // canvas width in canvas units
  height: number;          // canvas height in canvas units
  zones: WhiteboardZone[];
  captions?: WhiteboardCaption[];
  defaultItems: WhiteboardItem[]; // starter notes/labels cloned onto a new board
}
