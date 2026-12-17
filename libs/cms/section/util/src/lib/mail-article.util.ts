import {
  ARTICLE_SECTION_SHAPE, isPublicArticleRole, articleBlocksOf, articleCover, blocksFromClassic, withClassicFields, type ArticleColumn,
  type ArticleLike, type ArticleSection, type ColumnContentBlock, type ImageConfig, type MailBlock, type SectionModel, type UserModel,
} from '@okr/shared-models';
import { belongsToTenant, hasRole, isImageRef, isMailPictureSource, shortenText } from '@okr/shared-util-core';

import { hasImageUrl, isObject, type Loose } from './article-block.util';
import { findBlock, type NewId } from './article-editor.util';
import { ARTICLE_BLOCKS_MAX } from './article-blocks.validations';
import { escapeHtml, germanHtml, headerHtml, linkedImage, mailBlockOf, objectOf, showsSomething, str, textBlock } from './mail-block-parts';

/**
 * The article of a Versand mail, and what articles give to one («Artikel einfügen», spec 1.176 §8.3). All functions are pure, never
 * mutate their input and never throw on malformed stored data.
 */

/** The one section of a mail page: only blocks, never the old fields, which an older server would send instead. */
export function mailArticle(tenantId: string, blocks: MailBlock[]): ArticleSection {
  const shape = Object.entries(ARTICLE_SECTION_SHAPE).filter(([field]) => field !== 'content');
  return { ...Object.fromEntries(shape), tenants: [tenantId], properties: { blocks } } as unknown as ArticleSection;
}

// ------------------------------------------------------- inserting -------------------------------------------------------

/** The whole article: its title (with subtitle and intro) as a text, then its blocks (see `mailBlockOf`). `replace`: placeholders such as @APPNAME@. */
export function mailBlocksFromArticle(section: ArticleSection, replace: (html: string) => string, newId: NewId): MailBlock[] {
  if (!isObject(section)) return [];
  const article: Loose = section;
  const header = headerHtml(article);
  const blocks = articleBlocksOf(article) ?? classicBlocks(article);
  return [
    ...(header ? [textBlock(newId(), replace(header))] : []),
    ...blocks.map((block) => mailBlockOf(block as unknown as Loose, replace, newId)),
  ];
}

/** The blocks of an article with the old fields, without those that show nothing there: pictures without address, an empty text or button. */
function classicBlocks(article: Loose): Loose[] {
  const properties = objectOf(article['properties']);
  const images = Array.isArray(properties['images']) ? properties['images'].filter(hasImageUrl) : [];
  const blocks = blocksFromClassic({ ...article, properties: { ...properties, images } } as ArticleLike).blocks as unknown as Loose[];
  return blocks.filter((block) => {
    const cta = objectOf(block['cta']);
    if (block['type'] === 'button') return str(cta['label']) !== '' || str(cta['url']) !== '';
    return block['type'] !== 'text' || showsSomething(germanHtml(block));
  });
}

/** The article as a teaser that leads to `url`: cover, title and the excerpt of the news list, «Weiterlesen». */
export function teaserBlocks(section: ArticleSection, url: string, labels: { more: string }, newId: NewId): MailBlock[] {
  const article: Loose = objectOf(section);
  const cover = articleCover(article);
  const title = str(article['title']);
  const html: unknown = objectOf(withClassicFields(article)['content'])['htmlContent'];
  // as in the news list the result is html: only its tags were removed
  const excerpt = showsSomething(html) ? shortenText(html as string, 30, true) : '';
  const text = (title ? `<h2>${escapeHtml(title)}</h2>` : '') + (excerpt ? `<p>${excerpt}</p>` : '');
  const blocks: MailBlock[] = [];
  if (cover && hasImageUrl(cover)) blocks.push({ id: newId(), type: 'image', ...linkedImage(cover, url) });
  if (text) blocks.push(textBlock(newId(), text));
  blocks.push({ id: newId(), type: 'button', cta: { label: labels.more, url, style: 'primary' } });
  return blocks;
}

/** The images of image, gallery and column blocks, at any depth, in order. */
function mailImagesOf(blocks: (MailBlock | ColumnContentBlock)[]): ImageConfig[] {
  return (Array.isArray(blocks) ? blocks : []).flatMap((block): ImageConfig[] => {
    if (typeof block !== 'object' || block === null) return [];
    switch (block.type) {
      case 'image': return [block.image];
      case 'gallery': return Array.isArray(block.images) ? block.images : [];
      case 'columns': return Array.isArray(block.columns) ? block.columns.flatMap((column: ArticleColumn) => mailImagesOf(Array.isArray(column?.blocks) ? column.blocks : [])) : [];
      default: return [];
    }
  });
}

/** Each image reference (`avatar:…`, `icon:…`, spec 1.200) of the blocks once, in order; plain paths are left out. */
export function mailImageRefs(blocks: MailBlock[]): string[] {
  return [...new Set(mailImagesOf(blocks).map((image) => image?.url).filter((url): url is string => isImageRef(url)))];
}

