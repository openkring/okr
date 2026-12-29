import { WhiteboardItem, WhiteboardModel } from '@okr/shared-models';

import { WhiteboardTemplate } from './whiteboard-template.model';
import { isAutoSized, MIN_ITEM_HEIGHT, MIN_ITEM_WIDTH, zoneOfItem } from './whiteboard.util';

/** A rectangle in canvas units. */
export interface BoardRect { x: number; y: number; w: number; h: number; }

/** Free space around the notes when a board without a template is cut to its content. */
export const BOARD_IMAGE_MARGIN = 40;

/**
 * The part of the canvas a printout or image shows: with a template always the whole template (plus whatever sticks
 * out), on the blank wall only the area with items, so a few notes do not end up tiny on an empty page.
 * @param itemRects the rectangles of the items as drawn
 */
export function boardImageBounds(template: WhiteboardTemplate, itemRects: BoardRect[]): BoardRect {
  const full: BoardRect = { x: 0, y: 0, w: template.width, h: template.height };
  const isBlank = template.zones.length === 0;
  if (itemRects.length === 0) return full;
  const margin = isBlank ? BOARD_IMAGE_MARGIN : 0;
  const rects = isBlank ? itemRects : [full, ...itemRects];
  const left = Math.min(...rects.map(r => r.x)) - margin;
  const top = Math.min(...rects.map(r => r.y)) - margin;
  const right = Math.max(...rects.map(r => r.x + r.w)) + margin;
  const bottom = Math.max(...rects.map(r => r.y + r.h)) + margin;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/**
 * Breaks a text into lines no wider than `maxWidth`, like the canvas does (`pre-wrap` + `break-word`): line breaks
 * stay, words move to the next line, a word that is too long on its own is cut.
 * @param measure the width of a text in the font it is drawn in
 */
export function wrapText(text: string, maxWidth: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= maxWidth) { line = candidate; continue; }
      if (line) lines.push(line);
      line = '';
      for (const char of word) {
        if (line && measure(line + char) > maxWidth) { lines.push(line); line = ''; }
        line += char;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** The column titles of the exported list. */
export interface BoardListLabels { field: string; name: string; description: string; url: string; }

/**
 * The notes and texts of a board as a table (header first), in the order of the template's fields and from top to
 * bottom within a field. The field column only exists when the template has fields; drawings have no text and are left out, icons only when nothing was written on them.
 * @param templateTexts the resolved texts by zone id (`getTemplateTextKeys`)
 */
export function boardListRows(
  board: WhiteboardModel, template: WhiteboardTemplate, templateTexts: Record<string, string>, labels: BoardListLabels,
): string[][] {
  const hasZones = template.zones.length > 0;
  const zoneIds = template.zones.map(zone => zone.id);
  // an item sized to its content has no size of its own: its smallest size stands in for it
  const zoneOf = (item: WhiteboardItem): string =>
    zoneOfItem(template, isAutoSized(item) ? { ...item, w: MIN_ITEM_WIDTH, h: MIN_ITEM_HEIGHT } : item);
  // items outside every field come last
  const rank = (zoneId: string): number => (zoneId ? zoneIds.indexOf(zoneId) : zoneIds.length);
  const rows = board.items
    .filter(item => item.kind !== 'drawing' && (item.kind !== 'icon' || !!(item.text || item.description || item.url)))
    .map(item => ({ item, zoneId: zoneOf(item) }))
    .sort((a, b) => rank(a.zoneId) - rank(b.zoneId) || a.item.y - b.item.y || a.item.x - b.item.x)
    .map(({ item, zoneId }) => [
      ...(hasZones ? [templateTexts[zoneId] ?? ''] : []),
      item.text, item.description ?? '', item.url ?? '',
    ]);
  return [[...(hasZones ? [labels.field] : []), labels.name, labels.description, labels.url], ...rows];
}

/** A file name (without extension) from the board's name; `whiteboard` when nothing usable is left. */
export function boardFileName(name: string): string {
  const slug = name.trim().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '');
  return slug || 'whiteboard';
}

/** A link that opens the user's mail program with a prepared message; the recipient stays open. */
export function boardMailLink(subject: string, body: string): string {
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
