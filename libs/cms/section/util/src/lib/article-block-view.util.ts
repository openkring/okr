import {
  ARTICLE_BLOCK_TYPES, BEFORE_AFTER_ORIENTATIONS, IMAGE_STYLE_SHAPE, ImageActionType, blockImages, type BeforeAfterOrientation, type ArticleBlock, type ArticleSlideshow, type BlockAlign, type CalloutTone, type ImageConfig,
  type ImageLayoutId, type ImageStyle, type SectionCta, type SpaceSize,
} from '@okr/shared-models';
import { resolveImageStyle, stripHtml } from '@okr/shared-util-core';

import { clampBeforeAfter } from './before-after.util';
import { BLOCK_ALIGNS, CALLOUT_TONES, COLUMN_BLOCK_TYPES, SPACE_SIZES, isObject, type Loose } from './article-block.util';
import { resolveImageLayout } from './image-layout.util';
import { validCtas } from './section-cta.util';
import { resolveSlideshow } from './slideshow.util';

/**
 * What the app draws of the blocks of a free article (spec 1.173 §7, §9.1). Stored blocks may be malformed or of a type
 * this app does not know: everything that cannot be drawn is left out here, so a view can be drawn without a check.
 * All functions are pure and never throw.
 */

/** A view keeps the id of its block as `key` (made unique), so that a moved block keeps its elements. */
interface BaseView { key: string }
export interface TextBlockView extends BaseView { type: 'text'; html: string; align: BlockAlign }
export interface ImageBlockView extends BaseView { type: 'image'; image: ImageConfig; imageStyle: ImageStyle }
export interface ButtonBlockView extends BaseView { type: 'button'; cta: SectionCta; align: BlockAlign }
/** a gallery is drawn as one of these three, or as an image when there is only one */
export interface GridBlockView extends BaseView { type: 'grid'; images: ImageConfig[]; imageStyle: ImageStyle; layout: ImageLayoutId }
export interface CarouselBlockView extends BaseView { type: 'carousel'; images: ImageConfig[]; imageStyle: ImageStyle }
export interface SlideshowBlockView extends BaseView { type: 'slideshow'; images: ImageConfig[]; settings: ArticleSlideshow }
export interface CalloutBlockView extends BaseView { type: 'callout'; html: string; tone: CalloutTone }
export interface DividerBlockView extends BaseView { type: 'divider' }
export interface SpaceBlockView extends BaseView { type: 'space'; size: SpaceSize }
/** Drawn only with both pictures; `start` clamped to 0..100, captions trimmed ('' = none). */
export interface BeforeAfterBlockView extends BaseView {
  type: 'before-after'; before: ImageConfig; after: ImageConfig; orientation: BeforeAfterOrientation; start: number; beforeLabel: string; afterLabel: string;
}
export type ColumnContentView = TextBlockView | ImageBlockView | ButtonBlockView;
export interface ArticleColumnView { blocks: ColumnContentView[] }
/**
 * `template`: the CSS `grid-template-columns` of the columns side by side. `headerColumn`: the text column beside the image
 * column, only for columns of one image and one text; it can carry the header (see `articleHeaderPlace`).
 */
export interface ColumnsBlockView extends BaseView { type: 'columns'; columns: ArticleColumnView[]; template: string; stackReverse: boolean; headerColumn?: number }

export type ArticleBlockView =
  | ColumnContentView | GridBlockView | CarouselBlockView | SlideshowBlockView | CalloutBlockView | DividerBlockView | SpaceBlockView | BeforeAfterBlockView
  | ColumnsBlockView;

/**
 * Where the header of a free article is drawn: above the blocks (`card`), in the text column of the first block, or as
 * title and subtitle on the images of the first block.
 */
export type ArticleHeaderPlace = 'card' | 'column' | 'slideshow';

/** For which device an article is drawn; 'auto' = the real viewport (readers), else as in the editor's canvas (spec 1.175 §7.2). */
export type ArticlePreviewDevice = 'auto' | 'mobile' | 'tablet' | 'desktop';

function objects(value: unknown): Loose[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

function blocksOf(value: unknown): Loose[] {
  return objects(value).filter((b) => typeof b['type'] === 'string');
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly unknown[]).includes(value) ? value as T : fallback;
}