/** Whether a resolved picture address can go into a mail: one the server sends (`isMailPictureSource`), and no SVG, which Gmail and Outlook do not show. */
function isMailPicture(url: string): boolean {
  return isMailPictureSource(url) && !/\.svg(?:[?#]|$)/i.test(url);
}

/**
 * The blocks with every image reference (`avatar:…`, `icon:…`, spec 1.200) replaced by what `resolve` makes of it: a mail is a snapshot,
 * like the website, and the server sends only addresses it can show. A reference that resolves to none a mail client shows (a bundled
 * icon's `data:` url, an SVG icon, the default icon of an avatar that is not cached) becomes '', so the editor asks for another picture;
 * in a gallery its alt text and label go too, so the entry is blank and the server leaves it out. `resolve` is the app's IMAGE_REF_RESOLVER;
 * pure otherwise, the input is not changed.
 */
export function resolveMailImageRefs(blocks: MailBlock[], resolve: (url: string) => string): MailBlock[] {
  const resolved = (image: ImageConfig, inGallery = false): ImageConfig => {
    if (!isImageRef(image?.url)) return image;
    const url = resolve(image.url);
    if (isMailPicture(url)) return { ...image, url };
    return inGallery ? { ...image, url: '', altText: '', label: '' } : { ...image, url: '' };
  };
  const inBlock = <T extends MailBlock | ColumnContentBlock>(block: T): T => {
    if (typeof block !== 'object' || block === null) return block;
    switch (block.type) {
      case 'image': return { ...block, image: resolved(block.image) };
      case 'gallery': return Array.isArray(block.images) ? { ...block, images: block.images.map((image) => resolved(image, true)) } : block;
      case 'columns': return Array.isArray(block.columns)
        ? { ...block, columns: block.columns.map((column) => ({ ...column, blocks: (Array.isArray(column.blocks) ? column.blocks : []).map(inBlock) })) }
        : block;
      default: return block;
    }
  };
  return (Array.isArray(blocks) ? blocks : []).map(inBlock);
}

/**
 * `resolveMailImageRefs` with a lookup that may wait (the avatar read from the database instead of a possibly cold cache): each reference
 * is looked up once, then resolved as there.
 */
export async function resolveMailImageRefsAwaited(blocks: MailBlock[], lookup: (url: string) => string | Promise<string>): Promise<MailBlock[]> {
  const refs = mailImageRefs(blocks);
  const found = new Map(await Promise.all(refs.map(async (ref) => [ref, await lookup(ref)] as const)));
  return resolveMailImageRefs(blocks, (url) => found.get(url) ?? url);
}

/**
 * The blocks of the mail with `inserted` put in after the selected top-level block (§8.3); a block inside a column counts as its columns block;
 * without a selection, or one that is gone, at the end. `'full'`: the result would have more than ARTICLE_BLOCKS_MAX top-level blocks, nothing is
 * inserted. `lastId`: the block that gets selected (the last inserted one), undefined when nothing was inserted. Pure; the input is not changed.
 */
export function insertArticleBlocks(blocks: MailBlock[], inserted: MailBlock[], afterId: string | undefined): { blocks: MailBlock[]; lastId?: string } | 'full' {
  const top = Array.isArray(blocks) ? blocks : [];
  const add = Array.isArray(inserted) ? inserted : [];
  if (add.length === 0) return { blocks: top };
  if (top.length + add.length > ARTICLE_BLOCKS_MAX) return 'full';
  const found = afterId === undefined ? undefined : findBlock(top, afterId);
  const at = !found ? top.length
    : (found.place.columnsId === undefined ? found.place.index : top.findIndex((block) => isObject(block) && block.id === found.place.columnsId)) + 1;
  return { blocks: [...top.slice(0, at), ...add, ...top.slice(at)], lastId: add[add.length - 1].id };
}

// ------------------------------------------------------- choosing -------------------------------------------------------

/** The articles the user may insert (§8.3): published ones of the tenant that they see in the app, newest first. Journal articles are private. */
export function articlesToInsert(sections: SectionModel[], user: UserModel | undefined, tenantId: string): ArticleSection[] {
  const stored: unknown = sections;
  const articles = (Array.isArray(stored) ? stored : []).filter((section): section is ArticleSection => isObject(section) && section['type'] === 'article'
    && !section['isArchived'] && section['state'] === 'published' && !section['journalKey']
    && belongsToTenant(section as unknown as SectionModel, tenantId) && maySee(section['roleNeeded'], user));
  const date = (section: ArticleSection): string => str(objectOf(section.properties)['datePublished']);
  return articles.sort((a, b) => date(b).localeCompare(date(a)));
}

/** The rule of the section dispatcher. An unknown role throws there; here nobody sees the article. */
function maySee(roleNeeded: unknown, user: UserModel | undefined): boolean {
  try {
    return hasRole(roleNeeded as SectionModel['roleNeeded'], user && { ...user, roles: user.roles ?? {} } as UserModel);
  } catch {
    return false;
  }
}

// ------------------------------------------------------- the page of an article -------------------------------------------------------

// `articleSlug` and `newsArticleUrl` live in shared-models (the Cloud Functions need them); re-exported so no caller changes.
export { articleSlug, newsArticleUrl } from '@okr/shared-models';

/** Whether everybody can read the article without login (published, role none or public): a mail that leaves the app shows it to others than the app's members. */
export function articleIsPublic(section: ArticleSection): boolean {
  return isObject(section) && section['state'] === 'published' && isPublicArticleRole(section['roleNeeded']);
}

/** The articles whose title or subtitle contains every word of `query` (any case); all of them for an empty query. The order is kept. */
export function articlesMatching(articles: ArticleSection[], query: string): ArticleSection[] {
  const words = str(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return articles;
  return articles.filter((article) => {
    const text = `${str(objectOf(article)['title'])} ${str(objectOf(article)['subTitle'])}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
