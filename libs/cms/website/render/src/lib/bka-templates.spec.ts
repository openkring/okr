/**
 * End-to-end check of the bka (brunokaiser.ch) template set in the private submodule apps/bka-website
 * (spec bka-website-cms §5.1, §5.4, §7): the real templates/website.json and *.hbs render a fixture site —
 * home (hero, tiles source 'folders', tiles card), an editable fixed page, and the theme and gallery pages
 * generated from album folder rows — without problems. Also the wiring test of tiles `source: 'folders'`
 * (renderSite → mapSection → folderTileItems). Skipped where the submodule is not checked out (public clone).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import type { PageModel, WebsiteModel, WebsiteNode } from '@okr/shared-models';

import type { DocRow, FolderRow } from './folder-galleries';
import type { TemplateManifest } from './publish-validation';
import { renderSite, type RenderedFile, type TemplateSet } from './render-site';
import { createSanitizer, type SanitizeHtmlLike } from './sanitize';
import { toImgixUrl, type SectionDoc } from './section-mapper';

const repoRoot = join(__dirname, '../../../../../..');
const templatesDir = join(repoRoot, 'apps/bka-website/templates');
const present = existsSync(join(templatesDir, 'layout.hbs'));
/** The album root the site really publishes: a folder key, so it changes when the album moves to another folder. */
const ALBUM_ROOT = present
  ? ((JSON.parse(readFileSync(join(templatesDir, 'website.json'), 'utf8')) as TemplateManifest).folderGalleries?.root ?? '')
  : '';

/** apps/bka-website/templates as a TemplateSet, the way scripts/lib/website-tooling.mjs loadLocalTemplates reads it. */
function bkaTemplates(): TemplateSet {
  const hbsDir = (dir: string): Record<string, string> =>
    existsSync(dir)
      ? Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.hbs')).map((f) => [f.slice(0, -4), readFileSync(join(dir, f), 'utf8')]))
      : {};
  const home = Object.entries(hbsDir(join(templatesDir, 'sections/home'))).map(([type, src]) => [`home/${type}`, src]);
  return {
    manifest: JSON.parse(readFileSync(join(templatesDir, 'website.json'), 'utf8')) as TemplateManifest,
    layout: readFileSync(join(templatesDir, 'layout.hbs'), 'utf8'),
    partials: hbsDir(join(templatesDir, 'partials')),
    sections: { ...hbsDir(join(templatesDir, 'sections')), ...Object.fromEntries(home) },
    pages: hbsDir(join(templatesDir, 'pages')),
  };
}

const sanitizeHtml = createRequire(join(repoRoot, 'apps/functions/package.json'))('sanitize-html') as SanitizeHtmlLike;
const sanitize = createSanitizer(sanitizeHtml);

const section = (type: string, extra: Partial<SectionDoc> = {}): SectionDoc =>
  ({ type, state: 'published', roleNeeded: 'public', tenants: ['bka'], ...extra });
const pg = (sections: string[], extra: Partial<PageModel> = {}): PageModel =>
  ({ sections, title: '', subTitle: '', abstract: '', bannerUrl: '', bannerAltText: '', isPrivate: false, isArchived: false, ...extra }) as unknown as PageModel;
const link = (id: string, label: string, url: string, extra: Partial<WebsiteNode> = {}): WebsiteNode =>
  ({ id, type: 'link', label, url, ...extra }) as WebsiteNode;
const pageNode = (id: string, label: string, slug: string, pageKey: string): WebsiteNode =>
  ({ id, type: 'page', label, slug, pageKey }) as WebsiteNode;

const folderRow = (okey: string, parent: string, extra: Partial<FolderRow> = {}): FolderRow =>
  ({ okey, name: okey, title: '', description: '', parents: [parent], coverDocumentKey: '', isArchived: false, ...extra });
const docRow = (okey: string, folderKeys: string[], extra: Partial<DocRow> = {}): DocRow => ({
  okey, folderKeys, fullPath: `tenant/bka/album/${okey}.jpg`, title: '', description: '', altText: '', credit: '',
  mimeType: 'image/jpeg', isArchived: false, ...extra,
});

/** album root → natur{flora (30 images), fauna (1)}, jahreszeiten{winter}, usa (2 images, no sub folders) */
function albumRows(): { folders: FolderRow[]; docs: DocRow[] } {
  return {
    folders: [
      folderRow('natur', ALBUM_ROOT, { title: 'Natur', description: 'Flora, Fauna und Muster', sortOrder: 10 }),
      folderRow('flora', 'natur', { title: 'Flora', description: 'Blumen am See', sortOrder: 10 }),
      folderRow('fauna', 'natur', { title: 'Fauna', sortOrder: 20 }),
      folderRow('jahreszeiten', ALBUM_ROOT, { title: 'Jahreszeiten', sortOrder: 20 }),
      folderRow('winter', 'jahreszeiten', { title: 'Winter' }),
      folderRow('usa', ALBUM_ROOT, { title: 'USA', sortOrder: 50 }),
    ],
    docs: [
      ...Array.from({ length: 30 }, (_, i) => docRow(`fl${String(i + 1).padStart(2, '0')}`, ['flora'])),
      docRow('fa1', ['fauna'], { title: 'Reiher', description: 'Am Ufer bei <Uerikon>', credit: 'Bruno Kaiser', altText: 'Ein Graureiher' }),
      docRow('wi1', ['winter']),
      docRow('us1', ['usa']), docRow('us2', ['usa']),
    ],
  };
}