// ------------------------------------------------- one block ----------------------------------------------------------

/** The html, or '' when it shows nothing: no text, and no element that is visible without text. */
function drawnHtml(value: unknown): string {
  if (typeof value !== 'string') return '';
  if (/<(img|hr|iframe|video|audio|table)\b/i.test(value)) return value;
  return stripHtml(value).replace(/&nbsp;|\s/g, '') === '' ? '' : value;
}

/** The texts of an image that are read as strings. */
const IMAGE_TEXTS = ['label', 'actionUrl', 'altText', 'overlay', 'documentKey', 'credit'];

/** The image when it has a path, its malformed texts emptied; the same object when there are none. */
function drawnImage(value: unknown): ImageConfig | undefined {
  if (!isObject(value) || typeof value['url'] !== 'string' || value['url'].trim() === '') return undefined;
  const bad = IMAGE_TEXTS.filter((name) => value[name] !== undefined && typeof value[name] !== 'string');
  const image = bad.length > 0 ? { ...value, ...Object.fromEntries(bad.map((name) => [name, ''])) } : value;
  return image as unknown as ImageConfig;
}

/** The stored style over the defaults; a value of the wrong type counts as absent. */
function drawnImageStyle(value: unknown): ImageStyle {
  if (!isObject(value)) return resolveImageStyle(undefined);
  const shape = IMAGE_STYLE_SHAPE as unknown as Loose;
  const kept = Object.entries(value).filter(([key, v]) => !(key in shape) || typeof v === typeof shape[key]);
  return resolveImageStyle(Object.fromEntries(kept) as Partial<ImageStyle>);
}

function galleryView(block: Loose, key: string): GridBlockView | CarouselBlockView | SlideshowBlockView | ImageBlockView | undefined {
  const images = objects(block['images']).map(drawnImage).filter((image) => image !== undefined);
  if (images.length === 0) return undefined;
  const imageStyle = drawnImageStyle(block['imageStyle']);
  // the rules of the classic article (article-section): a layout, else the slideshow, else the carousel
  const layout = resolveImageLayout(block['layout'] as string | undefined, images.length);
  if (layout && layout !== 'slider') return { key, type: 'grid', images, imageStyle, layout };
  if (images.length === 1) return { key, type: 'image', image: images[0], imageStyle };
  const settings = resolveSlideshow(block['slideshow'] as Partial<ArticleSlideshow> | undefined, images.length);
  return settings ? { key, type: 'slideshow', images, settings } : { key, type: 'carousel', images, imageStyle };
}

/** The sizes as `grid-template-columns`; equal columns unless every size is a positive number. */
export function columnsTemplate(sizes: unknown[]): string {
  const valid = sizes.every((s) => typeof s === 'number' && Number.isFinite(s) && s > 0);
  // minmax(0, …): a long word or a wide picture must not widen its column
  return sizes.map((s) => `minmax(0, ${valid ? s : 1}fr)`).join(' ');
}

// ------------------------------------------------- all blocks ---------------------------------------------------------

type ReplaceText = (html: string) => string;

/**
 * The column of the text in columns of one image and one text, by what they draw. A text that is empty still counts when
 * it is alone in its column: the heading then stands beside the image.
 */
function headerColumnOf(stored: Loose[][], drawn: ColumnContentView[][]): number | undefined {
  if (drawn.length !== 2) return undefined;
  const is = (i: number, type: 'image' | 'text'): boolean => drawn[i].length === 1 && drawn[i][0].type === type;
  const isText = (i: number): boolean => is(i, 'text') || (stored[i].length === 1 && stored[i][0]['type'] === 'text');
  return [0, 1].find((i) => isText(i) && is(1 - i, 'image'));
}

/** The view to use for a block, given the one just built. */
type ReuseView = <V extends ArticleBlockView>(block: Loose, built: V) => V;

/** Turns blocks into views with unique keys. What is drawn does not depend on the replacement. */
class ViewBuilder {
  private readonly keys = new Set<string>();
  constructor(private readonly replace: ReplaceText, private readonly reuse: ReuseView = (_block, built) => built) {}

  public views(value: unknown): ArticleBlockView[] {
    return blocksOf(value).map((block) => this.view(block)).filter((view) => view !== undefined);
  }

