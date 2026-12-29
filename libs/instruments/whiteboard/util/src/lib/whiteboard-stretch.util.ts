import { WhiteboardTemplate } from './whiteboard-template.model';

/** The fields are never drawn smaller than this share of their template size: on a phone the board is panned instead. */
export const MIN_FIELD_SCALE = 0.45;

export interface BoardPoint { x: number; y: number; }
export interface BoardSize { w: number; h: number; }

/** A template as shown in a window, and the way between stored (template) and shown positions. */
export interface StretchedTemplate {
  template: WhiteboardTemplate;
  toShown(point: BoardPoint): BoardPoint;
  toStored(point: BoardPoint): BoardPoint;
}

/** One direction: the fields between `start` and `end` are scaled, the space before and after them keeps its size. */
interface Axis { start: number; end: number; scale: number; }

function createAxis(starts: number[], ends: number[], templateSize: number, available: number): Axis {
  const start = Math.min(...starts);
  const end = Math.max(...ends);
  const scale = Math.max(MIN_FIELD_SCALE, (available - start - (templateSize - end)) / (end - start));
  return { start, end, scale };
}

function stretch({ start, end, scale }: Axis, value: number): number {
  if (value <= start) return value;
  const inFields = Math.min(value, end) - start;
  return start + inFields * scale + Math.max(0, value - end);
}

function unstretch({ start, end, scale }: Axis, value: number): number {
  if (value <= start) return value;
  const shownEnd = start + (end - start) * scale;
  return value <= shownEnd ? start + (value - start) / scale : end + (value - shownEnd);
}

/**
 * Stretches the fields of a template to the window, in width and height. Items keep their stored position in template
 * units (the same for everybody and every screen); only where they are shown follows the fields. The blank wall, a
 * template with a background picture and a window that is not measured yet stay as they are.
 */
export function stretchTemplate(template: WhiteboardTemplate, available: BoardSize): StretchedTemplate {
  const { zones } = template;
  if (zones.length === 0 || template.backgroundUrl || available.w <= 0 || available.h <= 0) {
    return { template, toShown: point => point, toStored: point => point };
  }
  const horizontal = createAxis(zones.map(z => z.x), zones.map(z => z.x + z.w), template.width, available.w);
  const vertical = createAxis(zones.map(z => z.y), zones.map(z => z.y + z.h), template.height, available.h);
  const stretchRect = <T extends BoardPoint & BoardSize>(rect: T): T => {
    const x = stretch(horizontal, rect.x);
    const y = stretch(vertical, rect.y);
    return { ...rect, x, y, w: stretch(horizontal, rect.x + rect.w) - x, h: stretch(vertical, rect.y + rect.h) - y };
  };
  return {
    template: {
      ...template,
      width: stretch(horizontal, template.width),
      height: stretch(vertical, template.height),
      zones: zones.map(stretchRect),
      captions: template.captions?.map(stretchRect),
    },
    toShown: ({ x, y }) => ({ x: stretch(horizontal, x), y: stretch(vertical, y) }),
    toStored: ({ x, y }) => ({ x: unstretch(horizontal, x), y: unstretch(vertical, y) }),
  };
}

/**
 * A point of the window seen from the board, when the board is turned by 90° clockwise (its top is on the right).
 * @param windowWidth the width of the (not turned) window
 */
export function toTurnedPoint(point: BoardPoint, windowWidth: number): BoardPoint {
  return { x: point.y, y: windowWidth - point.x };
}
