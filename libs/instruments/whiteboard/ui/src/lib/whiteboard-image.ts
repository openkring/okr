import { WhiteboardItem } from '@okr/shared-models';
import {
  boardImageBounds, BoardRect, DEFAULT_NOTE_COLOR, getItemLink, isAutoSized, WhiteboardCaption, WhiteboardDrawingView, WhiteboardTemplate, WhiteboardZone, wrapText,
} from '@okr/instruments-whiteboard-util';

/** Everything the picture of a board needs; the same data the canvas component gets. */
export interface WhiteboardImageSource {
  items: WhiteboardItem[];
  template: WhiteboardTemplate;
  templateTexts: Record<string, string>;
  drawingViews: Record<string, WhiteboardDrawingView>;
  /** the address of an icon by its name (`filetypes:pdf`) */
  iconUrl: (name: string) => string;
  /** shown instead of a drawing that is gone or cannot be loaded */
  drawingMissing: string;
}

interface DrawnItem { item: WhiteboardItem; rect: BoardRect; lines: string[]; }

/** Pixels per canvas unit: sharp enough for an A4 page. */
const SCALE = 2;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const TEXT = '#222222';
const MUTED = '#6b6b6b';
/** kept in step with the item styles of `WhiteboardCanvas` */
const PADDING = 8;
const LINE_HEIGHT = 17.5;
const AUTO_MAX_WIDTH = 240;

/**
 * The board as a PNG on white paper, for printing and export. Drawn from the data with a 2D canvas, not from the
 * page: independent of zoom, position and dark mode, and without a screenshot library.
 * (A template's `backgroundUrl` is not drawn: no template has one.)
 */
export async function whiteboardToPng(source: WhiteboardImageSource): Promise<{ blob: Blob; isLandscape: boolean }> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('whiteboard image: no 2d canvas');

  const drawn = source.items.map(item => layoutItem(ctx, item));
  const bounds = boardImageBounds(source.template, drawn.map(d => d.rect));
  canvas.width = Math.ceil(bounds.w * SCALE);
  canvas.height = Math.ceil(bounds.h * SCALE);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(SCALE, 0, 0, SCALE, -bounds.x * SCALE, -bounds.y * SCALE);

  for (const zone of source.template.zones) drawZone(ctx, zone, source.templateTexts[zone.id] ?? '');
  for (const caption of source.template.captions ?? []) drawCaption(ctx, caption, source.templateTexts[caption.id] ?? '');

  const [images, icons] = await Promise.all([loadDrawings(source), loadIcons(source)]);
  for (const entry of drawn) {
    if (entry.item.kind === 'drawing') drawDrawing(ctx, entry, images.get(entry.item.drawingKey ?? ''), source.drawingMissing);
    else if (entry.item.kind === 'icon') drawIcon(ctx, entry, icons.get(entry.item.key));
    else drawText(ctx, entry);
  }

  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('whiteboard image: png encoding failed'))), 'image/png'));
  return { blob, isLandscape: bounds.w >= bounds.h };
}

/**
 * Prints a picture on one page through a hidden iframe, so the app page itself is not printed.
 * Only for the browser: the native WebViews do not print reliably.
 */
export async function printImage(blob: Blob, title: string, isLandscape: boolean): Promise<void> {
  const url = URL.createObjectURL(blob);
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0;';
  document.body.appendChild(iframe);
  const cleanup = (): void => {
    if (!iframe.isConnected) return;
    iframe.remove();
    URL.revokeObjectURL(url);
  };
  try {
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) throw new Error('whiteboard print: no iframe document');
    doc.title = title;
    const style = doc.createElement('style');
    style.textContent = `@page{size:A4 ${isLandscape ? 'landscape' : 'portrait'};margin:1cm}html,body{margin:0;height:100%}`
      + 'img{display:block;margin:0 auto;max-width:100%;max-height:100vh;object-fit:contain}';
    doc.head.appendChild(style);
    const img = doc.createElement('img');
    img.alt = title;
    img.src = url;
    doc.body.appendChild(img);
    await img.decode();
    win.addEventListener('afterprint', () => setTimeout(cleanup, 0), { once: true });
    win.focus();
    win.print();
    // Safari does not always fire afterprint on an iframe; drop it after a minute at the latest.
    setTimeout(cleanup, 60_000);
  } catch (error) {
    cleanup();
    throw error;
  }
}

