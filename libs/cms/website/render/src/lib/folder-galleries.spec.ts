// The image rule is a twin of IMAGE_MIMETYPES (@okr/shared-constants) and resolveMimeType (@okr/shared-util-core,
// file.util.ts); the parity tests at the bottom import the originals. The util-core barrel pulls Angular, so this
// spec needs the JIT compiler (render itself never does, and the no-angular guard skips specs), as in image-refs.spec.
import '@angular/compiler';
import { IMAGE_MIMETYPES } from '@okr/shared-constants';
import { resolveMimeType } from '@okr/shared-util-core';

import { buildFolderGalleries, DocRow, FolderRow, isSafeStoragePath, RENDER_IMAGE_MIMETYPES, renderImageMimeType } from './folder-galleries';

const ROOT = 'bka-album';

function folder(okey: string, parent: string, extra: Partial<FolderRow> = {}): FolderRow {
  return { okey, name: okey, title: '', description: '', parents: [parent], coverDocumentKey: '', isArchived: false, ...extra };
}

function doc(okey: string, folderKeys: string[], extra: Partial<DocRow> = {}): DocRow {
  return {
    okey, folderKeys, fullPath: `tenant/bka/album/abcd1234-${okey}.jpg`, title: '', description: '', altText: '', credit: '',
    mimeType: 'image/jpeg', isArchived: false, ...extra,
  };
}

/** root bka-album → natur{flora,fauna}, usa(images), empty-theme{empty} */
function fixture(): { folders: FolderRow[]; docs: DocRow[] } {
  const folders = [
    folder('natur', ROOT, { title: 'Natur', description: 'Pflanzen und Tiere' }),
    folder('flora', 'natur', { title: 'Flora' }),
    folder('fauna', 'natur', { title: 'Fauna' }),
    folder('usa', ROOT, { title: 'USA' }),
    folder('empty-theme', ROOT),
    folder('empty', 'empty-theme'),
  ];
  const docs = [
    doc('f1', ['flora']), doc('f2', ['flora']),
    doc('a1', ['fauna']),
    doc('u1', ['usa']), doc('u2', ['usa']), doc('u3', ['usa']),
  ];
  return { folders, docs };
}

const slugsOf = (xs: { slug: string }[]): string[] => xs.map((x) => x.slug);

