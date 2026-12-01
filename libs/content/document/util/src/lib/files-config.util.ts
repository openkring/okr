import { FILES_CONFIG_SHAPE, FilesConfig, FilesSortField } from '@okr/shared-models';
import { fileName } from '@okr/shared-util-core';

import { parseMimeFilter } from './document.util';
import { ROOT_LIST_ID } from './document-root.util';

/** The model types, re-exported: the file browser's code reads them from here. */
export type { FilesConfig, FilesSortField } from '@okr/shared-models';

const SORT_FIELDS: readonly FilesSortField[] = ['title', 'type', 'size', 'dateOfDocLastUpdate'];

/**
 * The defaults of a view (spec 1.189 §3.3) — the model's `FILES_CONFIG_SHAPE`: the whole tenant
 * (`ROOT_LIST_ID`), as a list, filter bar on. See `FilesConfig` in `@okr/shared-models`.
 */
export const FILES_CONFIG_DEFAULTS: Readonly<FilesConfig> = FILES_CONFIG_SHAPE;

/** The `:listId` route segment of a config's start folder. */
export function filesConfigListId(config: Pick<FilesConfig, 'folder'>): string {
  return config.folder === ROOT_LIST_ID ? ROOT_LIST_ID : `f:${config.folder}`;
}

/** The start folder of a `:listId` segment: `root` or the key of `f:<key>`; undefined for any other list. */
export function folderOfListId(listId: string): string | undefined {
  if (listId === ROOT_LIST_ID) return ROOT_LIST_ID;
  if (listId.startsWith('f:') && listId.length > 2) return listId.substring(2);
  return undefined;
}

const csv = (raw: string | null | undefined): string[] =>
  (raw ?? '').split(',').map(s => s.trim()).filter(s => s.length > 0);

const flag = (raw: string | null | undefined, fallback: boolean): boolean => {
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  return fallback;
};

/**
 * Reads a view from the route: the `:listId` segment and the query params
 * `lock`, `recursive`, `types`, `tags`, `name`, `mime`, `view`, `sort`, `asc`, `filters`.
 * Missing or invalid values fall back to the defaults; `view` is left to the caller when absent
 * (the route's own default applies).
 * @param get reads one query param (`ParamMap.get`)
 */
export function parseFilesConfig(listId: string, get: (name: string) => string | null): FilesConfig {
  const d = FILES_CONFIG_DEFAULTS;
  const view = get('view');
  const sort = get('sort') as FilesSortField | null;
  return {
    folder: folderOfListId(listId) ?? d.folder,
    lockToFolder: flag(get('lock'), d.lockToFolder),
    recursive: flag(get('recursive'), d.recursive),
    types: csv(get('types')),
    tags: csv(get('tags')).join(','),
    namePattern: (get('name') ?? '').trim().slice(0, NAME_PATTERN_MAX_LENGTH),
    mime: parseMimeFilter(get('mime') ?? undefined),
    view: view === 'grid' || view === 'list' ? view : d.view,
    sort: sort && SORT_FIELDS.includes(sort) ? sort : d.sort,
    sortAsc: flag(get('asc'), d.sortAsc),
    showFilterBar: flag(get('filters'), d.showFilterBar),
  };
}

/**
 * The query params of a view — only the values that differ from the defaults, so a link stays short.
 * The start folder is not a param: it is the `:listId` segment (`filesConfigListId`).
 */
export function filesConfigToParams(config: FilesConfig): Record<string, string> {
  const d = FILES_CONFIG_DEFAULTS;
  const params: Record<string, string> = {};
  if (config.lockToFolder !== d.lockToFolder) params['lock'] = config.lockToFolder ? '1' : '0';
  if (config.recursive !== d.recursive) params['recursive'] = config.recursive ? '1' : '0';
  if (config.types.length) params['types'] = config.types.join(',');
  if (csv(config.tags).length) params['tags'] = csv(config.tags).join(',');
  if (config.namePattern.trim()) params['name'] = config.namePattern.trim();
  if (config.mime.length) params['mime'] = config.mime.join(',');
  if (config.view !== d.view) params['view'] = config.view;
  if (config.sort !== d.sort) params['sort'] = config.sort;
  if (config.sortAsc !== d.sortAsc) params['asc'] = config.sortAsc ? '1' : '0';
  if (config.showFilterBar !== d.showFilterBar) params['filters'] = config.showFilterBar ? '1' : '0';
  return params;
}

/**
 * The app-relative link of a view, e.g. `/document/f:vorstand/c-documents?types=protokoll&lock=1`.
 * Parameter values are URL-encoded; the folder key is encoded as one path segment.
 */
export function filesConfigUrl(config: FilesConfig, contextMenuName = 'c-documents'): string {
  const query = new URLSearchParams(filesConfigToParams(config)).toString();
  const path = `/document/${encodeURIComponent(filesConfigListId(config))}/${encodeURIComponent(contextMenuName)}`;
  return query ? `${path}?${query}` : path;
}

/** The longest name pattern a view keeps (as the form enforces); a longer one from a link is cut. */
export const NAME_PATTERN_MAX_LENGTH = 50;

/**
 * Does a name match the glob? `*` = any run of characters, `?` = one character, case-insensitive,
 * whole name. A pattern without wildcards matches as a substring, the way a search box behaves.
 * An empty pattern matches everything.
 *
 * No RegExp: a pattern arrives in a link (`?name=`), and `*a*a*a…` compiled to a regex backtracks
 * badly. This is the classic two-pointer matcher, at most name × pattern steps, on a pattern cut to
 * NAME_PATTERN_MAX_LENGTH.
 */
export function matchesNamePattern(name: string | undefined, pattern: string | undefined): boolean {
  const glob = (pattern ?? '').trim().slice(0, NAME_PATTERN_MAX_LENGTH).toLowerCase();
  if (!glob) return true;
  const value = (name ?? '').toLowerCase();
  if (!glob.includes('*') && !glob.includes('?')) return value.includes(glob);
  let v = 0, g = 0, starG = -1, starV = 0;
  while (v < value.length) {
    if (g < glob.length && (glob[g] === '?' || glob[g] === value[v])) { v++; g++; }
    else if (g < glob.length && glob[g] === '*') { starG = g++; starV = v; }
    else if (starG >= 0) { g = starG + 1; v = ++starV; }
    else return false;
  }
  while (g < glob.length && glob[g] === '*') g++;
  return g === glob.length;
}

/** Does the document's file name OR title match the glob (see `matchesNamePattern`)? */
export function documentMatchesNamePattern(fullPath: string | undefined, title: string | undefined, pattern: string | undefined): boolean {
  return matchesNamePattern(fileName(fullPath ?? ''), pattern) || matchesNamePattern(title, pattern);
}

/**
 * Does a stored tag string (comma-separated chips) contain ANY of the wanted tags? Whole tags,
 * case-insensitive (`vorstand` does not match `vorstandssitzung`). No wanted tag = everything matches.
 */
export function matchesAnyTag(storedTags: string | undefined, wantedTags: string | undefined): boolean {
  const wanted = csv(wantedTags).map(t => t.toLowerCase());
  if (!wanted.length) return true;
  const stored = new Set(csv(storedTags).map(t => t.toLowerCase()));
  return wanted.some(t => stored.has(t));
}

/** Is the document type one of the wanted ones? No wanted type = everything matches. */
export function matchesAnyType(type: string | undefined, wantedTypes: readonly string[]): boolean {
  if (!wantedTypes.length) return true;
  return wantedTypes.includes(type ?? '');
}
