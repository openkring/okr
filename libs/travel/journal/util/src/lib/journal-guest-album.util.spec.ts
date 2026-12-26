import { describe, expect, it } from 'vitest';

import { ImageType } from '@okr/shared-models';

import { GuestAlbumFootprint, guestAlbumImages, guestAlbumPhotos, guestUrlsExpired, sameGuestPhotos } from './journal-guest-album.util';

const photo = (key: string) => ({ key, url: `https://img.test/${key}-2048.jpg`, thumb: `https://img.test/${key}-400.jpg` });
const trackPhoto = (key: string) => ({ imageKey: key, url: `https://img.test/${key}-2048.jpg`, thumb: `https://img.test/${key}-400.jpg` });
const keys = (footprints: GuestAlbumFootprint[]) => guestAlbumPhotos(footprints).map((p) => p.key);

describe('guestAlbumPhotos', () => {
  it('lists the photos in the order of footprints, sections and photos', () => {
    expect(guestAlbumPhotos([
      { title: 'Ushuaia', sections: [{ photos: [photo('b'), photo('a')] }, { photos: [photo('c')] }] },
      { title: 'Kap Hoorn', sections: [{ photos: [photo('d')] }] },
    ])).toEqual([
      { ...photo('b'), footprintTitle: 'Ushuaia' }, { ...photo('a'), footprintTitle: 'Ushuaia' }, { ...photo('c'), footprintTitle: 'Ushuaia' },
      { ...photo('d'), footprintTitle: 'Kap Hoorn' },
    ]);
  });

  it('shows a photo once: title image and album, or two footprints', () => {
    const photos = guestAlbumPhotos([
      { title: 'Eins', sections: [{ photos: [photo('a')] }, { photos: [photo('b'), photo('a')] }] },
      { title: 'Zwei', sections: [{ photos: [photo('b'), photo('c')] }] },
    ]);
    expect(photos.map((p) => [p.key, p.footprintTitle])).toEqual([['a', 'Eins'], ['b', 'Eins'], ['c', 'Zwei']]);
  });

  it('includes the photos of a track, once as well', () => {
    expect(keys([{ title: '', sections: [{ photos: [photo('a')] }, { photos: [], track: { photos: [trackPhoto('t'), trackPhoto('a')] } }] }])).toEqual(['a', 't']);
  });

  it('leaves out clips', () => {
    const section = { photos: [photo('a')], videos: [{ key: 'v', url: 'https://img.test/v.mp4', poster: 'https://img.test/v.jpg' }] };
    expect(keys([{ title: '', sections: [section] }])).toEqual(['a']);
  });

  it('is empty without photos and for the answer of an old server', () => {
    expect(guestAlbumPhotos([])).toEqual([]);
    expect(guestAlbumPhotos([{ title: 'x' }, { title: 'y', sections: [{ photos: [] }] }])).toEqual([]);
  });
});

describe('guestAlbumImages', () => {
  it('labels an image with the key of its photo and captions it with the footprint', () => {
    const { images, thumbUrls } = guestAlbumImages(guestAlbumPhotos([
      { title: 'Ohne Titel', sections: [{ photos: [photo('a'), photo('b')] }] },
    ]));
    expect(images.map((i) => [i.label, i.overlay, i.altText, i.url, i.type])).toEqual([
      ['a', 'Ohne Titel', 'Ohne Titel', photo('a').url, ImageType.Image], ['b', 'Ohne Titel', 'Ohne Titel', photo('b').url, ImageType.Image],
    ]);
    expect(thumbUrls).toEqual({ a: photo('a').thumb, b: photo('b').thumb });
  });

  it('is empty without photos', () => {
    expect(guestAlbumImages([])).toEqual({ images: [], thumbUrls: {} });
  });
});

describe('sameGuestPhotos', () => {
  const photos = guestAlbumPhotos([{ title: 'x', sections: [{ photos: [photo('a'), photo('b')] }] }]);

  it('compares the keys in their order: new addresses move nothing', () => {
    expect(sameGuestPhotos(photos, photos.map((p) => ({ ...p, thumb: `${p.thumb}?s=2` })))).toBe(true);
    expect(sameGuestPhotos(photos, [...photos].reverse())).toBe(false);
    expect(sameGuestPhotos(photos, photos.slice(1))).toBe(false);
  });
});

describe('guestUrlsExpired', () => {
  const at = Date.parse('2027-01-10T12:00:00Z');
  const photos = (expires: number | undefined) => {
    const url = `https://img.test/a.jpg?w=400${expires === undefined ? '' : `&expires=${expires / 1000}&s=x`}`;
    return guestAlbumPhotos([{ title: '', sections: [{ photos: [{ key: 'a', url, thumb: url }] }] }]);
  };

  it('tells when the signed addresses have run out, or do so within minutes', () => {
    expect(guestUrlsExpired(photos(at - 1000), at)).toBe(true);
    expect(guestUrlsExpired(photos(at + 60_000), at)).toBe(true);
    expect(guestUrlsExpired(photos(at + 3_600_000), at)).toBe(false);
  });

  it('is false for addresses without an end and without photos', () => {
    expect(guestUrlsExpired(photos(undefined), at)).toBe(false);
    expect(guestUrlsExpired([], at)).toBe(false);
  });
});
