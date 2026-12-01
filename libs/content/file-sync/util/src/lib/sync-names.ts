import { DocumentModel, FolderModel } from '@okr/shared-models';
import { fileName } from '@okr/shared-util-core';

import { NameAssignment } from './sync.types';

const EMPTY_NAME = 'Ohne Namen';

/** Makes a display name usable as one path segment: `/` and `:` become `-`, trimmed, never empty. */
export function toLocalName(display: string): string {
  return (display ?? '').replace(/[/:]/g, '-').trim() || EMPTY_NAME;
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

/** `Protokoll.pdf` + 2 → `Protokoll (2).pdf`; a folder gets the suffix at the end. */
function withSuffix(item: NameItem, n: number): string {
  if (n === 1) return item.name;
  const dot = item.kind === 'file' ? item.name.lastIndexOf('.') : -1;
  return dot > 0 ? `${item.name.substring(0, dot)} (${n})${item.name.substring(dot)}` : `${item.name} (${n})`;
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
    taken.add(name.toLowerCase());
    result.set(item, name);
  };
  for (const item of sorted) {
    const kept = prev.get(`${item.folderKey}\u0000${item.okey}`);
    if (kept === undefined || taken.has(kept.toLowerCase())) continue;
    if (kept === item.name || withoutSuffix(kept, item.kind) === item.name) claim(item, kept);
  }
  for (const item of sorted) {
    if (result.has(item)) continue;
    let n = 1;
    while (taken.has(withSuffix(item, n).toLowerCase())) n++;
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
