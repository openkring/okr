import { buildFolderGalleries, DocRow, FolderRow } from './folder-galleries';
import { folderGalleryPages } from './folder-gallery-pages';
import { albumRootOf } from './render-site';
import type { FolderGalleriesManifest } from './publish-validation';
import type { GalleryPageExtra, ThemePageExtra } from './render-context';

const ROOT = 'album';
const MANIFEST: FolderGalleriesManifest = { root: ROOT, themePath: 'thema', themePage: 'pages/thema', galleryPath: 'galerie', galleryPage: 'pages/galerie' };

const folder = (okey: string, parent: string, title: string, sortOrder?: number): FolderRow =>
  ({ okey, name: okey, title, description: '', parents: [parent], coverDocumentKey: '', isArchived: false, ...(sortOrder !== undefined ? { sortOrder } : {}) });
const doc = (okey: string, folderKey: string): DocRow =>
  ({ okey, folderKeys: [folderKey], fullPath: `a/${okey}.jpg`, title: '', description: '', altText: '', credit: '', mimeType: 'image/jpeg', isArchived: false });

/** natur → {afrika → {sambia, tansania}, flora, asien → {japan}}, berge(gallery-only theme), usa */
function pages() {
  const folders = [
    folder('natur', ROOT, 'Natur', 1), folder('berge', ROOT, 'Berge', 2), folder('usa', ROOT, 'USA', 3),
    folder('afrika', 'natur', 'Afrika', 1), folder('flora', 'natur', 'Flora', 2), folder('asien', 'natur', 'Asien', 3),
    folder('sambia', 'afrika', 'Sambia'), folder('tansania', 'afrika', 'Tansania'), folder('japan', 'asien', 'Japan'),
    folder('alpen', 'berge', 'Alpen'),
  ];
  const docs = [doc('s1', 'sambia'), doc('t1', 'tansania'), doc('f1', 'flora'), doc('j1', 'japan'), doc('a1', 'alpen'), doc('u1', 'usa')];
  const fg = buildFolderGalleries(ROOT, folders, docs);
  const out = folderGalleryPages(fg, MANIFEST, (p) => `https://img/${p}`);
  const page = (file: string) => out.find((p) => p.file === file)!.extra;
  return { fg, page };
}

describe('folderGalleryPages three levels', () => {
  it('a theme page shows its galleries and sub themes in folder order', () => {
    const natur = pages().page('thema/natur') as ThemePageExtra;
    expect(natur.trail).toEqual([]);
    expect(natur.tiles.map((t) => [t.slug, t.isTheme, t.url])).toEqual([
      ['afrika', true, '/thema/afrika'], ['flora', false, '/galerie/flora'], ['asien', true, '/thema/asien'],
    ]);
    expect(natur.galleries.map((g) => g.slug)).toEqual(['flora']);
    expect(natur.subThemes.map((t) => t.slug)).toEqual(['afrika', 'asien']);
    expect(natur.theme.galleryCount).toBe(4);
    expect(natur.theme.count).toBe(4);
    expect(natur.otherThemes.map((t) => t.slug)).toEqual(['berge']);
  });

  it('a sub theme page has the breadcrumb trail and its siblings as other themes', () => {
    const afrika = pages().page('thema/afrika') as ThemePageExtra;
    expect(afrika.trail).toEqual([{ slug: 'natur', title: 'Natur', url: '/thema/natur' }]);
    expect(afrika.tiles.map((t) => t.slug)).toEqual(['sambia', 'tansania']);
    expect(afrika.otherThemes.map((t) => t.slug)).toEqual(['asien']);
  });

  it('a gallery in a sub theme links its theme, the trail above it, and neighbours within the sub theme', () => {
    const { page } = pages();
    const sambia = page('galerie/sambia') as GalleryPageExtra;
    expect(sambia.theme).toEqual({ slug: 'afrika', title: 'Afrika', url: '/thema/afrika' });
    expect(sambia.trail).toEqual([{ slug: 'natur', title: 'Natur', url: '/thema/natur' }]);
    expect(sambia.next).toEqual({ title: 'Tansania', url: '/galerie/tansania' });
    const flora = page('galerie/flora') as GalleryPageExtra;
    expect(flora.trail).toEqual([]);
    expect(flora.prev).toBeUndefined();
    const usa = page('galerie/usa') as GalleryPageExtra;
    expect(usa.theme).toBeUndefined();
    expect(usa.trail).toEqual([]);
  });
});

describe('albumRootOf', () => {
  it('prefers the site\'s albumRootKey over the manifest root', () => {
    expect(albumRootOf({ albumRootKey: 'G8bkq' }, { root: 'bka-album' })).toBe('G8bkq');
    expect(albumRootOf({ albumRootKey: ' ' }, { root: 'bka-album' })).toBe('bka-album');
    expect(albumRootOf({}, { root: 'bka-album' })).toBe('bka-album');
    expect(albumRootOf({ albumRootKey: 'a/b' }, { root: 'bka-album' })).toBe('bka-album');
  });
});