describe('buildFolderGalleries three levels', () => {
  /** natur → {flora(images), afrika → {sambia, tansania}}, plus a 4th level that is ignored */
  function deepFixture(): { folders: FolderRow[]; docs: DocRow[] } {
    const folders = [
      folder('natur', ROOT, { title: 'Natur', sortOrder: 1 }),
      folder('afrika', 'natur', { title: 'Afrika', sortOrder: 1, coverDocumentKey: 't1' }),
      folder('flora', 'natur', { title: 'Flora', sortOrder: 2 }),
      folder('sambia', 'afrika', { title: 'Sambia' }),
      folder('tansania', 'afrika', { title: 'Tansania' }),
      folder('too-deep', 'sambia'),
      folder('usa', ROOT, { title: 'USA', sortOrder: 2 }),
    ];
    const docs = [
      doc('f1', ['flora']), doc('s1', ['sambia']), doc('s2', ['sambia']), doc('t1', ['tansania']),
      doc('d1', ['too-deep']), doc('own', ['afrika']), doc('u1', ['usa']),
    ];
    return { folders, docs };
  }

  it('turns a second-level folder with galleries into a sub theme', () => {
    const { folders, docs } = deepFixture();
    const r = buildFolderGalleries(ROOT, folders, docs);
    expect(r.problems).toEqual([]);
    expect(r.top).toEqual([{ kind: 'theme', slug: 'natur' }, { kind: 'gallery', slug: 'usa' }]);
    expect(slugsOf(r.themes)).toEqual(['natur', 'afrika']);
    const natur = r.themes[0];
    const afrika = r.themes[1];
    expect(natur.gallerySlugs).toEqual(['flora']);
    expect(natur.subThemeSlugs).toEqual(['afrika']);
    expect(natur.parentSlug).toBeUndefined();
    expect(natur.count).toBe(4);
    expect(afrika.parentSlug).toBe('natur');
    expect(afrika.gallerySlugs).toEqual(['sambia', 'tansania']);
    expect(afrika.subThemeSlugs).toEqual([]);
    expect(afrika.count).toBe(3);
    expect(afrika.cover).toBe('tenant/bka/album/abcd1234-t1.jpg');
    // depth-first in folder order: afrika's galleries before flora
    expect(slugsOf(r.galleries)).toEqual(['sambia', 'tansania', 'flora', 'usa']);
    expect(r.galleries.find((g) => g.slug === 'sambia')!.themeSlug).toBe('afrika');
    expect(r.galleries.find((g) => g.slug === 'flora')!.themeSlug).toBe('natur');
  });

  it('ignores the fourth level and a sub theme\'s own images', () => {
    const { folders, docs } = deepFixture();
    const r = buildFolderGalleries(ROOT, folders, docs);
    expect(r.galleries.find((g) => g.slug === 'too-deep')).toBeUndefined();
    expect(r.galleries.find((g) => g.slug === 'sambia')!.count).toBe(2);
    expect(r.galleries.flatMap((g) => g.images).some((i) => i.path.includes('own'))).toBe(false);
  });

  it('a third-level folder is always a gallery, and a sub theme without galleries is dropped', () => {
    const { folders, docs } = deepFixture();
    const r = buildFolderGalleries(ROOT, folders, docs.filter((d) => !['s1', 's2', 't1'].includes(d.okey)));
    expect(slugsOf(r.themes)).toEqual(['natur']);
    // afrika keeps its own image only: no gallery below it, so it is a gallery of natur
    expect(r.themes[0].gallerySlugs).toEqual(['afrika', 'flora']);
  });

  it('reports a bad name of a sub theme and drops it with its galleries', () => {
    const { folders, docs } = deepFixture();
    folders.find((f) => f.okey === 'afrika')!.name = 'af_rika';
    const r = buildFolderGalleries(ROOT, folders, docs);
    expect(r.problems).toEqual([{ code: 'folderSlugInvalid', detail: 'af_rika' }]);
    expect(slugsOf(r.themes)).toEqual(['natur']);
    expect(r.themes[0].subThemeSlugs).toEqual([]);
    expect(slugsOf(r.galleries)).toEqual(['flora', 'usa']);
  });
});

