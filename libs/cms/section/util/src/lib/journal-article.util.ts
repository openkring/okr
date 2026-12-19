import {
  articleBlocksOf, blocksFromClassic, IMAGE_CONFIG_SHAPE, isSameValue, ViewPosition, type ArticleBlock, type ArticleConfig, type ArticleSection,
} from '@okr/shared-models';

import { withoutDisplayUrls } from './journal-editor.util';
import { ARTICLE_IMAGES_SEGMENT_FIELDS, type SectionErrors } from './section-errors';

/**
 * A journal article on the canvas (spec 1.233 §10.1): exactly two parts, the photos on top and the text below. The parts are
 * `properties.blocks` while the editor is open and are never stored: `journalArticleResult` turns them back into the fields.
 * All functions are pure and do not mutate.
 */
export const JOURNAL_PHOTOS_ID = 'journal-photos';
export const JOURNAL_TEXT_ID = 'journal-text';

type JournalPhotos = Pick<ArticleConfig, 'images' | 'imageStyle' | 'imageLayout'>;
const PHOTO_FIELDS = ['images', 'imageStyle', 'imageLayout'] as const;

const htmlOf = (section: ArticleSection): string => {
  const html: unknown = section.content?.htmlContent;
  return typeof html === 'string' ? html : '';
};

/** The html of the text part; undefined when the section is not in parts. Stored `blocks` may be malformed: `articleBlocksOf` skips those entries. */
function partHtml(section: ArticleSection): string | undefined {
  const part = articleBlocksOf(section)?.find((block) => block.id === JOURNAL_TEXT_ID);
  return part?.type === 'text' ? part.html : undefined;
}

const inParts = (section: ArticleSection): ArticleSection => (partHtml(section) === undefined ? journalArticleParts(section) : section);

/** The photos as readers draw them: one is an image, several are a gallery. The journal always shows them on top. */
function photoPart(section: ArticleSection): ArticleBlock {
  const { blocks } = blocksFromClassic({ ...section, content: { ...section.content, position: ViewPosition.Top } });
  const photos = blocks.find((block) => block.type === 'image' || block.type === 'gallery');
  return photos ? { ...photos, id: JOURNAL_PHOTOS_ID } : { id: JOURNAL_PHOTOS_ID, type: 'image', image: { ...IMAGE_CONFIG_SHAPE, url: '' } };
}

/**
 * The opened section with `properties.blocks` = photo part, text part, made from its fields; `blocks` it already has are
 * replaced. Without photos the first part is an image block without an image. For an article that is being edited use the
 * functions below: this one would take the text from the field again.
 */
export function journalArticleParts(section: ArticleSection): ArticleSection {
  const blocks: ArticleBlock[] = [photoPart(section), { id: JOURNAL_TEXT_ID, type: 'text', html: htmlOf(section) }];
  return { ...section, properties: { ...section.properties, blocks } };
}

/**
 * Sets the three photo fields and rebuilds the photo part; the text part stays as typed. A field that is undefined or
 * missing in `photos` is removed. The same object when nothing changes.
 */
export function withJournalPhotos(section: ArticleSection, photos: JournalPhotos): ArticleSection {
  const current = inParts(section);
  if (PHOTO_FIELDS.every((field) => isSameValue(photos[field], current.properties[field]))) return current;
  const properties: ArticleConfig = { ...current.properties, images: photos.images, imageStyle: photos.imageStyle, imageLayout: photos.imageLayout };
  if (photos.imageStyle === undefined) delete properties.imageStyle;
  if (photos.imageLayout === undefined) delete properties.imageLayout;
  const next: ArticleSection = { ...current, properties };
  const part = photoPart(next);
  return { ...next, properties: { ...properties, blocks: current.properties.blocks?.map((block) => (block.id === JOURNAL_PHOTOS_ID ? part : block)) } };
}

/** Changes the text part only; `content` keeps the opened html until `journalArticleResult`. The same object when nothing changes. */
export function withJournalText(section: ArticleSection, html: string): ArticleSection {
  const current = inParts(section);
  if (partHtml(current) === html) return current;
  const blocks = current.properties.blocks?.map((block) => (block.id === JOURNAL_TEXT_ID && block.type === 'text' ? { ...block, html } : block));
  return { ...current, properties: { ...current.properties, blocks } };
}

/**
 * The edited article with its fields and without `blocks`: the text comes from the text part, the photos from the
 * properties (never from the photo part). A text that was not changed gives back the content of `opened` as it was stored.
 */
export function journalArticleResult(opened: ArticleSection, edited: ArticleSection): ArticleSection {
  const properties: ArticleConfig = { ...edited.properties };
  delete properties.blocks;
  const html = partHtml(edited) ?? htmlOf(edited);
  if (html !== htmlOf(opened)) return { ...edited, content: { ...opened.content, htmlContent: html }, properties };
  return { ...edited, ...(opened.content ? { content: opened.content } : {}), properties };
}

/**
 * What the photo panel changed: the fields it does not name keep their stored value (a missing style stays missing), and a
 * filled display url never gets in. The same object when nothing changes.
 */
export function withJournalPhotoChange(section: ArticleSection, change: Partial<JournalPhotos>): ArticleSection {
  const { images, imageStyle, imageLayout } = { ...section.properties, ...change };
  const { properties } = withoutDisplayUrls({ ...section, properties: { images } } as ArticleSection);
  return withJournalPhotos(section, { images: properties.images, imageStyle, imageLayout });
}

/**
 * What the form of the modal gets: the opened section itself as long as nothing is changed (also after undo), so that an
 * article with stored `blocks` or without `properties` offers nothing to save; else `journalArticleResult`.
 */
export function journalArticleValue(opened: ArticleSection, edited: ArticleSection): ArticleSection {
  return isSameValue(edited, journalArticleParts(opened)) ? opened : journalArticleResult(opened, edited);
}

const PHOTO_ERROR_FIELDS = Object.values(ARTICLE_IMAGES_SEGMENT_FIELDS).flat();

/** The errors of the photos, named as the canvas needs them to mark the photo part (`blocks.<id>.<field>`). */
export function journalPhotoErrors(errors: SectionErrors): SectionErrors {
  return Object.fromEntries(Object.entries(errors)
    .filter(([field]) => PHOTO_ERROR_FIELDS.some((name) => (name.endsWith('[') ? field.startsWith(name) : field === name)))
    .map(([field, messages]) => [`blocks.${JOURNAL_PHOTOS_ID}.${field}`, messages]));
}

/** `section` with the very blocks of `before` that are equal: a photo part made anew is not drawn anew with each letter typed. */
export function withSameBlocks(before: ArticleSection | undefined, section: ArticleSection): ArticleSection {
  const known = before?.properties.blocks;
  if (!known) return section;
  const blocks = section.properties.blocks?.map((block, i) => (isSameValue(block, known[i]) ? known[i] : block));
  return { ...section, properties: { ...section.properties, blocks } };
}
