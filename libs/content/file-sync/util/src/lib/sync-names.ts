import { DocumentModel, FolderModel } from '@okr/shared-models';
import { fileName } from '@okr/shared-util-core';

import { NameAssignment } from './sync.types';

const EMPTY_NAME = 'Ohne Namen';

const MAX_NAME_BYTES = 255;

/** NFC + lower case: the key under which macOS (APFS, case-insensitive) sees two names as equal. */
function nameKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Cuts `name` to at most `max` UTF-8 bytes, keeping the extension and never splitting a character. */
function capBytes(name: string, max: number): string {
  const bytes = utf8Bytes;
  if (bytes(name) <= max) return name;
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 && bytes(name.substring(dot)) < max ? name.substring(dot) : '';
  let base = extension ? name.substring(0, dot) : name;
  while (base.length > 0 && bytes(base) + bytes(extension) > max) base = Array.from(base).slice(0, -1).join('');
  return base + extension;
}

/**
 * Makes a display name usable as ONE path segment below the sync root. `/`, `:` and `\` become `-`,
 * control characters are dropped, a leading `.` becomes `_` (no hidden files), trailing dots and
 * spaces go, the result is NFC and at most 255 UTF-8 bytes (extension kept). A name that is empty or
 * only dots (`.`, `..`) becomes `Ohne Namen`, so a path can never leave `<root>/<tenantId>`.
 */
export function toLocalName(display: string): string {
  // eslint-disable-next-line no-control-regex
  let name = (display ?? '').replace(/[\u0000-\u001F\u007F]/g, '').replace(/[/:\\]/g, '-').normalize('NFC').trim();
  name = name.replace(/[. ]+$/, '');
  if (!name || /^\.+$/.test(name)) return EMPTY_NAME;
  if (name.startsWith('.')) name = '_' + name.substring(1);
  return capBytes(name, MAX_NAME_BYTES).replace(/[. ]+$/, '') || EMPTY_NAME;
}

/**
 * The name the file browser shows for a document: its title (with the original file's extension
 * appended when the title lacks it), else the storage file name.
 */
export function displayName(doc: DocumentModel): string {
  const original = fileName(doc.fullPath ?? '');
  const title = (doc.title ?? '').trim();
  if (!title) return original;
  const dot = original.lastIndexOf('.');
  const extension = dot > 0 ? original.substring(dot) : '';
  return extension && !title.toLowerCase().endsWith(extension.toLowerCase()) ? title + extension : title;
}

/** The name the file browser shows for a folder. */
export function folderDisplayName(folder: FolderModel): string {
  return folder.title || folder.name;
}

/** One item that needs a unique name within its folder. */
export interface NameItem {
  okey: string;
  folderKey: string;
  /** The wanted local name (already passed through `toLocalName`). */
  name: string;
  kind: 'folder' | 'file';
  /** Tie-break for suffixes: older first (`dateOfDocCreation`); `''` for folders. */
  created: string;
}

/**
 * `Protokoll.pdf` + 2 → `Protokoll (2).pdf`; a folder gets the suffix at the end. The base name is
 * cut so that the result stays within 255 UTF-8 bytes.
 */
function withSuffix(item: NameItem, n: number): string {
  if (n === 1) return item.name;
  const dot = item.kind === 'file' ? item.name.lastIndexOf('.') : -1;
  const extension = dot > 0 ? item.name.substring(dot) : '';
  let base = dot > 0 ? item.name.substring(0, dot) : item.name;
  const tail = ` (${n})${extension}`;
  while (base.length > 0 && utf8Bytes(base) + utf8Bytes(tail) > MAX_NAME_BYTES) base = Array.from(base).slice(0, -1).join('');
  return base + tail;
}

/**
 * Gives every item of ONE folder a unique name (case-insensitive, as on macOS). A previous
 * assignment is kept while it is still unique and still a suffix variant of the wanted name, so
 * `Protokoll (2).pdf` does not turn into `Protokoll.pdf` when its sibling goes away. The others
 * get the plain name or ` (2)`, ` (3)` … ordered by `created`, then `okey`.
 */
export function assignNames(items: NameItem[], previous: NameAssignment[]): NameAssignment[] {
  const sorted = [...items].sort((a, b) => a.created.localeCompare(b.created) || Number(a.kind === 'file') - Number(b.kind === 'file') || a.okey.localeCompare(b.okey));
  const prev = new Map(previous.map(p => [`${p.folderKey}\u0000${p.okey}`, p.name]));
  const taken = new Set<string>();
  const result = new Map<NameItem, string>();
  const claim = (item: NameItem, name: string): void => {
    taken.add(nameKey(name));
    result.set(item, name);
  };
  for (const item of sorted) {
    const kept = prev.get(`${item.folderKey}\u0000${item.okey}`);
    if (kept === undefined || taken.has(nameKey(kept))) continue;
    if (nameKey(kept) === nameKey(item.name) || nameKey(withoutSuffix(kept, item.kind)) === nameKey(item.name)) claim(item, kept);
  }
  for (const item of sorted) {
    if (result.has(item)) continue;
    let n = 1;
    while (taken.has(nameKey(withSuffix(item, n)))) n++;
    claim(item, withSuffix(item, n));
  }
  return items.map(item => ({ okey: item.okey, folderKey: item.folderKey, name: result.get(item) as string }));
}

/** `Protokoll (2).pdf` → `Protokoll.pdf` (the inverse of `withSuffix`). */
function withoutSuffix(name: string, kind: 'folder' | 'file'): string {
  const dot = kind === 'file' ? name.lastIndexOf('.') : -1;
  const base = dot > 0 ? name.substring(0, dot) : name;
  const extension = dot > 0 ? name.substring(dot) : '';
  return base.replace(/ \(\d+\)$/, '') + extension;
}
