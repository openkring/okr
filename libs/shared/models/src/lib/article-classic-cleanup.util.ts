import { CLASSIC_ARTICLE_PROPERTIES } from './article-blocks.util';
import { EDITOR_CONFIG_SHAPE } from './section.shapes';

/** What the clean-up did to one stored section; names only, never values. */
export interface ClassicArticleCleanup {
  /** the section without its classic fields; the input itself when there was nothing to do */
  value: unknown;
  /** the fields that were removed or emptied, e.g. 'content', 'properties.images' */
  removed: string[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** whether a stored `content` already is the empty default (and holds nothing else) */
function isEmptyContent(content: unknown): boolean {
  if (!isObject(content)) return false;
  const keys = Object.keys(content);
  return keys.length === Object.keys(EDITOR_CONFIG_SHAPE).length
    && keys.every((key) => content[key] === (EDITOR_CONFIG_SHAPE as unknown as Record<string, unknown>)[key]);
}

/**
 * Step 4 of the article migration (spec 1.173 §11): an article whose content is blocks loses the fields the blocks replaced.
 * Every reader takes those from the blocks (`withClassicFields`), so the stored values are dead data.
 *
 * - `properties`: CLASSIC_ARTICLE_PROPERTIES (`images`, `imageStyle`, `imageLayout`, `slideshow`, `cta`, `contentI18n`) are deleted.
 * - `content` is a field of every section type and shared code may read it: it is set to the empty default (EDITOR_CONFIG_SHAPE)
 *   instead of being deleted, so no text stays behind and nothing that expects the field breaks.
 *
 * Only articles (`type: 'article'`) with a `properties.blocks` list and without `journalKey`: travel-journal articles keep the classic
 * fields for good, and an article without blocks has nothing else to show.
 */
export function stripClassicArticleFields(doc: unknown): ClassicArticleCleanup {
  const none: ClassicArticleCleanup = { value: doc, removed: [] };
  if (!isObject(doc) || doc['type'] !== 'article' || doc['journalKey']) return none;
  const props = doc['properties'];
  if (!isObject(props) || !Array.isArray(props['blocks'])) return none;

  const removed: string[] = [];
  const properties: Record<string, unknown> = { ...props };
  for (const field of CLASSIC_ARTICLE_PROPERTIES) {
    if (field in properties) {
      delete properties[field];
      removed.push(`properties.${field}`);
    }
  }
  const out: Record<string, unknown> = { ...doc };
  if (removed.length > 0) out['properties'] = properties;
  if ('content' in doc && !isEmptyContent(doc['content'])) {
    out['content'] = { ...EDITOR_CONFIG_SHAPE };
    removed.unshift('content');
  }
  return removed.length > 0 ? { value: out, removed } : none;
}