function bkaInput(): Parameters<typeof renderSite>[0] {
  const site = {
    okey: 'bka',
    tenants: ['bka'],
    name: 'Bruno Kaiser',
    domain: 'https://brunokaiser.ch',
    languages: ['de'],
    tagline: 'Fotografie aus Stäfa',
    nav: [
      link('n-themen', 'Themen', '/#themen'),
      link('n-hosted', 'Hosted Sites', '/#hosted'),
      pageNode('n-impressum', 'Impressum', 'impressum', 'bkaw_impressum'),
      link('n-login', 'Login', 'https://app.brunokaiser.ch/auth/login', { style: 'button' }),
    ],
    footer: [pageNode('f-datenschutz', 'Datenschutz', 'datenschutz', 'bkaw_datenschutz')],
    homePageKey: 'bkaw_home',
  } as unknown as WebsiteModel;
  const pages = new Map<string, PageModel>([
    ['bkaw_home', pg(['bkaw_hero', 'bkaw_themen', 'bkaw_hosted'])],
    ['bkaw_impressum', pg(['bkaw_impressum_text'], { title: 'Impressum' })],
    ['bkaw_datenschutz', pg(['bkaw_datenschutz_text'], { title: 'Datenschutz' })],
  ]);
  const sections = new Map<string, SectionDoc>([
    ['bkaw_hero', section('hero', {
      name: 'start', title: 'Die Welt erleben – Schönes festhalten', subTitle: 'Natur, Jahreszeiten, Reisen. Rund dreissig Galerien, laufend ergänzt.',
      intro: 'Fotografie seit 1982 · Stäfa', introPosition: 'above',
    })],
    ['bkaw_themen', section('tiles', { name: 'themen', title: 'Themen', properties: { source: 'folders' } })],
    ['bkaw_hosted', section('tiles', {
      name: 'hosted', title: 'Hosted Sites', intro: 'Weitere folgen',
      properties: {
        variant: 'card', columns: 3,
        items: [
          { title: 'bkaiser GmbH', text: 'IT-Beratung und Softwareentwicklung, Stäfa', url: 'https://bkaiser.ch', linkLabel: 'bkaiser.ch' },
          { title: 'Kring', text: 'Gemeinschaftsplattform für Vereine, Alumni und Genossenschaften', url: 'https://kring.ch', linkLabel: 'kring.ch' },
        ],
      },
    })],
    ['bkaw_impressum_text', section('article', { title: 'Impressum', content: { htmlContent: '<h2>Verantwortlich für diese Website</h2><p>Bruno Kaiser, Stäfa</p>' } })],
    ['bkaw_datenschutz_text', section('article', { title: 'Datenschutz', content: { htmlContent: '<h2>Keine Cookies, kein Tracking</h2><p>Nur Server-Logs.</p>' } })],
  ]);
  return { site, pages, sections, templates: bkaTemplates(), imageUrl: toImgixUrl, sanitize, folders: albumRows() };
}

const fileOf = (files: RenderedFile[], path: string): string => files.find((f) => f.path === path)?.content ?? '';

