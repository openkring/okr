import { fileName } from '@okr/shared-util-core';

import { MimeClass, parseMimeFilter } from './document.util';
import { ROOT_LIST_ID } from './document-root.util';

/** The columns the file browser sorts by. `type` is the `document_type` category item. */
export type FilesSortField = 'title' | 'type' | 'size' | 'dateOfDocLastUpdate';
const SORT_FIELDS: readonly FilesSortField[] = ['title', 'type', 'size', 'dateOfDocLastUpdate'];

/**
 * One view of the file browser (spec 1.189 §3.3): start folder + preset filters + presentation.
 * Phase 2 carries it in the URL (link view); phase 3 stores it on a `files` section (saved view).
 *
 * Preset filters NARROW: they are applied before the filter bar and never shown in it. What the reader
 * picks in the bar can only narrow further. Upload and move rights are not part of a view — they stay
 * with the folder (`membersMayUpload`) and the roles, so a view can never grant a right.
 */
export interface FilesConfig {
  /** start folder okey, or `root` (`ROOT_LIST_ID`) for the virtual root */
  folder: string;
  /** readers cannot go above `folder`: the breadcrumb starts there */
  lockToFolder: boolean;
  /** also list the files of every folder below the current one */
  recursive: boolean;
  /** `document_type` items; [] = all */
  types: string[];
  /** comma-separated tags; a file matches if it has ANY of them (owner decision Q4); '' = all */
  tags: string;
  /** glob on the file name or title, case-insensitive (`Protokoll*`, `*.pdf`); '' = all */
  namePattern: string;
  /** coarse file classes; [] = all */
  mime: MimeClass[];
  view: 'list' | 'grid';
  sort: FilesSortField;
  sortAsc: boolean;
  /** readers may refine the view in the filter bar */
  showFilterBar: boolean;
}

export const FILES_CONFIG_DEFAULTS: Readonly<FilesConfig> = {
  folder: ROOT_LIST_ID,
  lockToFolder: false,
  recursive: false,
  types: [],
  tags: '',
  namePattern: '',
  mime: [],
  view: 'list',
  sort: 'title',
  sortAsc: true,
  showFilterBar: true,
};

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
    namePattern: (get('name') ?? '').trim(),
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

/**
 * Does a name match the glob? `*` = any run of characters, `?` = one character, case-insensitive,
 * whole name. A pattern without wildcards matches as a substring, the way a search box behaves.
 * An empty pattern matches everything.
 */
export function matchesNamePattern(name: string | undefined, pattern: string | undefined): boolean {
  const glob = (pattern ?? '').trim();
  if (!glob) return true;
  const value = (name ?? '').toLowerCase();
  if (!/[*?]/.test(glob)) return value.includes(glob.toLowerCase());
  const source = glob.toLowerCase().split('').map(c => c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('');
  return new RegExp(`^${source}$`).test(value);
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
