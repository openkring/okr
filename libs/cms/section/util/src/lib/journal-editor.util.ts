import { ImageConfig, isSameValue, MapConfig, SectionModel, SectionType } from '@okr/shared-models';

import { JOURNAL_MAP_ZOOM_MAX, JOURNAL_MAP_ZOOM_MIN, journalModeSectionFields } from './journal-mode.util';
import type { SectionErrors } from './section-errors';

/**
 * The section types whose journal editor is the graphical canvas of the CMS (spec 1.233). The canvases of
 * hero, video, map and article are built; the list stays empty, and the journal opens the form for every type as before,
 * until the owner opens it after the trip (plan Task 9).
 */
export const JOURNAL_GRAPHICAL_EDITORS: readonly SectionType[] = [];

/** The types that have a canvas at all; a type outside this list never opens one, whatever the list names. */
const CANVAS_TYPES: readonly SectionType[] = ['hero', 'video', 'map', 'article'];

/** Whether the journal edits a section of `type` on the graphical canvas (the form otherwise). */
export function opensJournalCanvas(type: SectionType, enabled: readonly SectionType[] = JOURNAL_GRAPHICAL_EDITORS): boolean {
  return CANVAS_TYPES.includes(type) && enabled.includes(type);
}

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Maps the image references of a section's properties; a reference without `label` is left alone. */
function mapImages(section: SectionModel, change: (image: ImageConfig) => ImageConfig): SectionModel {
  const one = (value: unknown): unknown => (isRec(value) && typeof value['label'] === 'string' && value['label'] !== '' ? change(value as unknown as ImageConfig) : value);
  const list = (value: unknown): unknown => (Array.isArray(value) ? value.map(one) : value);
  const block = (value: unknown): unknown => {
    if (!isRec(value)) return value;
    const next: Rec = { ...value };
    if ('image' in next) next['image'] = one(next['image']);
    if ('images' in next) next['images'] = list(next['images']);
    if ('before' in next) next['before'] = one(next['before']);
    if ('after' in next) next['after'] = one(next['after']);
    if (Array.isArray(next['columns'])) {
      next['columns'] = next['columns'].map((column) => (isRec(column) && Array.isArray(column['blocks']) ? { ...column, blocks: column['blocks'].map(block) } : column));
    }
    return next;
  };
  const properties = { ...((section.properties ?? {}) as unknown as Rec) };
  if ('hero' in properties) properties['hero'] = one(properties['hero']);
  if ('images' in properties) properties['images'] = list(properties['images']);
  if ('clips' in properties) properties['clips'] = list(properties['clips']);
  if (Array.isArray(properties['blocks'])) properties['blocks'] = properties['blocks'].map(block);
  return { ...section, properties } as unknown as SectionModel;
}

/**
 * The section with the displayable url of every image reference that names a journal image (`label`): the hero cover,
 * `images`, `clips` and the images of `blocks`. The canvas draws these urls; they are never stored. Does not mutate.
 */
export function withDisplayUrls<T extends SectionModel>(section: T, urlOf: (image: ImageConfig) => string): T {
  return mapImages(section, (image) => ({ ...image, url: urlOf(image) })) as T;
}

/** Undoes `withDisplayUrls`: `url` back to '' in the same places. Does not mutate. */
export function withoutDisplayUrls<T extends SectionModel>(section: T): T {
  return mapImages(section, (image) => ({ ...image, url: '' })) as T;
}

