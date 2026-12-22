import { describe, expect, it } from 'vitest';

import { DocumentModel } from '@okr/shared-models';

import {
  DOCUMENT_BROWSER_EXCLUDED_PATH_SEGMENTS, documentFileIconName, documentLabel, groupByFolder, isBrowsableDocument,
} from './document-browser.util';

function doc(patch: Partial<DocumentModel>): DocumentModel {
  return Object.assign(new DocumentModel('scs'), { mimeType: 'application/pdf', fullPath: 'tenant/scs/folder/f1/a.pdf' }, patch);
}

describe('isBrowsableDocument', () => {
  it('accepts a plain content document', () => expect(isBrowsableDocument(doc({}))).toBe(true));
  it('accepts an image', () => expect(isBrowsableDocument(doc({ mimeType: 'image/jpeg' }))).toBe(true));
  it('excludes archived', () => expect(isBrowsableDocument(doc({ isArchived: true }))).toBe(false));
  it.each(['accounting', 'finance', 'hr', 'legal', 'corr', 'Finance'])('excludes the private type %s', (type) =>
    expect(isBrowsableDocument(doc({ type }))).toBe(false));
  it.each([
    'tenant/scs/ocr/expense/e1/receipt.jpg',
    'tenant/scs/rag/statuten.pdf',
    'tenant/scs/vault/v1/f1',
    'tenant/scs/private/finance/invoices/i1.pdf',
    'tenant/scs/finance/bill/b1/scan.pdf',
    'tenant/scs/contracts/c1/d1.pdf',
    'tenant/scs/file-transfer/t1/a.zip',
  ])('excludes a file under a non-content path: %s', (fullPath) =>
    expect(isBrowsableDocument(doc({ fullPath }))).toBe(false));
  it('does not mistake a file name for a path segment', () =>
    expect(isBrowsableDocument(doc({ fullPath: 'tenant/scs/folder/f1/ocr-notes.pdf' }))).toBe(true));
  it('excludes avatars', () =>
    expect(isBrowsableDocument(doc({ fullPath: 'tenant/scs/person/k/avatar/a.jpg', mimeType: 'image/jpeg' }))).toBe(false));
  it('excludes a private-bucket video (no mp4 rendering)', () =>
    expect(isBrowsableDocument(doc({ mimeType: 'video/mp4', renderings: [] }))).toBe(false));
  it('keeps a legacy public video that carries its mp4 rendering', () =>
    expect(isBrowsableDocument(doc({
      mimeType: 'video/quicktime',
      renderings: [{ format: 'mp4', fullPath: 'x.mp4', mimeType: 'video/mp4', size: 1, generator: 'ffmpeg' }],
    }))).toBe(true));
  it('names its path deny-list', () =>
    expect([...DOCUMENT_BROWSER_EXCLUDED_PATH_SEGMENTS].sort()).toEqual(
      ['contracts', 'file-transfer', 'finance', 'ocr', 'private', 'rag', 'vault']));
});

describe('groupByFolder', () => {
  const names = new Map([['f1', 'Vorstand'], ['f2', 'Anlässe']]);

  it('groups by folder name, sorted, with unfiled documents last', () => {
    const groups = groupByFolder([
      doc({ okey: 'a', title: 'A', folderKeys: ['f1'] }),
      doc({ okey: 'b', title: 'B', folderKeys: [] }),
      doc({ okey: 'c', title: 'C', folderKeys: ['f2'] }),
    ], names);
    expect(groups.map((g) => [g.folderKey, g.name, g.documents.map((d) => d.okey)])).toEqual([
      ['f2', 'Anlässe', ['c']],
      ['f1', 'Vorstand', ['a']],
      ['', '', ['b']],
    ]);
  });

  it('lists a document in every folder it belongs to', () => {
    const groups = groupByFolder([doc({ okey: 'a', folderKeys: ['f1', 'f2'] })], names);
    expect(groups.map((g) => g.folderKey)).toEqual(['f2', 'f1']);
  });

  it('treats a document whose folders are all unknown as unfiled', () => {
    const groups = groupByFolder([doc({ okey: 'a', folderKeys: ['gone'] })], names);
    expect(groups).toEqual([{ folderKey: '', name: '', documents: [expect.objectContaining({ okey: 'a' })] }]);
  });

  it('sorts the documents of a folder naturally by label', () => {
    const groups = groupByFolder([
      doc({ okey: 'x', title: 'Protokoll 10', folderKeys: ['f1'] }),
      doc({ okey: 'y', title: 'protokoll 2', folderKeys: ['f1'] }),
    ], names);
    expect(groups[0].documents.map((d) => d.okey)).toEqual(['y', 'x']);
  });
});

describe('documentLabel / documentFileIconName', () => {
  it('prefers the title', () => expect(documentLabel(doc({ title: 'Statuten' }))).toBe('Statuten'));
  it('falls back to the file name', () => expect(documentLabel(doc({ title: '' }))).toBe('a.pdf'));
  it('names the image icon for images', () => expect(documentFileIconName('image/png')).toBe('image'));
  it('names the file icon when the type is unknown', () => expect(documentFileIconName('')).toBe('file'));
  it('names the pdf icon', () => expect(documentFileIconName('application/pdf')).toBe('pdf'));
});