/*-------------------------- layout --------------------------------*/

function itemFont(item: WhiteboardItem): string {
  return `${item.kind === 'label' ? 600 : 400} 14px ${FONT}`;
}

/** Where an item goes and how its text breaks; an item without a size of its own gets the one the canvas gives it. */
function layoutItem(ctx: CanvasRenderingContext2D, item: WhiteboardItem): DrawnItem {
  if (item.kind === 'drawing' || item.kind === 'icon') return { item, rect: { x: item.x, y: item.y, w: item.w, h: item.h }, lines: [] };
  ctx.font = itemFont(item);
  const measure = (text: string): number => ctx.measureText(text).width;
  if (!isAutoSized(item)) {
    return { item, rect: { x: item.x, y: item.y, w: item.w, h: item.h }, lines: wrapText(item.text, item.w - 2 * PADDING, measure) };
  }
  const isLinked = !!getItemLink(item);
  const paddingRight = isLinked ? 32 : 20;
  const lines = wrapText(item.text, AUTO_MAX_WIDTH - PADDING - paddingRight, measure);
  const textWidth = Math.max(...lines.map(measure));
  return {
    item, lines,
    rect: {
      x: item.x, y: item.y,
      w: Math.max(isLinked ? 72 : 60, Math.ceil(textWidth) + PADDING + paddingRight),
      h: Math.max(isLinked ? 48 : 32, lines.length * LINE_HEIGHT + 2 * PADDING),
    },
  };
}

/*-------------------------- drawing --------------------------------*/

