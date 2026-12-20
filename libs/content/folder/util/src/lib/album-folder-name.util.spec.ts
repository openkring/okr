import { describe, expect, it } from 'vitest';

import { FolderModel } from '@okr/shared-models';

import { albumRootsOf, isAlbumFolderNameRefused, isInAlbumTree, isValidAlbumFolderName } from './album-folder-name.util';
import { FOLDER_ALBUM_NAME_ERROR, folderValidations } from './folder.validations';

const tree: Record<string, { parents: string[] }> = {
  album: { parents: [] },
  natur: { parents: ['album'] },
  afrika: { parents: ['natur'] },
  people: { parents: [] },
  loopA: { parents: ['loopB'] },
  loopB: { parents: ['loopA'] },
};
const lookup = (key: string) => tree[key];

describe('isValidAlbumFolderName', () => {
  it('accepts letters, digits and dashes, capitals included', () => {
    for (const name of ['safari-sambia', 'London', 'usa', '2024', 'a-1-B']) expect(isValidAlbumFolderName(name)).toBe(true);
  });
  it('refuses underscores, spaces, umlauts, dots and the empty name', () => {
    for (const name of ['safari_sambia', 'untitled folder', 'Süd', 'a.b', '', 'a/b']) expect(isValidAlbumFolderName(name)).toBe(false);
  });
});

describe('isInAlbumTree', () => {
  it('is true for a child, grandchild and great-grandchild of a root', () => {
    expect(isInAlbumTree(['album'], ['album'], lookup)).toBe(true);
    expect(isInAlbumTree(['natur'], ['album'], lookup)).toBe(true);
    expect(isInAlbumTree(['afrika'], ['album'], lookup)).toBe(true);
  });
  it('is false outside, without roots, for a top-level folder and on a cycle', () => {
    expect(isInAlbumTree(['people'], ['album'], lookup)).toBe(false);
    expect(isInAlbumTree(['natur'], [], lookup)).toBe(false);
    expect(isInAlbumTree([], ['album'], lookup)).toBe(false);
    expect(isInAlbumTree(undefined, ['album'], lookup)).toBe(false);
    expect(isInAlbumTree(['loopA'], ['album'], lookup)).toBe(false);
  });
  it('reads the first parent only, as the website does', () => {
    expect(isInAlbumTree(['people', 'album'], ['album'], lookup)).toBe(false);
  });
});

describe('isAlbumFolderNameRefused', () => {
  it('refuses a bad name inside the album, never outside', () => {
    expect(isAlbumFolderNameRefused('safari_sambia', ['natur'], ['album'], lookup)).toBe(true);
    expect(isAlbumFolderNameRefused('safari-sambia', ['natur'], ['album'], lookup)).toBe(false);
    expect(isAlbumFolderNameRefused('KaiserHugoJun_vonRegis', ['people'], ['album'], lookup)).toBe(false);
  });
});

describe('albumRootsOf', () => {
  it('takes the set root keys of live sites', () => {
    expect(albumRootsOf([{ albumRootKey: 'album' }, { albumRootKey: '' }, {}, { albumRootKey: 'old', isArchived: true }, { albumRootKey: 'album' }])).toEqual(['album']);
  });
});

describe('folderValidations album name', () => {
  const errorsOf = (name: string, inAlbum: boolean): string[] => {
    const folder = new FolderModel('bka');
    folder.name = name;
    folder.title = name;
    return folderValidations(folder, '', '', inAlbum).getErrors('name');
  };
  it('reports the album error only inside an album', () => {
    expect(errorsOf('safari_sambia', true)).toContain(FOLDER_ALBUM_NAME_ERROR);
    expect(errorsOf('safari_sambia', false)).toEqual([]);
    expect(errorsOf('safari-sambia', true)).toEqual([]);
  });
});
