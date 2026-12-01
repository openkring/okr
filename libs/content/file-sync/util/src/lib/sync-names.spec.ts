import { describe, expect, it } from 'vitest';
import { DocumentModel, FolderModel } from '@okr/shared-models';

import { NameItem, assignNames, displayName, folderDisplayName, toLocalName } from './sync-names';

function doc(fullPath: string, title = ''): DocumentModel {
  const d = new DocumentModel('scs');
  d.fullPath = fullPath;
  d.title = title;
  return d;
}

describe('toLocalName', () => {
  it('replaces / and : with -', () => expect(toLocalName('a/b:c')).toBe('a-b-c'));
  it('trims', () => expect(toLocalName('  x  ')).toBe('x'));
  it('maps an empty name to Ohne Namen', () => {
    expect(toLocalName('')).toBe('Ohne Namen');
    expect(toLocalName('  ')).toBe('Ohne Namen');
  });
});

describe('displayName', () => {
  it('uses the storage file name without a title', () => expect(displayName(doc('t/doc/abc-123.pdf'))).toBe('abc-123.pdf'));
  it('appends the original extension to a title without it', () => expect(displayName(doc('t/doc/abc.pdf', 'Protokoll'))).toBe('Protokoll.pdf'));
  it('keeps a title that already ends with the extension', () => expect(displayName(doc('t/doc/abc.pdf', 'Protokoll.PDF'))).toBe('Protokoll.PDF'));
  it('keeps a title as is when the file has no extension', () => expect(displayName(doc('t/doc/abc', 'Protokoll'))).toBe('Protokoll'));
});

describe('folderDisplayName', () => {
  it('prefers the title over the name', () => {
    const f = new FolderModel('scs');
    f.name = 'name';
    expect(folderDisplayName(f)).toBe('name');
    f.title = 'Titel';
    expect(folderDisplayName(f)).toBe('Titel');
  });
});

describe('assignNames', () => {
  const item = (okey: string, name: string, created = '', kind: 'file' | 'folder' = 'file'): NameItem => ({ okey, folderKey: 'f', name, kind, created });

  it('suffixes duplicates by creation date, then okey', () => {
    const r = assignNames([item('b', 'Protokoll.pdf', '2026-02'), item('a', 'Protokoll.pdf', '2026-01'), item('c', 'Protokoll.pdf', '2026-01')], []);
    expect(Object.fromEntries(r.map(x => [x.okey, x.name]))).toEqual({ a: 'Protokoll.pdf', c: 'Protokoll (2).pdf', b: 'Protokoll (3).pdf' });
  });

  it('keeps a previous suffix when the sibling is gone', () => {
    const first = assignNames([item('a', 'Protokoll.pdf', '1'), item('b', 'Protokoll.pdf', '2')], []);
    expect(first.find(x => x.okey === 'b')?.name).toBe('Protokoll (2).pdf');
    const second = assignNames([item('b', 'Protokoll.pdf', '2')], first);
    expect(second).toEqual([{ okey: 'b', folderKey: 'f', name: 'Protokoll (2).pdf' }]);
  });

  it('lets a previous name win over a newer item that wants the plain name', () => {
    const r = assignNames([item('new', 'X.pdf', '1'), item('old', 'X.pdf', '2')], [{ okey: 'old', folderKey: 'f', name: 'X.pdf' }]);
    expect(Object.fromEntries(r.map(x => [x.okey, x.name]))).toEqual({ old: 'X.pdf', new: 'X (2).pdf' });
  });

  it('drops a previous name when the wanted name changed', () => {
    const r = assignNames([item('a', 'Neu.pdf')], [{ okey: 'a', folderKey: 'f', name: 'Alt (2).pdf' }]);
    expect(r[0].name).toBe('Neu.pdf');
  });

  it('compares names case-insensitively', () => {
    const r = assignNames([item('a', 'a.pdf', '1'), item('b', 'A.PDF', '2')], []);
    expect(r.map(x => x.name)).toEqual(['a.pdf', 'A (2).PDF']);
  });

  it('suffixes a folder name at the end, also when it contains a dot', () => {
    const r = assignNames([item('a', 'v1.2', '', 'folder'), item('b', 'v1.2', '', 'folder')], []);
    expect(r.map(x => x.name)).toEqual(['v1.2', 'v1.2 (2)']);
  });
});