function drawZone(ctx: CanvasRenderingContext2D, zone: WhiteboardZone, label: string): void {
  ctx.save();
  if (zone.color) {
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = resolveColor(zone.color, '#ffffff');
    ctx.fillRect(zone.x, zone.y, zone.w, zone.h);
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = '#c4c4c4';
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(zone.x + 0.5, zone.y + 0.5, zone.w - 1, zone.h - 1);
  ctx.fillStyle = MUTED;
  ctx.font = `600 13px ${FONT}`;
  ctx.textBaseline = 'top';
  ctx.fillText(label.toUpperCase(), zone.x + 8, zone.y + 8);
  if (zone.symbol) {
    ctx.globalAlpha = 0.3;
    ctx.font = `120px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(zone.symbol, zone.x + zone.w / 2, zone.y + zone.h / 2);
  }
  ctx.restore();
}

function drawCaption(ctx: CanvasRenderingContext2D, caption: WhiteboardCaption, label: string): void {
  ctx.save();
  ctx.translate(caption.x + caption.w / 2, caption.y + caption.h / 2);
  if (caption.isVertical) ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = caption.isAxis ? TEXT : MUTED;
  ctx.font = caption.isAxis ? `600 16px ${FONT}` : `14px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const text = caption.arrow === 'start' ? `←  ${label}` : caption.arrow === 'end' ? `${label}  →` : label;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function drawText(ctx: CanvasRenderingContext2D, { item, rect, lines }: DrawnItem): void {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 4);
  if (item.kind === 'sticker') {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.18)';
    ctx.shadowBlur = 4 * SCALE;
    ctx.shadowOffsetY = 2 * SCALE;
    ctx.fillStyle = resolveColor(item.color, DEFAULT_NOTE_COLOR);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = TEXT;
  } else {
    ctx.fillStyle = resolveColor(item.color, TEXT);
  }
  ctx.clip(); // a text longer than a resized note is cut off, as on the canvas
  ctx.font = itemFont(item);
  ctx.textBaseline = 'middle';
  lines.forEach((line, i) => ctx.fillText(line, rect.x + PADDING, rect.y + PADDING + (i + 0.5) * LINE_HEIGHT));
  ctx.restore();
}

function drawDrawing(ctx: CanvasRenderingContext2D, { rect }: DrawnItem, image: HTMLImageElement | undefined, missing: string): void {
  ctx.save();
  ctx.strokeStyle = '#cccccc';
  ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  if (image) {
    // the image fills the width and keeps its proportions, as in the drawing viewer
    const ratio = image.naturalWidth > 0 && image.naturalHeight > 0 ? image.naturalHeight / image.naturalWidth : rect.h / rect.w;
    ctx.drawImage(image, rect.x, rect.y, rect.w, rect.w * ratio);
  } else {
    ctx.fillStyle = MUTED;
    ctx.font = `italic 14px ${FONT}`;
    ctx.textBaseline = 'middle';
    wrapText(missing, rect.w - 2 * PADDING, text => ctx.measureText(text).width)
      .forEach((line, i) => ctx.fillText(line, rect.x + PADDING, rect.y + PADDING + (i + 0.5) * LINE_HEIGHT));
  }
  ctx.restore();
}

/** An icon keeps its proportions inside its square; one that cannot be loaded is left out. */
function drawIcon(ctx: CanvasRenderingContext2D, { rect }: DrawnItem, image: HTMLImageElement | undefined): void {
  if (!image) return;
  const ratio = image.naturalWidth > 0 && image.naturalHeight > 0 ? image.naturalWidth / image.naturalHeight : 1;
  const w = Math.min(rect.w, rect.h * ratio);
  const h = w / ratio;
  ctx.drawImage(image, rect.x + (rect.w - w) / 2, rect.y + (rect.h - h) / 2, w, h);
}

/** The pictures of the icons by item key, each in the colour of its item. */
async function loadIcons(source: WhiteboardImageSource): Promise<Map<string, HTMLImageElement>> {
  const loaded = await Promise.all(source.items.filter(i => i.kind === 'icon' && !!i.icon).map(async item => {
    try {
      const response = await fetch(source.iconUrl(item.icon ?? ''));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const svg = tintSvg(await response.text(), resolveColor(item.color, TEXT), Math.max(item.w, item.h) * SCALE);
      return [item.key, await decodeImage(new Blob([svg], { type: 'image/svg+xml' }))] as const;
    } catch (error) {
      console.warn(`whiteboard image: icon ${item.icon} could not be loaded`, error);
      return undefined;
    }
  }));
  return new Map(loaded.filter(entry => entry !== undefined));
}

/** Colours an icon as `ion-icon` does on the canvas: `currentColor` and shapes without a fill of their own; the rest stays. */
function tintSvg(source: string, color: string, size: number): string {
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  const svg = doc.documentElement;
  if (svg.nodeName !== 'svg') throw new Error('not an svg');
  if (!svg.hasAttribute('viewBox')) {
    const [w, h] = ['width', 'height'].map(name => parseFloat(svg.getAttribute(name) ?? ''));
    if (w > 0 && h > 0) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  }
  // a size in pixels: some browsers draw an svg without one not at all, others blurred
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.style.color = color;
  if (!svg.hasAttribute('fill') && !svg.style.fill) svg.setAttribute('fill', color);
  return new XMLSerializer().serializeToString(doc);
}

/** The drawings by key; one that cannot be loaded is left out. Read as files, so the picture may be exported afterwards. */
async function loadDrawings(source: WhiteboardImageSource): Promise<Map<string, HTMLImageElement>> {
  const keys = [...new Set(source.items.filter(i => i.kind === 'drawing').map(i => i.drawingKey ?? ''))]
    .filter(key => source.drawingViews[key]?.state === 'ready');
  const loaded = await Promise.all(keys.map(async key => {
    try {
      return [key, await loadImage(source.drawingViews[key].svgUrl)] as const;
    } catch (error) {
      console.warn(`whiteboard image: drawing ${key} could not be loaded`, error);
      return undefined;
    }
  }));
  return new Map(loaded.filter(entry => entry !== undefined));
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return decodeImage(await response.blob());
}

async function decodeImage(blob: Blob): Promise<HTMLImageElement> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = objectUrl;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** A canvas does not know CSS variables: `var(--x, fallback)` is read from the page; '' gives the default. */
function resolveColor(color: string, defaultColor: string): string {
  if (!color) return defaultColor;
  const match = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/.exec(color);
  if (!match) return color;
  return getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim() || match[2] || defaultColor;
}