  public firstView(value: unknown): ArticleBlockView | undefined {
    for (const block of blocksOf(value)) {
      const view = this.view(block);
      if (view) return view;
    }
    return undefined;
  }

  private view(block: Loose): ArticleBlockView | undefined {
    if (COLUMN_BLOCK_TYPES.includes(block['type'] as string)) return this.contentView(block);
    const built = this.buildView(block);
    return built && this.reuse(block, built);
  }

  /** what only stands on the top level */
  private buildView(block: Loose): ArticleBlockView | undefined {
    switch (block['type']) {
      case 'gallery': return galleryView(block, this.key(block));
      case 'columns': return this.columnsView(block);
      case 'callout': {
        const html = drawnHtml(block['html']);
        return html ? { key: this.key(block), type: 'callout', html: this.replace(html), tone: oneOf(block['tone'], CALLOUT_TONES, 'neutral') } : undefined;
      }
      case 'divider': return { key: this.key(block), type: 'divider' };
      case 'space': return { key: this.key(block), type: 'space', size: oneOf(block['size'], SPACE_SIZES, 'medium') };
      case 'before-after': {
        const [before, after] = [drawnImage(block['before']), drawnImage(block['after'])];
        if (!before || !after) return undefined;
        const label = (value: unknown) => typeof value === 'string' ? value.trim() : '';
        return {
          key: this.key(block), type: 'before-after', before, after, orientation: oneOf(block['orientation'], BEFORE_AFTER_ORIENTATIONS, 'horizontal'),
          start: clampBeforeAfter(block['start'] as number | undefined), beforeLabel: label(block['beforeLabel']), afterLabel: label(block['afterLabel']),
        };
      }
      default: return undefined;
    }
  }

  /** what a column may hold */
  private contentView(block: Loose): ColumnContentView | undefined {
    const built = this.buildContentView(block);
    return built && this.reuse(block, built);
  }

  private buildContentView(block: Loose): ColumnContentView | undefined {
    const align = oneOf(block['align'], BLOCK_ALIGNS, 'left');
    switch (block['type']) {
      case 'text': {
        const html = drawnHtml(block['html']);
        return html ? { key: this.key(block), type: 'text', html: this.replace(html), align } : undefined;
      }
      case 'image': {
        const image = drawnImage(block['image']);
        return image ? { key: this.key(block), type: 'image', image, imageStyle: drawnImageStyle(block['imageStyle']) } : undefined;
      }
      case 'button': {
        const cta = validCtas([block['cta'] as SectionCta], 1)[0];
        return cta ? { key: this.key(block), type: 'button', cta, align } : undefined;
      }
      default: return undefined;
    }
  }

  private columnsView(block: Loose): ColumnsBlockView | undefined {
    const columns = objects(block['columns']);
    const stored = columns.map((column) => blocksOf(column['blocks']));
    const drawn = stored.map((blocks) => blocks.map((b) => this.contentView(b)).filter((view) => view !== undefined));
    if (drawn.every((blocks) => blocks.length === 0)) return undefined;
    return {
      key: this.key(block), type: 'columns', template: columnsTemplate(columns.map((c) => c['size'])), stackReverse: block['stackReverse'] === true,
      headerColumn: headerColumnOf(stored, drawn), columns: drawn.map((blocks) => ({ blocks })),
    };
  }

  private key(block: Loose): string {
    const id = typeof block['id'] === 'string' ? block['id'] : '';
    let key = id;
    for (let n = 1; key === '' || this.keys.has(key); n++) key = `${id}#${n}`;
    this.keys.add(key);
    return key;
  }
}

/** Two views of the same block object: whatever else they show comes from that object. */
function isSameView(a: ArticleBlockView, b: ArticleBlockView): boolean {
  if (a.key !== b.key) return false;
  if ('html' in a && 'html' in b) return a.html === b.html;
  if (a.type !== 'columns' || b.type !== 'columns') return true;
  const inner = (view: ColumnsBlockView): ColumnContentView[] => view.columns.flatMap((column) => column.blocks);
  const drawn = inner(b);
  return inner(a).length === drawn.length && inner(a).every((view, i) => view === drawn[i]);
}