describe('buildFolderGalleries', () => {
  it('builds themes and galleries in sortOrder, title, name order', () => {
    const { folders, docs } = fixture();
    folders.push(folder('zeta', 'natur', { title: 'Alpha' }), folder('beta', 'natur', { title: 'Alpha' }));
    docs.push(doc('z1', ['zeta']), doc('b1', ['beta']));
    folders.find((f) => f.okey === 'usa')!.sortOrder = 1;
    folders.find((f) => f.okey === 'natur')!.sortOrder = 2;
    folders.find((f) => f.okey === 'fauna')!.sortOrder = 5;
    const r = buildFolderGalleries(ROOT, folders, docs);
    expect(r.problems).toEqual([]);
    expect(slugsOf(r.themes)).toEqual(['natur']);
    // fauna numbered first; then by title (Alpha, Alpha, Flora); equal titles by name (beta < zeta)
    expect(r.themes[0].gallerySlugs).toEqual(['fauna', 'beta', 'zeta', 'flora']);
    expect(r.top).toEqual([{ kind: 'gallery', slug: 'usa' }, { kind: 'theme', slug: 'natur' }]);
    expect(slugsOf(r.galleries)).toEqual(['usa', 'fauna', 'beta', 'zeta', 'flora']);
  });

  it('sorts titles with German collation', () => {
    const folders = [folder('t', ROOT), folder('o', 't', { title: 'Österreich' }), folder('z', 't', { title: 'Zürich' }), folder('a', 't', { title: 'Aargau' })];
    const docs = [doc('1', ['o']), doc('2', ['z']), doc('3', ['a'])];
    expect(buildFolderGalleries(ROOT, folders, docs).themes[0].gallerySlugs).toEqual(['a', 'o', 'z']);
  });

  it('absent sortOrder sorts after numbered, 0 is numbered', () => {
    const folders = [
      folder('t', ROOT),
      folder('a', 't', { title: 'A' }),
      folder('zero', 't', { title: 'Z', sortOrder: 0 }),
      folder('neg', 't', { title: 'Y', sortOrder: -3 }),
      folder('ten', 't', { title: 'X', sortOrder: 10 }),
    ];
    const docs = [doc('1', ['a']), doc('2', ['zero']), doc('3', ['neg']), doc('4', ['ten'])];
    expect(buildFolderGalleries(ROOT, folders, docs).themes[0].gallerySlugs).toEqual(['neg', 'zero', 'ten', 'a']);
  });

  it('theme-less gallery for a top-level folder with images and no gallery children', () => {
    const r = buildFolderGalleries(ROOT, fixture().folders, fixture().docs);
    const usa = r.galleries.find((g) => g.slug === 'usa')!;
    expect(usa.themeSlug).toBeUndefined();
    expect(usa.count).toBe(3);
    expect(r.top).toContainEqual({ kind: 'gallery', slug: 'usa' });
    expect(r.themes.find((t) => t.slug === 'usa')).toBeUndefined();
    // gallery children that are empty do not make it a theme
    const { folders, docs } = fixture();
    folders.push(folder('usa-empty-sub', 'usa'));
    const r2 = buildFolderGalleries(ROOT, folders, docs);
    expect(r2.galleries.find((g) => g.slug === 'usa')!.themeSlug).toBeUndefined();
  });

  it('own images of a theme folder are ignored', () => {
    const { folders, docs } = fixture();
    docs.push(doc('own', ['natur']));
    const r = buildFolderGalleries(ROOT, folders, docs);
    expect(r.galleries.find((g) => g.slug === 'natur')).toBeUndefined();
    const natur = r.themes.find((t) => t.slug === 'natur')!;
    expect(natur.count).toBe(3);
    expect(r.galleries.filter((g) => g.themeSlug === 'natur').every((g) => g.images.every((i) => !i.path.includes('own')))).toBe(true);
  });

  it('skips archived folders, foreign roots, non-image and archived docs', () => {
    const { folders, docs } = fixture();
    folders.push(
      folder('archived', ROOT, { isArchived: true }),
      folder('under-archived', 'archived'),
      folder('foreign-top', 'other-root'),
      folder('foreign-sub', 'foreign-top'),
      folder('deep', 'flora'),
      folder('deeper', 'deep'),
    );
    docs.push(
      doc('x1', ['archived']), doc('x2', ['under-archived']), doc('x3', ['foreign-top']), doc('x4', ['foreign-sub']), doc('x5', ['deeper']),
      doc('pdf', ['usa'], { fullPath: 'tenant/bka/album/report.pdf', mimeType: 'application/pdf' }),
      doc('video', ['usa'], { fullPath: 'tenant/bka/album/clip.mp4', mimeType: 'video/mp4' }),
      doc('gone', ['usa'], { isArchived: true }),
      doc('nopath', ['usa'], { fullPath: '' }),
    );
    const r = buildFolderGalleries(ROOT, folders, docs);
    expect(slugsOf(r.galleries).sort()).toEqual(['fauna', 'flora', 'usa']);
    expect(slugsOf(r.themes)).toEqual(['natur']);
    expect(r.galleries.find((g) => g.slug === 'usa')!.count).toBe(3);
    expect(r.galleries.find((g) => g.slug === 'flora')!.count).toBe(2);
  });

  it('resolves an empty mimeType from the file extension', () => {
    const docs = [doc('u1', ['usa'], { mimeType: '', fullPath: 'a/b/u1.JPG' }), doc('u2', ['usa'], { mimeType: '', fullPath: 'a/b/u2.pdf' })];
    const r = buildFolderGalleries(ROOT, [folder('usa', ROOT)], docs);
    expect(r.galleries[0].images.map((i) => i.path)).toEqual(['a/b/u1.JPG']);
  });

  it('drops empty galleries and themes without galleries', () => {
    const r = buildFolderGalleries(ROOT, fixture().folders, fixture().docs);
    expect(r.galleries.find((g) => g.slug === 'empty')).toBeUndefined();
    expect(r.themes.find((t) => t.slug === 'empty-theme')).toBeUndefined();
    expect(r.top.find((t) => t.slug === 'empty-theme' || t.slug === 'empty')).toBeUndefined();
  });

  it('slug lower-cases London', () => {
    const folders = [folder('k1', ROOT, { name: 'London' })];
    const r = buildFolderGalleries(ROOT, folders, [doc('1', ['k1'])]);
    expect(r.problems).toEqual([]);
    expect(slugsOf(r.galleries)).toEqual(['london']);
  });

  it('folderSlugInvalid names the folder', () => {
    const folders = [folder('k1', ROOT, { name: 'Süd Afrika' }), folder('k2', ROOT, { name: 'Bad Theme' }), folder('k3', 'k2', { name: 'ok' })];
    const r = buildFolderGalleries(ROOT, folders, [doc('1', ['k1']), doc('2', ['k3'])]);
    expect(r.problems).toEqual([
      { code: 'folderSlugInvalid', detail: 'Bad Theme' },
      { code: 'folderSlugInvalid', detail: 'Süd Afrika' },
    ]);
    expect(r.galleries.find((g) => g.slug.includes(' '))).toBeUndefined();
    expect(r.themes).toEqual([]);
    // an empty folder with a bad name produces nothing, so it is no problem
    const r2 = buildFolderGalleries(ROOT, [folder('k1', ROOT, { name: 'Leer Ordner' })], []);
    expect(r2.problems).toEqual([]);
  });

  it('folderSlugClash among galleries but not theme vs gallery', () => {
    const folders = [
      folder('t', ROOT, { name: 'paris' }),
      folder('g1', 't', { name: 'Paris' }),
      folder('g2', 't', { name: 'paris', title: 'Zweites Paris' }),
    ];
    const r = buildFolderGalleries(ROOT, folders, [doc('1', ['g1']), doc('2', ['g2'])]);
    expect(r.problems).toEqual([{ code: 'folderSlugClash', detail: 'paris: Paris, paris' }]);
    expect(slugsOf(r.themes)).toEqual(['paris']);
    expect(slugsOf(r.galleries)).toEqual(['paris']);
    // theme `natur` and gallery `natur` under another theme: no clash
    const folders2 = [folder('natur', ROOT), folder('x', 'natur'), folder('t2', ROOT), folder('n2', 't2', { name: 'natur' })];
    const r2 = buildFolderGalleries(ROOT, folders2, [doc('1', ['x']), doc('2', ['n2'])]);
    expect(r2.problems).toEqual([]);
    expect(slugsOf(r2.themes)).toEqual(['natur', 't2']);
  });

  it('folderSlugClash among themes', () => {
    const folders = [folder('a', ROOT, { name: 'Natur' }), folder('a1', 'a'), folder('b', ROOT, { name: 'natur' }), folder('b1', 'b')];
    const r = buildFolderGalleries(ROOT, folders, [doc('1', ['a1']), doc('2', ['b1'])]);
    // German collation puts lower case first, so `natur` is the kept one
    expect(r.problems).toEqual([{ code: 'folderSlugClash', detail: 'natur: natur, Natur' }]);
    expect(r.themes.map((t) => t.gallerySlugs)).toEqual([['b1']]);
  });

  it('cover falls back to first image when coverDocumentKey is archived or non-image', () => {
    const folders = [folder('g', ROOT, { coverDocumentKey: 'c' })];
    const base = [doc('2', ['g']), doc('1', ['g'])];
    const firstPath = 'tenant/bka/album/abcd1234-1.jpg';
    const valid = buildFolderGalleries(ROOT, folders, [...base, doc('c', ['g'])]);
    expect(valid.galleries[0].cover).toBe('tenant/bka/album/abcd1234-c.jpg');
    const archived = buildFolderGalleries(ROOT, folders, [...base, doc('c', ['g'], { isArchived: true })]);
    expect(archived.galleries[0].cover).toBe(firstPath);
    const pdf = buildFolderGalleries(ROOT, folders, [...base, doc('c', ['g'], { fullPath: 'x/c.pdf', mimeType: 'application/pdf' })]);
    expect(pdf.galleries[0].cover).toBe(firstPath);
    const missing = buildFolderGalleries(ROOT, folders, base);
    expect(missing.galleries[0].cover).toBe(firstPath);
  });

  it('a theme cover is its own cover document, else the first image of its first gallery', () => {
    const { folders, docs } = fixture();
    let r = buildFolderGalleries(ROOT, folders, docs);
    // natur: galleries by title Fauna, Flora → first image of fauna
    expect(r.themes[0].cover).toBe('tenant/bka/album/abcd1234-a1.jpg');
    folders.find((f) => f.okey === 'natur')!.coverDocumentKey = 'f2';
    r = buildFolderGalleries(ROOT, folders, docs);
    expect(r.themes[0].cover).toBe('tenant/bka/album/abcd1234-f2.jpg');
  });

  it('a cover key pointing at an image of another folder falls back to the first image', () => {
    const folders = [folder('g', ROOT, { coverDocumentKey: 'foreign' }), folder('other', ROOT)];
    const docs = [doc('2', ['g']), doc('1', ['g']), doc('foreign', ['other'])];
    const r = buildFolderGalleries(ROOT, folders, docs);
    expect(r.galleries.find((g) => g.slug === 'g')!.cover).toBe('tenant/bka/album/abcd1234-1.jpg');
    // a doc in no folder at all (e.g. a private upload) is never a cover either
    const r2 = buildFolderGalleries(ROOT, [folder('g', ROOT, { coverDocumentKey: 'loose' })], [doc('1', ['g']), doc('loose', [])]);
    expect(r2.galleries[0].cover).toBe('tenant/bka/album/abcd1234-1.jpg');
  });

  it('a theme cover key pointing at an image outside its galleries falls back to the first image', () => {
    const { folders, docs } = fixture();
    folders.find((f) => f.okey === 'natur')!.coverDocumentKey = 'u1';
    const r = buildFolderGalleries(ROOT, folders, docs);
    expect(r.themes[0].cover).toBe('tenant/bka/album/abcd1234-a1.jpg');
  });

  it('a dropped sub folder never supplies the theme cover', () => {
    // `Aaa Bad` sorts first but has an invalid slug and is dropped; the cover comes from `flora`
    const folders = [folder('t', ROOT), folder('bad', 't', { name: 'Aaa Bad' }), folder('flora', 't')];
    const docs = [doc('b1', ['bad']), doc('f1', ['flora'])];
    const r = buildFolderGalleries(ROOT, folders, docs);
    expect(r.themes[0].gallerySlugs).toEqual(['flora']);
    expect(r.themes[0].cover).toBe('tenant/bka/album/abcd1234-f1.jpg');
  });

  it('keeps the title trimmed', () => {
    const r = buildFolderGalleries(ROOT, [folder('g', ROOT)], [doc('1', ['g'], { title: '  Abend  ' }), doc('2', ['g'], { title: ' x.jpg ' })]);
    expect(r.galleries[0].images.map((i) => [i.title, i.alt])).toEqual([['Abend', 'Abend'], ['', '']]);
  });

  it('file-name titles become empty, real titles stay', () => {
    const docs = [
      doc('1', ['g'], { title: 'fauna01.jpg' }),
      doc('2', ['g'], { title: 'IMG_2.JPEG', altText: 'Ein Reh' }),
      doc('3', ['g'], { title: 'Sonnenuntergang', description: 'Am See', credit: '© BK' }),
    ];
    const r = buildFolderGalleries(ROOT, [folder('g', ROOT)], docs);
    expect(r.galleries[0].images).toEqual([
      { path: 'tenant/bka/album/abcd1234-1.jpg', alt: '', title: '', description: '', credit: '' },
      { path: 'tenant/bka/album/abcd1234-2.jpg', alt: 'Ein Reh', title: '', description: '', credit: '' },
      { path: 'tenant/bka/album/abcd1234-3.jpg', alt: 'Sonnenuntergang', title: 'Sonnenuntergang', description: 'Am See', credit: '© BK' },
    ]);
  });

  it('image order is natural and case-insensitive', () => {
    const paths = ['x/abcd1234-bild10.jpg', 'x/zzzz9999-Bild2.jpg', 'x/bild1.jpg', 'x/a1b2c3d4-ANFANG.jpg'];
    const docs = paths.map((p, i) => doc(String(i), ['g'], { fullPath: p }));
    const r = buildFolderGalleries(ROOT, [folder('g', ROOT)], docs);
    expect(r.galleries[0].images.map((i) => i.path)).toEqual(['x/a1b2c3d4-ANFANG.jpg', 'x/bild1.jpg', 'x/zzzz9999-Bild2.jpg', 'x/abcd1234-bild10.jpg']);
  });

  it('theme count sums galleries', () => {
    const r = buildFolderGalleries(ROOT, fixture().folders, fixture().docs);
    const natur = r.themes.find((t) => t.slug === 'natur')!;
    expect(natur.count).toBe(3);
    expect(natur.title).toBe('Natur');
    expect(natur.lede).toBe('Pflanzen und Tiere');
  });

  it('title falls back to name', () => {
    const r = buildFolderGalleries(ROOT, [folder('k', ROOT, { name: 'schweiz' })], [doc('1', ['k'])]);
    expect(r.galleries[0].title).toBe('schweiz');
  });

  it('an image in two folders appears in both', () => {
    const { folders, docs } = fixture();
    docs.push(doc('both', ['flora', 'usa']));
    const r = buildFolderGalleries(ROOT, folders, docs);
    const has = (slug: string): boolean => r.galleries.find((g) => g.slug === slug)!.images.some((i) => i.path.endsWith('-both.jpg'));
    expect(has('flora')).toBe(true);
    expect(has('usa')).toBe(true);
  });
});

