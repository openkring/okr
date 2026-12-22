import { describe, expect, it, vi } from 'vitest';

import { DocumentModel } from '@okr/shared-models';

// the store's Angular/Firebase dependencies are irrelevant to the pure helpers
vi.mock('@okr/shared-feature', () => ({ AppStore: class {} }));
vi.mock('@okr/content-document-data-access', () => ({ DocumentService: class {} }));
vi.mock('@okr/content-folder-data-access', () => ({ FolderService: class {} }));

import { browsableDocuments, resolveCheckedDocuments, toggleChecked } from './document-browser.store';

const doc = (okey: string, patch: Partial<DocumentModel> = {}): DocumentModel =>
  ({
    okey, fullPath: `tenant/t/folder/f1/${okey}.pdf`, mimeType: 'application/pdf', title: okey, type: 'doc',
    isArchived: false, folderKeys: [], renderings: [], ...patch,
  }) as unknown as DocumentModel;

describe('browsableDocuments', () => {
  const docs = [
    doc('keep'),
    doc('ocr', { fullPath: 'tenant/x/ocr/expense/e1/receipt.jpg', mimeType: 'image/jpeg' }),
    doc('archived', { isArchived: true }),
    doc('statuten', { title: 'Statuten 2026' }),
  ];

  it('drops ocr files and archived documents', () =>
    expect(browsableDocuments(docs, '', new Map()).map((d) => d.okey)).toEqual(['keep', 'statuten']));

  it('applies the search', () =>
    expect(browsableDocuments(docs, 'statuten', new Map()).map((d) => d.okey)).toEqual(['statuten']));
});

describe('toggleChecked', () => {
  it('adds and removes a key', () => {
    expect(toggleChecked([], 'a')).toEqual(['a']);
    expect(toggleChecked(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('caps the selection at max', () => {
    expect(toggleChecked(['a', 'b'], 'c', 2)).toEqual(['a', 'b']);
    expect(toggleChecked(['a'], 'c', 2)).toEqual(['a', 'c']);
  });

  it('still unchecks when the cap is reached', () =>
    expect(toggleChecked(['a', 'b'], 'b', 2)).toEqual(['a']));
});

describe('resolveCheckedDocuments', () => {
  const docs = [doc('a'), doc('b'), doc('c')];

  it('returns the checked documents in pick order and skips unknown keys', () =>
    expect(resolveCheckedDocuments(['c', 'x', 'a'], docs).map((d) => d.okey)).toEqual(['c', 'a']));
});