/**
 * Reuses the view of a block whose object and replaced html are unchanged, so that a carousel or a slideshow is not restarted
 * when another block changes. A block is never changed in place. `replace` (placeholders such as @APPNAME@) runs for every html
 * on every call, so the signals it reads stay tracked.
 */
export class BlockViewCache {
  private readonly known = new WeakMap<Loose, ArticleBlockView>();
  constructor(private readonly replace: ReplaceText = (html) => html) {}

  /** The blocks as they are drawn, in order. */
  public views(blocks: ArticleBlock[] | undefined): ArticleBlockView[] {
    return this.builder().views(blocks);
  }

  /** One block on its own, also one of a column; its key is its id. */
  public view(block: ArticleBlock): ArticleBlockView | undefined {
    return this.builder().firstView([block]);
  }

  private builder(): ViewBuilder {
    return new ViewBuilder(this.replace, (block, built) => {
      const known = this.known.get(block) as typeof built | undefined;
      if (known && isSameView(known, built)) return known;
      this.known.set(block, built);
      return built;
    });
  }
}

/** The blocks as they are drawn, in order; `replace` is applied to every html (placeholders such as @APPNAME@). */
export function articleBlockViews(blocks: ArticleBlock[] | undefined, replace?: ReplaceText): ArticleBlockView[] {
  return new BlockViewCache(replace).views(blocks);
}

/** Which form the columns take: 'auto' follows the viewport. */
export function articleColumnsForm(device: ArticlePreviewDevice): 'auto' | 'stacked' | 'wide' {
  if (device === 'auto') return 'auto';
  return device === 'mobile' ? 'stacked' : 'wide';
}

/** The viewport of a device in pixels, for what depends on it (slideshow, carousel); undefined = the real one. */
export function previewViewport(device: ArticlePreviewDevice): { width: number; height: number } | undefined {
  switch (device) {
    case 'mobile': return { width: 390, height: 844 };
    case 'tablet': return { width: 768, height: 1024 };
    case 'desktop': return { width: 1100, height: 800 };
    default: return undefined;
  }
}

/** The images that the blocks draw, in reading order, without their layout (the fallback of a free article; never the cover). */
export function drawnBlockImages(blocks: ArticleBlock[] | undefined): ImageConfig[] {
  return blockImages(blocksOf(blocks) as unknown as ArticleBlock[]).map(drawnImage).filter((image) => image !== undefined);
}

/**
 * The images a reader pages through in the full-screen slider: every single image of the article, also in columns, whose click
 * opens the slider. Galleries page through their own images; an image with another action (zoom, link) stays on its own.
 */
export function sliderImages(views: ArticleBlockView[]): ImageConfig[] {
  return views
    .flatMap((view): ArticleBlockView[] => view.type === 'columns' ? view.columns.flatMap((column) => column.blocks) : [view])
    .flatMap((view) => view.type === 'image' && view.imageStyle.action === ImageActionType.OpenSlider ? [view.image] : []);
}

/** The types that are left out because this app does not know them, or not inside a column (for a warning in development). */
export function undrawnBlockTypes(blocks: ArticleBlock[] | undefined): string[] {
  return blocksOf(blocks).flatMap((block) => {
    const type = block['type'] as string;
    if (type === 'columns') {
      return objects(block['columns']).flatMap((c) => blocksOf(c['blocks'])).map((b) => b['type'] as string).filter((t) => !COLUMN_BLOCK_TYPES.includes(t));
    }
    return (ARTICLE_BLOCK_TYPES as readonly string[]).includes(type) ? [] : [type];
  });
}

/**
 * Where the header of a free article is drawn (spec 1.173 §9.1), decided by its first block that is drawn, as on the
 * websites: one image beside one text in an article with its own background carries the header in the text column; a
 * slideshow carries title and subtitle on its images; anything else has it above.
 */
export function articleHeaderPlace(blocks: ArticleBlock[] | undefined, hasBackground: boolean): ArticleHeaderPlace {
  const first = new ViewBuilder((html) => html).firstView(blocks);
  if (first?.type === 'slideshow') return 'slideshow';
  return hasBackground && first?.type === 'columns' && first.headerColumn !== undefined ? 'column' : 'card';
}