describe('image rule twin', () => {
  it('RENDER_IMAGE_MIMETYPES equals IMAGE_MIMETYPES', () => {
    expect([...RENDER_IMAGE_MIMETYPES]).toEqual([...IMAGE_MIMETYPES]);
  });

  it.each([
    ['a/b.jpg', ''], ['a/b.JPG', ''], ['a/b.jpeg', ''], ['b.png', ''], ['b.webp', ''], ['b.gif', ''], ['b.tif', ''], ['b.tiff', ''], ['b.bmp', ''],
    ['b.pdf', ''], ['b.mp4', ''], ['b.heic', ''], ['noext', ''], ['b.jpg', 'image/png'], ['b.pdf', 'image/jpeg'], ['b.jpg', undefined],
  ])('renderImageMimeType(%s, %s) agrees with resolveMimeType on image-ness', (path: string, declared: string | undefined) => {
    const original = resolveMimeType(path, declared);
    const twin = renderImageMimeType(path, declared);
    expect(RENDER_IMAGE_MIMETYPES.includes(twin)).toBe(IMAGE_MIMETYPES.includes(original));
    if (IMAGE_MIMETYPES.includes(original)) expect(twin).toBe(original);
  });
});

describe('buildFolderGalleries: publication gate and path safety', () => {
  it('with ownerKeys only folders of those owners take part; their sub folders of foreign owners drop out', () => {
    const { folders, docs } = fixture();
    for (const f of folders) f.ownerKey = 'boss';
    folders.push(folder('member-album', ROOT, { ownerKey: 'member' }), folder('flora2', 'natur', { ownerKey: 'member' }));
    docs.push(doc('m1', ['member-album']), doc('m2', ['flora2']));
    const all = buildFolderGalleries(ROOT, folders, docs);
    expect(slugsOf(all.galleries)).toContain('member-album');
    const gated = buildFolderGalleries(ROOT, folders, docs, ['boss']);
    expect(slugsOf(gated.galleries)).not.toContain('member-album');
    expect(slugsOf(gated.galleries)).not.toContain('flora2');
    expect(slugsOf(gated.galleries)).toEqual(expect.arrayContaining(['flora', 'fauna', 'usa']));
  });

  it('with ownerKeys a folder without ownerKey does not qualify', () => {
    const { folders, docs } = fixture();
    expect(buildFolderGalleries(ROOT, folders, docs, ['boss']).galleries).toEqual([]);
  });

  it('a gallery whose parent folder is foreign-owned does not reach the root', () => {
    const { folders, docs } = fixture();
    for (const f of folders) f.ownerKey = 'boss';
    folders.find((f) => f.okey === 'natur')!.ownerKey = 'member';
    expect(slugsOf(buildFolderGalleries(ROOT, folders, docs, ['boss']).galleries)).toEqual(['usa']);
  });

  it.each(['../secret/x.jpg', 'a/../b.jpg', '/abs/x.jpg', 'https://evil/x.jpg', 'a\\b.jpg', 'a/b.jpg?x=1', 'a/b.jpg#f', 'a//b.jpg', '', 'a/%2e%2e/b.jpg', 'a%2f..%2fb.jpg', 'a/%E0%A4%A.jpg'])(
    'drops the image with the unsafe path %j',
    (fullPath) => {
      expect(isSafeStoragePath(fullPath)).toBe(false);
      const { folders, docs } = fixture();
      docs.push(doc('bad', ['usa'], { fullPath }));
      const usa = buildFolderGalleries(ROOT, folders, docs).galleries.find((g) => g.slug === 'usa');
      expect(usa?.count).toBe(3);
    },
  );

  it('keeps a normal storage path', () => {
    expect(isSafeStoragePath('tenant/bka/album/abcd1234-x y.jpg')).toBe(true);
  });
});
