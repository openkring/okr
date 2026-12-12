import type { FolderGalleries } from './folder-galleries';
import { folderTileItems } from './folder-tiles';

const PATHS = { themePath: 'themen', galleryPath: 'galerie' };

function galleries(): FolderGalleries {
  return {
    themes: [{ slug: 'natur', title: 'Natur', lede: '', count: 3, cover: 'tenant/bka/album/n.jpg', gallerySlugs: ['flora'] }],
    galleries: [
      { slug: 'flora', title: 'Flora', lede: '', count: 3, cover: 'tenant/bka/album/n.jpg', images: [], themeSlug: 'natur' },
      { slug: 'usa', title: 'USA', lede: '', count: 1, cover: 'tenant/bka/album/u.jpg', images: [] },
    ],
    top: [{ kind: 'theme', slug: 'natur' }, { kind: 'gallery', slug: 'usa' }],
    problems: [],
  };
}

describe('folderTileItems', () => {
  it('orders themes and theme-less galleries as top', () => {
    const items = folderTileItems(galleries(), PATHS);
    expect(items.map((t) => [t.title, t.url, t.text])).toEqual([
      ['Natur', '/themen/natur', '3 Bilder'],
      ['USA', '/galerie/usa', '1 Bild'],
    ]);
    expect(items[0].imageSrc).toContain('tenant/bka/album/n.jpg');
    expect(items[0].imageFit).toBe('cover');
  });

  it('uses singular for one image', () => {
    expect(folderTileItems(galleries(), PATHS)[1].text).toBe('1 Bild');
  });

  it('returns [] without galleries', () => {
    expect(folderTileItems(undefined, PATHS)).toEqual([]);
  });
});
