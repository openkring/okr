import { collectAvatarKeys, resolveImageRefs } from './image-refs';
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
