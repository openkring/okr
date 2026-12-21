import { describe, expect, it } from 'vitest';

import { DocumentModel } from '@okr/shared-models';

import { OfflineIndex, emptyOfflineIndex } from './offline-folder.util';
import { OfflineSyncInput, planOfflineSync, removeOfflineFolder } from './offline-sync.util';

const NOW = '2026-12-21T10:00:00.000Z';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function input(over: Partial<OfflineSyncInput> = {}): OfflineSyncInput {
  return {
    index: emptyOfflineIndex(), folderKey: 'f', folderKeys: ['f'], folderExists: true,
    documents: [], fromServer: true, now: NOW, ...over,
  };
}

function pdfIn(key: string, folder: string, size = 10): DocumentModel {
  return Object.assign(new DocumentModel('scs'), {
    okey: key, mimeType: 'application/pdf', fullPath: `docs/${key}.pdf`, size, hash: `h-${key}`,
    folderKeys: [folder],
  });
}
function pdf(key: string, size = 10): DocumentModel { return pdfIn(key, 'f', size); }

function docxWithPdf(key: string): DocumentModel {
  return Object.assign(new DocumentModel('scs'), {
    okey: key, mimeType: DOCX, fullPath: `docs/${key}.docx`, size: 100, hash: `h-${key}`, folderKeys: ['f'],
    renderings: [{ format: 'pdf', fullPath: `docs/renderings/${key}.pdf`, mimeType: 'application/pdf', size: 7, generator: 'x' }],
  });
}

function withStored(key: string, opts: { storedFormat?: '' | 'pdf'; alsoIn?: string } = {}): OfflineIndex {
  const index = emptyOfflineIndex();
  const folder = (docs: string[]) => ({ name: 'F', parents: [], pinnedAt: 'p', syncedAt: 's', subfolders: [], documents: docs });
  index.folders['f'] = folder([key]);
  if (opts.alsoIn) index.folders[opts.alsoIn] = folder([key]);
  index.documents[key] = {
    model: { okey: key } as never, storedFormat: opts.storedFormat ?? '', file: `${key}.pdf`,
    bytes: 10, hash: `h-${key}#orig`, storedAt: 's',
  };
  return index;
}

const twoFoldersSharingA: OfflineIndex = (() => {
  const index = withStored('a', { alsoIn: 'g' });
  index.folders['f'].documents = ['a', 'b'];
  index.documents['b'] = { ...index.documents['a'], file: 'b.pdf', hash: 'h-b#orig' };
  return index;
})();

describe('planOfflineSync', () => {
  it('downloads new documents smallest first', () => {
    const plan = planOfflineSync(input({ documents: [pdf('a', 30), pdf('b', 10)] }));
    expect(plan.download.map(t => t.docKey)).toEqual(['b', 'a']);
  });
  it('skips stored documents with the same hash', () =>
    expect(planOfflineSync(input({ index: withStored('a'), documents: [pdf('a', 30)] })).download).toEqual([]));
  it('downloads a document whose hash changed', () => {
    const doc = pdf('a', 30);
    doc.hash = 'new';
    expect(planOfflineSync(input({ index: withStored('a'), documents: [doc] })).download).toHaveLength(1);
  });
  it('replaces when the stored format changes', () => {
    const plan = planOfflineSync(input({ index: withStored('d', { storedFormat: '' }), documents: [docxWithPdf('d')] }));
    expect(plan.download[0]).toMatchObject({ docKey: 'd', format: 'pdf' });
  });
  it('includes documents of sub-folders', () =>
    expect(planOfflineSync(input({ folderKeys: ['f', 'g'], documents: [pdfIn('a', 'g')] })).download).toHaveLength(1));
  it('ignores documents outside the folder set', () => {
    const plan = planOfflineSync(input({ documents: [pdfIn('a', 'x')] }));
    expect(plan.download).toEqual([]);
    expect(plan.documents).toEqual({});
  });
  it('builds the folder entry and fresh models', () => {
    const plan = planOfflineSync(input({ folderKeys: ['f', 'g'], documents: [pdfIn('a', 'g')] }));
    expect(plan.folder).toEqual({
      name: '', parents: [], pinnedAt: NOW, syncedAt: NOW, subfolders: ['g'], documents: ['a'],
    });
    expect(plan.documents['a'].okey).toBe('a');
  });
  it('carries name, parents and pinnedAt of an existing entry', () => {
    const index = withStored('a');
    index.folders['f'] = { ...index.folders['f'], name: 'Mine', parents: ['p'], pinnedAt: 'old' };
    const plan = planOfflineSync(input({ index, documents: [pdf('a')] }));
    expect(plan.folder).toMatchObject({ name: 'Mine', parents: ['p'], pinnedAt: 'old', syncedAt: NOW });
  });
  it('removes documents gone from the folder on a server answer', () =>
    expect(planOfflineSync(input({ index: withStored('a'), documents: [], fromServer: true })).remove).toEqual(['a']));
  it('never removes on a cache answer', () => {
    const plan = planOfflineSync(input({ index: withStored('a'), documents: [], fromServer: false, folderExists: false }));
    expect(plan.remove).toEqual([]);
    expect(plan.folder?.documents).toContain('a');
  });
  it('keeps previous documents and adds new ones on a cache answer', () => {
    const plan = planOfflineSync(input({ index: withStored('a'), documents: [pdf('b')], fromServer: false }));
    expect(plan.folder?.documents.sort()).toEqual(['a', 'b']);
    expect(plan.remove).toEqual([]);
  });
  it('keeps a file another folder references', () =>
    expect(planOfflineSync(input({ index: withStored('a', { alsoIn: 'other' }), documents: [], fromServer: true })).remove).toEqual([]));
  it('reports a deleted folder only on a server answer', () =>
    expect(planOfflineSync(input({ index: withStored('a'), folderExists: false, fromServer: true })).folder).toBeUndefined());
  it('removes the files of a deleted folder on a server answer', () =>
    expect(planOfflineSync(input({ index: withStored('a'), folderExists: false, fromServer: true })).remove).toEqual(['a']));
});

describe('removeOfflineFolder', () => {
  it('unpinning frees only unshared files', () =>
    expect(removeOfflineFolder(twoFoldersSharingA, 'f').remove).toEqual(['b']));
  it('drops the folder and freed documents from the index, without mutating', () => {
    const { index } = removeOfflineFolder(twoFoldersSharingA, 'f');
    expect(Object.keys(index.folders)).toEqual(['g']);
    expect(Object.keys(index.documents)).toEqual(['a']);
    expect(Object.keys(twoFoldersSharingA.folders)).toContain('f');
  });
});
