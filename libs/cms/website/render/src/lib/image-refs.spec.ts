// The util-core barrel pulls Angular; this parity spec needs the JIT compiler for it (render itself never does,
// and the no-angular guard skips specs). The twin is checked against the original parseImageRef.
import '@angular/compiler';
import { parseImageRef } from '@okr/shared-util-core';

import { collectAvatarKeys, parseRenderImageRef, resolveImageRefs } from './image-refs';
import type { SectionDoc } from './section-mapper';

const article: SectionDoc = {
  type: 'article',
  properties: { blocks: [{ type: 'image', image: { url: 'avatar:person.k', label: 'K' } }, { type: 'text', text: 'x' }] },
};
const gallery: SectionDoc = {
  type: 'gallery',
  properties: { images: [{ url: 'icon:filetypes:pdf' }, { url: 'a/b.jpg' }, { url: 'avatar:org.o' }] },
};
const plain: SectionDoc = { type: 'hero', properties: { image: { url: 'a/b.jpg' } } };

describe('collectAvatarKeys', () => {
  it('finds avatar keys in article blocks and image arrays, once', () => {
    expect(collectAvatarKeys([article, gallery, article, plain])).toEqual(['person.k', 'org.o']);
  });
});

describe('resolveImageRefs', () => {
  it('replaces avatar and icon urls', () => {
    const [a, g] = resolveImageRefs([article, gallery], new Map([['person.k', 'avatars/scs.person.k/p.jpg']]));
    expect((a.properties?.['blocks'] as { image?: { url: string } }[])[0].image?.url).toBe('avatars/scs.person.k/p.jpg');
    const urls = (g.properties?.['images'] as { url: string }[]).map((i) => i.url);
    expect(urls).toEqual(['logo/filetypes/pdf.svg', 'a/b.jpg', 'logo/icons/org.svg']);
  });
  it('falls back to the model icon for an unknown key and maps default-set icons', () => {
    const [a, b] = resolveImageRefs([
      { properties: { image: { url: 'avatar:person.zz' } } },
      { properties: { images: [{ url: 'icon:download' }] } },
    ], new Map());
    expect((a.properties?.['image'] as { url: string }).url).toBe('logo/icons/person.svg');
    expect((b.properties?.['images'] as { url: string }[])[0].url).toBe('logo/icons/download.svg');
  });
  it('returns sections without refs unchanged and does not mutate the input', () => {
    const [p, a] = resolveImageRefs([plain, article], new Map());
    expect(p).toBe(plain);
    expect(a).not.toBe(article);
    expect((article.properties?.['blocks'] as { image: { url: string } }[])[0].image.url).toBe('avatar:person.k');
  });
});

describe('parseRenderImageRef is the twin of parseImageRef (@okr/shared-util-core)', () => {
  it.each([
    'avatar:person.k', 'avatar:org.o', 'icon:download', 'icon:filetypes:pdf',
    'avatar:', 'icon:', '', 'a/b.jpg', 'tenant/scs/x.jpg', 'logo/icons/person.svg',
    'https://example.org/x.jpg', 'http://example.org/x.jpg', 'data:image/png;base64,AA', 'Avatar:person.k',
  ])('%s', (url: string) => {
    expect(parseRenderImageRef(url)).toEqual(parseImageRef(url));
  });

  it('resolves a bare reference without key to no image (validation refuses one anyway)', () => {
    const [s] = resolveImageRefs([{ properties: { images: [{ url: 'avatar:' }, { url: 'icon:' }] } }], new Map());
    expect((s.properties?.['images'] as { url: string }[]).map((i) => i.url)).toEqual(['', '']);
  });
});
