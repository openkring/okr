import { describe, expect, it } from 'vitest';

import { DocumentModel, ImageType } from '@okr/shared-models';

import { ALBUM_EXCLUDED_DOCUMENT_TYPES, albumImageConfig, iconImageConfig, isAlbumImage, matchesAlbumSearch, newestFirst, subjectImageConfig } from './album.util';

function doc(patch: Partial<DocumentModel>): DocumentModel {
  return Object.assign(new DocumentModel('scs'), { mimeType: 'image/jpeg', fullPath: 'tenant/scs/pics/a.jpg' }, patch);
}

describe('isAlbumImage', () => {
  it('accepts a plain image', () => expect(isAlbumImage(doc({}))).toBe(true));
  it('excludes avatars', () =>
    expect(isAlbumImage(doc({ fullPath: 'tenant/scs/person/k/avatar/a.jpg' }))).toBe(false));
  it('excludes logo files', () =>
    expect(isAlbumImage(doc({ fullPath: 'logo/icons/x.svg', mimeType: 'image/png' }))).toBe(false));
  it('excludes non-images', () => expect(isAlbumImage(doc({ mimeType: 'application/pdf' }))).toBe(false));
  it('excludes archived', () => expect(isAlbumImage(doc({ isArchived: true }))).toBe(false));
  it.each(['accounting', 'finance', 'hr', 'legal', 'corr'])('excludes a document of the private type %s', (type) =>
    expect(isAlbumImage(doc({ type }))).toBe(false));
  it.each(['info', 'marketing', 'media', 'doc', 'other', undefined])('keeps a content document of type %s', (type) =>
    expect(isAlbumImage(doc({ type: type as string }))).toBe(true));
  it('excludes a deny-listed type whatever its case', () => expect(isAlbumImage(doc({ type: 'Finance' }))).toBe(false));
});

describe('matchesAlbumSearch', () => {
  const folders = new Map([['f1', 'Regatta']]);
  it('matches everything on an empty term', () => expect(matchesAlbumSearch(doc({}), '  ', folders)).toBe(true));
  it('matches the title case-insensitively', () =>
    expect(matchesAlbumSearch(doc({ title: 'Regatta 2026' }), 'regatta', folders)).toBe(true));
  it('matches the file name', () =>
    expect(matchesAlbumSearch(doc({ fullPath: 'x/Steg-Foto.jpg' }), 'steg', folders)).toBe(true));
  it('matches a tag', () => expect(matchesAlbumSearch(doc({ tags: 'sommer,fest' }), 'fest', folders)).toBe(true));
  it('matches a folder name', () =>
    expect(matchesAlbumSearch(doc({ folderKeys: ['f1'] }), 'regatta', folders)).toBe(true));
  it('does not match zurich for Zürich', () =>
    expect(matchesAlbumSearch(doc({ title: 'Zürich' }), 'zurich', folders)).toBe(false));
});

describe('albumImageConfig', () => {
  it('uses title, alt, credit and document key', () => {
    const c = albumImageConfig(doc({ okey: 'd1', title: 'Fest', altText: 'Ein Fest', credit: 'J. Doe' }));
    expect(c).toMatchObject({ url: 'tenant/scs/pics/a.jpg', label: 'Fest', altText: 'Ein Fest', credit: 'J. Doe', documentKey: 'd1', type: ImageType.Image });
  });
  it('falls back to the file name without extension', () => {
    const c = albumImageConfig(doc({ title: '', altText: '' }));
    expect(c.label).toBe('a');
    expect(c.altText).toBe('a');
  });
});

describe('subjectImageConfig / iconImageConfig', () => {
  it('builds an avatar reference', () => {
    const c = subjectImageConfig('person', 'k', 'Ann Muster');
    expect(c.url).toBe('avatar:person.k');
    expect(c.label).toBe('Ann Muster');
    expect(c.altText).toBe('Ann Muster');
    expect(c.credit).toBe('');
  });
  it('builds an icon reference labelled with the name part', () => {
    const c = iconImageConfig('icons:star');
    expect(c.url).toBe('icon:icons:star');
    expect(c.label).toBe('star');
  });
});

describe('ALBUM_EXCLUDED_DOCUMENT_TYPES', () => {
  it('names the document types that never belong on a page', () =>
    expect([...ALBUM_EXCLUDED_DOCUMENT_TYPES].sort()).toEqual(['accounting', 'corr', 'finance', 'hr', 'legal']));
});

describe('newestFirst', () => {
  const doc = (okey: string, dateOfDocCreation: string): DocumentModel =>
    Object.assign(new DocumentModel('scs'), { okey, dateOfDocCreation });

  it('sorts by dateOfDocCreation, newest first, without touching the input', () => {
    const input = [doc('a', '20240101'), doc('b', '20261222'), doc('c', '20250615')];
    expect(newestFirst(input).map((d) => d.okey)).toEqual(['b', 'c', 'a']);
    expect(input.map((d) => d.okey)).toEqual(['a', 'b', 'c']);
  });
});
