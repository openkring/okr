import { describe, expect, it, vi } from 'vitest';

import { matchesAlbumSearch } from '@okr/content-image-picker-util';
import { DocumentModel } from '@okr/shared-models';

// the store's Angular/Firebase dependencies are irrelevant to the pure helper
vi.mock('@okr/shared-feature', () => ({ AppStore: class {} }));
vi.mock('@okr/content-document-data-access', () => ({ DocumentService: class {} }));
vi.mock('@okr/content-folder-data-access', () => ({ FolderService: class {} }));

import { resolveChecked } from './image-album.store';

const doc = (okey: string, path: string): DocumentModel =>
  ({ okey, fullPath: path, mimeType: 'image/jpeg', title: okey, isArchived: false, folderKeys: [] }) as unknown as DocumentModel;

describe('resolveChecked', () => {
  const docs = [doc('a', 'tenant/t/a.jpg'), doc('b', 'tenant/t/b.jpg'), doc('c', 'tenant/t/c.jpg')];

  it('returns the checked images in pick order', () => {
    expect(resolveChecked(['c', 'a'], docs).map((i) => i.documentKey)).toEqual(['c', 'a']);
  });

  it('keeps a checked image that a later search no longer matches', () => {
    const visible = docs.filter((d) => matchesAlbumSearch(d, 'b', new Map()));
    expect(visible.map((d) => d.okey)).toEqual(['b']);
    expect(resolveChecked(['a', 'b'], docs).map((i) => i.documentKey)).toEqual(['a', 'b']);
  });

  it('skips keys of documents that are gone or no album images', () => {
    expect(resolveChecked(['x', 'a'], docs).map((i) => i.documentKey)).toEqual(['a']);
  });
});
