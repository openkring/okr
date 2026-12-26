import { describe, expect, it } from 'vitest';

import { ImageType } from '@okr/shared-models';

import { GuestAlbumFootprint, guestAlbumImages, guestAlbumPhotos, guestSignedUrls, guestUrlsExpired, renewGuestImages, sameGuestPhotos } from './journal-guest-album.util';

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

describe('renewGuestImages', () => {
  const album = (keys: string[], signature: string) => guestAlbumPhotos([
    { title: 'x', sections: [{ photos: keys.map((key) => ({ ...photo(key), url: `https://img.test/${key}.jpg?s=${signature}` })) }] },
  ]);

  it('gives an open slider the new addresses, in the list and the entries it holds', () => {
    const { images } = guestAlbumImages(album(['a', 'b'], 'old'));
    const [first] = images;
    renewGuestImages(images, album(['b', 'a', 'c'], 'new'));
    expect(images.map((i) => i.url)).toEqual(['https://img.test/a.jpg?s=new', 'https://img.test/b.jpg?s=new']);
    expect(images[0]).toBe(first);
  });

  it('leaves a photo that is gone as it was', () => {
    const { images } = guestAlbumImages(album(['a', 'b'], 'old'));
    renewGuestImages(images, album(['b'], 'new'));
    expect(images.map((i) => i.url)).toEqual(['https://img.test/a.jpg?s=old', 'https://img.test/b.jpg?s=new']);
  });
});

describe('guestSignedUrls', () => {
  it('lists the addresses of photos, track photos, clips and their posters', () => {
    const video = { url: 'https://clip.test/v.mp4', poster: 'https://img.test/v.jpg' };
    expect(guestSignedUrls([
      { title: '', sections: [{ photos: [photo('a')], videos: [video] }, { photos: [], track: { photos: [trackPhoto('t')] } }] }, { title: 'old server' },
    ])).toEqual([photo('a').url, photo('a').thumb, video.url, video.poster, photo('t').url, photo('t').thumb]);
  });

  it('leaves out a clip that is not uploaded yet', () => {
    expect(guestSignedUrls([{ title: '', sections: [{ photos: [], videos: [{ url: '', poster: '' }] }] }])).toEqual([]);
  });
});

describe('guestUrlsExpired', () => {
  const at = Date.parse('2027-01-10T12:00:00Z');
  const imgix = (expires: number) => `https://img.test/a.jpg?w=400&expires=${expires / 1000}&s=x`;
  const clip = (date: string, seconds: number) => `https://storage.test/v.mp4?X-Goog-Algorithm=x&X-Goog-Date=${date}&X-Goog-Expires=${seconds}&X-Goog-Signature=x`;

  it('tells when the signed addresses have run out, or do so within minutes', () => {
    expect(guestUrlsExpired([imgix(at - 1000)], at)).toBe(true);
    expect(guestUrlsExpired([imgix(at + 60_000)], at)).toBe(true);
    expect(guestUrlsExpired([imgix(at + 3_600_000)], at)).toBe(false);
  });

  it('reads the end of a clip from its start and duration', () => {
    expect(guestUrlsExpired([clip('20270110T100000Z', 7200)], at)).toBe(true);
    expect(guestUrlsExpired([clip('20270110T100000Z', 7260)], at)).toBe(true);
    expect(guestUrlsExpired([clip('20270110T100000Z', 14_400)], at)).toBe(false);
  });

  it('is true as soon as one of them has run out', () => {
    expect(guestUrlsExpired([imgix(at + 3_600_000), clip('20270110T100000Z', 60)], at)).toBe(true);
  });

  it('is false for addresses without an end and without any', () => {
    expect(guestUrlsExpired(['https://img.test/a.jpg?w=400', 'https://storage.test/v.mp4?X-Goog-Expires=60'], at)).toBe(false);
    expect(guestUrlsExpired([], at)).toBe(false);
  });
});