/** A `data:image/svg+xml` frame (4:3) showing `text`, for a photo that is not on this device yet. */
export function missingPhotoUrl(text: string): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600">' +
    '<rect width="800" height="600" fill="#e9e9ee"/>' +
    '<text x="400" y="300" font-family="sans-serif" font-size="28" fill="#6b6b76" text-anchor="middle" dominant-baseline="middle">' +
    `${escaped}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * What the journal takes from a section its editor returned. The journal's change record carries `title`, the text
 * (`content.htmlContent`), `feedback` and the properties of `journalModeSectionFields(type)`; those come from `edited`.
 * Everything else (`subTitle`, `roleNeeded`, `tags`, other properties, …) comes from `opened`. Never `blocks`, never a
 * filled image `url` (a url is bound to one device).
 */
export function journalSectionResult(opened: SectionModel, edited: SectionModel): SectionModel {
  const editable = journalModeSectionFields(opened.type);
  const editedProperties = (edited.properties ?? {}) as unknown as Rec;
  const properties: Rec = { ...((opened.properties ?? {}) as unknown as Rec) };
  delete properties['blocks'];
  for (const key of editable) {
    if (key in editedProperties && editedProperties[key] !== undefined) properties[key] = editedProperties[key];
    else delete properties[key];
  }
  const result: SectionModel = {
    ...opened,
    title: edited.title,
    content: { ...opened.content, htmlContent: edited.content?.htmlContent ?? opened.content?.htmlContent ?? '' },
    properties,
  } as unknown as SectionModel;
  if (edited.feedback !== undefined) result.feedback = edited.feedback;
  else delete result.feedback;
  return withoutDisplayUrls(result);
}

/** A map's zoom as the journal stores it: a whole level within the range the validation allows. */
export function journalMapZoom(zoom: number): number {
  return Math.min(JOURNAL_MAP_ZOOM_MAX, Math.max(JOURNAL_MAP_ZOOM_MIN, Math.round(zoom)));
}

/** The map settings after the user zoomed the canvas to `gesture`; the same object without a gesture or without a change. */
export function withMapZoom(config: MapConfig, gesture: number | undefined): MapConfig {
  if (gesture === undefined) return config;
  const zoom = journalMapZoom(gesture);
  return zoom === config.zoom ? config : { ...config, zoom };
}

/**
 * What the canvas of a journal map draws: the footprint's map data with zoom, layer and route of the settings being
 * edited, as the story page does it. A layer this device does not have is drawn as `fallbackBaseId`; the setting stays.
 * `zoom` is undefined while its field holds no number. Generic, because pins and layers are types of `shared/ui`.
 */
export function journalMapView<Pin, Layer extends { id: string }>(
  config: MapConfig,
  context: { center?: [number, number]; pins: Pin[]; route: [number, number][]; baseLayers: Layer[]; fallbackBaseId?: string },
): { center?: [number, number]; zoom?: number; pins: Pin[]; route: [number, number][]; baseLayers: Layer[]; selectedBaseId?: string } {
  const offered = context.baseLayers.some((layer) => layer.id === config.layer);
  return {
    center: context.center,
    zoom: Number.isFinite(config.zoom) ? journalMapZoom(config.zoom) : undefined,
    pins: context.pins,
    route: config.showRoute ? context.route : [],
    baseLayers: context.baseLayers,
    selectedBaseId: offered ? config.layer : context.fallbackBaseId,
  };
}

const clipsOf = (section: SectionModel): ImageConfig[] => ((section.properties ?? {}) as { clips?: ImageConfig[] }).clips ?? [];

/**
 * The video section with other clips; the same object when they are equal. Only `clips` changes: no link or format is
 * added, as the journal does not store them.
 */
export function withVideoClips<T extends SectionModel>(section: T, clips: ImageConfig[]): T {
  if (isSameValue(clips, clipsOf(section))) return section;
  return { ...section, properties: { ...section.properties, clips } } as T;
}

/**
 * The errors of `videoSectionValidations` as the journal's editor shows them: none about the link, which the journal
 * does not have; a section without clips asks for one at `clips` instead. Display only: what can be saved stays as the suite says.
 */
export function journalVideoErrors(errors: SectionErrors, section: SectionModel): SectionErrors {
  const shown = Object.fromEntries(Object.entries(errors).filter(([field]) => field !== 'url'));
  return clipsOf(section).length > 0 ? shown : { ...shown, clips: ['@cms/section/feature.validation.clipsRequired'] };
}