describe.skipIf(!present)('bka templates (apps/bka-website/templates)', () => {
  it('bka templates render theme, gallery and home without problems', () => {
    const { files, problems } = renderSite(bkaInput());
    expect(problems).toEqual([]);

    const paths = files.map((f) => f.path);
    for (const p of ['index.html', 'impressum.html', 'datenschutz.html', 'thema/natur.html', 'thema/jahreszeiten.html',
      'galerie/flora.html', 'galerie/fauna.html', 'galerie/winter.html', 'galerie/usa.html', 'sitemap.xml']) {
      expect(paths).toContain(p);
    }

    // home: hero, the photo wall of the folder tiles (source 'folders', in sortOrder), the hosted cards
    const home = fileOf(files, 'index.html');
    expect(home).toContain('<header class="site-head over">');
    expect(home).toContain('<h1>Die Welt erleben – Schönes festhalten</h1>');
    expect(home).toContain('<p class="lbl">Fotografie seit 1982 · Stäfa</p>');
    const wall = home.slice(home.indexOf('<section class="wall"'), home.indexOf('</section>', home.indexOf('<section class="wall"')));
    const tileLinks = [...wall.matchAll(/<a class="tile ([^"]+)" href="([^"]+)">/g)].map((m) => [m[1], m[2]]);
    expect(tileLinks).toEqual([
      ['s3 h340', '/thema/natur'],
      ['s3 h340', '/thema/jahreszeiten'],
      ['s2 h300', '/galerie/usa'],
    ]);
    expect(wall).toContain('<div class="lbl">31 Bilder</div>');
    expect(wall).toContain('<div class="lbl">1 Bild</div>');
    expect(wall).toContain('<div class="lbl">2 Bilder</div>');
    expect(wall).toContain('src="https://bkaiser.imgix.net/tenant/bka/album/fl01.jpg?w&#x3D;640&amp;h&#x3D;480&amp;fit&#x3D;crop');
    expect(home).toContain('id="themen"');
    expect(home).toContain('<section class="band" id="hosted">');
    expect(home).toContain('<p class="lbl faint">Weitere folgen</p>');
    expect(home).toContain('<em>kring.ch →</em>');
    // nav: «Themen» current on the homepage, the login link is the accent link in the same tab
    expect(home).toContain('<a href="/#themen" aria-current="page">Themen</a>');
    expect(home).toContain('<a href="https://app.brunokaiser.ch/auth/login" class="login">Login</a>');
    expect(home).toContain('<title>Bruno Kaiser · Fotografie aus Stäfa</title>');

    // theme page: galleries in sortOrder, counts, the other themes
    const theme = fileOf(files, 'thema/natur.html');
    expect(theme).toContain('<h1>Natur</h1>');
    expect(theme).toContain('<p class="lede">Flora, Fauna und Muster</p>');
    expect(theme).toContain('<span>2 Galerien</span>');
    expect(theme).toContain('<span class="faint">31 Bilder</span>');
    expect(theme.indexOf('href="/galerie/flora"')).toBeLessThan(theme.indexOf('href="/galerie/fauna"'));
    expect(theme).toContain('<div class="lbl">30 Bilder</div>');
    expect(theme).toContain('<a class="chip" href="/thema/jahreszeiten">Jahreszeiten</a>');
    expect(theme).toContain('<title>Natur — Bruno Kaiser</title>');
    expect(theme).toContain('<a href="/#themen" aria-current="page">Themen</a>');

    // gallery page: every image in the HTML, sized by position, the inline JSON, neighbours, the script
    const gallery = fileOf(files, 'galerie/flora.html');
    expect(gallery).toContain('<h1>Flora</h1>');
    expect(gallery).toContain('<span>30 Bilder</span>');
    expect(gallery).toContain('<a href="/thema/natur">Natur</a>');
    expect(gallery.match(/data-index="\d+"/g)).toHaveLength(30);
    expect(gallery).toContain('class="tile plain s5 h400" href="https://bkaiser.imgix.net/tenant/bka/album/fl01.jpg');
    expect(gallery).toContain('class="tile plain s5 h360" href="https://bkaiser.imgix.net/tenant/bka/album/fl11.jpg');
    expect(gallery).toContain('class="tile plain s5 h400" href="https://bkaiser.imgix.net/tenant/bka/album/fl12.jpg');
    expect(gallery).toContain('<a class="tile next" href="/galerie/fauna">');
    expect(gallery).toContain('<script src="/assets/gallery.js?v=1" defer></script>');
    const json = /<script type="application\/json" id="gallery-images">([^<]*)<\/script>/.exec(gallery)?.[1] ?? '';
    const images = JSON.parse(json) as { src: string }[];
    expect(images).toHaveLength(30);
    expect(images[0].src).toBe('https://bkaiser.imgix.net/tenant/bka/album/fl01.jpg?auto=compress,format=jpg');

    // the image texts reach the lightbox JSON escaped for a script element; a theme-less gallery has no neighbours
    const fauna = fileOf(files, 'galerie/fauna.html');
    expect(fauna).toContain('"description":"Am Ufer bei \\u003cUerikon\\u003e"');
    expect(fauna).toContain('alt="Ein Graureiher"');
    const usa = fileOf(files, 'galerie/usa.html');
    expect(usa).not.toContain('class="neighbours"');
    expect(usa).not.toContain('<a href="/thema/');

    // editable fixed pages filled by their tree page, as prose
    const impressum = fileOf(files, 'impressum.html');
    expect(impressum).toContain('<div class="prose legal">');
    expect(impressum).toContain('<h2>Verantwortlich für diese Website</h2>');
    expect(impressum).toContain('<a href="/impressum" aria-current="page">Impressum</a>');
    expect(fileOf(files, 'datenschutz.html')).toContain('Nur Server-Logs.');

    // no bare {{count}} anywhere: the count helper would render «0 Bilder» / «0 Bild»
    for (const f of files.filter((x) => x.path.endsWith('.html'))) {
      expect(f.content, f.path).not.toMatch(/>\s*0 Bild/);
    }
    expect(fileOf(files, 'sitemap.xml')).toContain('<loc>https://brunokaiser.ch/galerie/flora</loc>');
  });
});
