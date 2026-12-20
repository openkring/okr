import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import type { PageModel, WebsiteModel, WebsiteNode } from '@okr/shared-models';

import type { TemplateManifest } from './publish-validation';
import { renderSite, sectionContexts, withNoindex, type RenderInput, type RenderedFile, type TemplateSet } from './render-site';
import { createSanitizer, type SanitizeHtmlLike } from './sanitize';
import type { SectionDoc } from './section-mapper';
import type { DocRow, FolderRow } from './folder-galleries';
import { imgixSrcset } from './folder-gallery-pages';

// render never imports sanitize-html (the function injects it); the spec borrows the functions' copy.
const repoRoot = join(__dirname, '../../../../../..');
const sanitizeHtml = createRequire(join(repoRoot, 'apps/functions/package.json'))('sanitize-html') as SanitizeHtmlLike;
const sanitize = createSanitizer(sanitizeHtml);

const fixtureDir = join(__dirname, '../fixtures/templates');
const readDir = (dir: string): Record<string, string> =>
  Object.fromEntries(readdirSync(join(fixtureDir, dir)).map((f) => [f.replace(/\.hbs$/, ''), readFileSync(join(fixtureDir, dir, f), 'utf8')]));

function fixtureTemplates(): TemplateSet {
  return {
    manifest: JSON.parse(readFileSync(join(fixtureDir, 'website.json'), 'utf8')) as TemplateManifest,
    layout: readFileSync(join(fixtureDir, 'layout.hbs'), 'utf8'),
    partials: readDir('partials'),
    sections: readDir('sections'),
    pages: readDir('pages'),
  };
}

const node = (id: string, slug: string, pageKey: string, extra: Partial<WebsiteNode> = {}): WebsiteNode =>
  ({ id, type: 'page', label: id, slug, pageKey, ...extra });
const pg = (sections: string[], extra: Partial<PageModel> = {}): PageModel =>
  ({ sections, title: '', subTitle: '', abstract: '', bannerUrl: '', bannerAltText: '', isPrivate: false, isArchived: false, ...extra }) as unknown as PageModel;

function input(overrides: Partial<RenderInput> = {}, siteExtra: Partial<WebsiteModel> = {}): RenderInput {
  const site = {
    okey: 'fixture',
    tenants: ['scs'],
    name: 'Fixture Club',
    domain: 'https://example.org',
    languages: ['de', 'en'],
    tagline: 'Am See',
    taglineI18n: { en: 'By the lake' },
    nav: [
      node('n-vorstand', 'vorstand', 'scsw_vorstand', { label: 'Vorstand', labelI18n: { en: 'Board' } }),
      node('n-old', 'alt', 'scsw_alt', { isArchived: true }),
      { id: 'n-link', type: 'link', label: 'Termine', url: '/termine?cat=regatta' },
    ],
    footer: [],
    homePageKey: 'scsw_home',
    ...siteExtra,
  } as unknown as WebsiteModel;
  const pages = new Map<string, PageModel>([
    ['scsw_home', pg(['s-hero'], { title: 'Start' })],
    ['scsw_vorstand', pg(['s-board-@TID@', 's-plain', 's-draft'], { title: 'Vorstand' })],
    ['scsw_alt', pg([])],
  ]);
  const sections = new Map<string, SectionDoc>([
    ['s-hero', { type: 'hero', state: 'published', roleNeeded: 'public', tenants: ['scs'], title: 'Willkommen', properties: { titleI18n: { en: 'Welcome' } } }],
    ['s-board-scs', { type: 'article', state: 'published', roleNeeded: 'public', tenants: ['scs'], title: 'Unser Vorstand', properties: { titleI18n: { en: 'Our board' } } }],
    ['s-plain', { type: 'article', state: 'published', roleNeeded: 'public', tenants: ['scs'], title: 'Nur Deutsch', content: { htmlContent: '<p onclick="x">a</p><script>1</script>' } }],
    ['s-draft', { type: 'article', state: 'draft', tenants: ['scs'], title: 'Entwurf geheim' }],
  ]);
  return { site, pages, sections, templates: fixtureTemplates(), imageUrl: (p) => `https://img.example/${p}`, sanitize, ...overrides };
}

const fileOf = (files: RenderedFile[], path: string): string | undefined => files.find((f) => f.path === path)?.content;

describe('renderSite', () => {
  it('renders the home page at index.html, per language', () => {
    const { files, problems } = renderSite(input());
    expect(problems).toEqual([]);
    expect(fileOf(files, 'index.html')).toContain('Willkommen');
    expect(fileOf(files, 'en/index.html')).toContain('Welcome');
  });

  it('renders a site without footer', () => {
    const base = input();
    const site = { ...base.site } as Partial<WebsiteModel>;
    delete site.footer;
    const { files, problems } = renderSite({ ...base, site: site as WebsiteModel });
    expect(problems).toEqual([]);
    expect(fileOf(files, 'index.html')).toContain('Willkommen');
  });

  it('renders every page node per language, with the translation or German', () => {
    const { files } = renderSite(input());
    const de = fileOf(files, 'vorstand.html') ?? '';
    const en = fileOf(files, 'en/vorstand.html') ?? '';
    expect(de).toContain('Unser Vorstand');
    expect(en).toContain('Our board');
    expect(en).toContain('Nur Deutsch');
    expect(en).toContain('<html lang="en">');
  });

  it('prefixes site paths with the language directory', () => {
    const { files } = renderSite(input());
    const en = fileOf(files, 'en/vorstand.html') ?? '';
    expect(en).toContain('href="/en/vorstand"');
    expect(en).toContain('href="/en/termine?cat&#x3D;regatta"');
    expect(en).toContain('>Board<');
    expect(fileOf(files, 'vorstand.html')).toContain('href="/vorstand"');
  });

  it('drops the heading of the section right after a leading hero when it repeats the hero title', () => {
    const base = input();
    const pages = new Map(base.pages);
    pages.set('scsw_vorstand', pg(['s-lead', 's-same'], { title: 'Vorstand' }));
    const sections = new Map(base.sections);
    sections.set('s-lead', { type: 'hero', state: 'published', roleNeeded: 'public', tenants: ['scs'], title: 'Organisation' });
    sections.set('s-same', { type: 'article', state: 'published', roleNeeded: 'public', tenants: ['scs'], title: 'Organisation' });
    const de = fileOf(renderSite({ ...base, pages, sections }).files, 'vorstand.html') ?? '';
    expect(de).toContain('<h1>Organisation</h1>');
    expect(de).not.toContain('<h2>Organisation</h2>');
  });

  it('puts consecutive narrow sections into one row (partials/section-row.hbs), rendered inColumn', () => {
    const base = input();
    const templates = fixtureTemplates();
    templates.partials['section-row'] = '<div class="row">{{#each cols}}<div class="col" data-w="{{sm}}/{{md}}/{{lg}}">{{{html}}}</div>{{/each}}</div>';
    templates.sections['article'] = '{{#if inColumn}}<p class="in">{{title}}</p>{{else}}<section>{{title}}</section>{{/if}}';
    const pages = new Map(base.pages);
    pages.set('scsw_vorstand', pg(['a-full', 'a-left', 'a-right', 'a-after'], { title: 'Vorstand' }));
    const sections = new Map(base.sections);
    const art = (title: string, colSize?: string): SectionDoc => ({ type: 'article', state: 'published', roleNeeded: 'public', tenants: ['scs'], title, colSize });
    sections.set('a-full', art('Voll', '12'));
    sections.set('a-left', art('Links', '12,6'));
    sections.set('a-right', art('Rechts', '12,6,4'));
    sections.set('a-after', art('Danach'));
    const de = fileOf(renderSite({ ...base, pages, sections, templates }).files, 'vorstand.html') ?? '';
    expect(de).toMatch(/<section>Voll<\/section>\s*<div class="row">/);
    expect(de).toContain('<div class="col" data-w="12/6/6"><p class="in">Links</p></div>');
    expect(de).toContain('<div class="col" data-w="12/6/4"><p class="in">Rechts</p></div></div>');
    expect(de).toMatch(/<\/div><\/div>\s*<section>Danach<\/section>/);
  });

  it('renders narrow sections as before without partials/section-row.hbs', () => {
    const base = input();
    const sections = new Map(base.sections);
    sections.set('s-plain', { ...(sections.get('s-plain') as SectionDoc), colSize: '12,6' });
    const de = fileOf(renderSite({ ...base, sections }).files, 'vorstand.html') ?? '';
    expect(de).toContain('Nur Deutsch');
    expect(de).not.toContain('class="row"');
  });

  it('skips archived nodes and draft sections', () => {
    const { files } = renderSite(input());
    expect(files.some((f) => f.path.includes('alt.html'))).toBe(false);
    expect(files.some((f) => f.content.includes('Entwurf geheim'))).toBe(false);
  });

  it('sanitizes rich text', () => {
    const de = fileOf(renderSite(input()).files, 'vorstand.html') ?? '';
    expect(de).toContain('<p>a</p>');
    expect(de).not.toContain('onclick');
    expect(de).not.toContain('<script>1');
  });

  it('keeps https, mailto and tel links and drops javascript ones', () => {
    expect(sanitize('<a href="tel:+41441234567">t</a>')).toContain('href="tel:+41441234567"');
    expect(sanitize('<a href="mailto:a@b.ch">m</a>')).toContain('href="mailto:a@b.ch"');
    expect(sanitize('<a href="javascript:alert(1)">j</a>')).not.toContain('javascript:');
  });

  it('escapes plain text', () => {
    const i = input();
    (i.site.nav[0] as WebsiteNode).label = '<b>Vorstand</b>';
    const de = fileOf(renderSite(i).files, 'vorstand.html') ?? '';
    expect(de).toContain('&lt;b&gt;Vorstand&lt;/b&gt;');
  });

  it('does not reach prototypes from a template', () => {
    const i = input();
    i.templates.layout = '<p id="x">{{constructor.constructor}}|{{site.constructor.name}}|{{lookup this "__proto__"}}</p>';
    const { files, problems } = renderSite(i);
    expect(problems).toEqual([]);
    expect(fileOf(files, 'index.html')).toBe('<p id="x">||</p>');
  });

  it('has no log helper', () => {
    const i = input();
    i.templates.layout = '{{log this}}';
    const { files, problems } = renderSite(i);
    expect(files).toEqual([]);
    expect(problems[0].code).toBe('renderFailed');
  });

  it('renders the fixed pages once per language', () => {
    const { files } = renderSite(input());
    expect(fileOf(files, 'news-artikel.html')).toContain('class="news-article" data-lang="de"');
    expect(fileOf(files, 'en/news-artikel.html')).toContain('data-lang="en"');
  });

  it('renders a fixed page at its own slug', () => {
    const i = input();
    i.templates.manifest.fixedPages = [{ name: 'news-artikel', slug: 'impressum' }];
    const { files, problems } = renderSite(i);
    expect(problems).toEqual([]);
    expect(fileOf(files, 'impressum.html')).toContain('class="news-article" data-lang="de"');
    expect(fileOf(files, 'en/impressum.html')).toContain('data-lang="en"');
    expect(fileOf(files, 'news-artikel.html')).toBeUndefined();
  });

  it('gives a fixed page its manifest title and description', () => {
    const i = input();
    i.templates.manifest.fixedPages = [{ name: 'news-artikel', slug: 'news-artikel', title: 'Artikel', description: 'Ein Artikel.' }];
    const { files, problems } = renderSite(i);
    expect(problems).toEqual([]);
    const html = fileOf(files, 'news-artikel.html') ?? '';
    expect(html).toContain('<title>Artikel – Fixture Club</title>');
    expect(html).toContain('<meta name="description" content="Ein Artikel.">');
  });

  it('writes a standalone fixed page as the whole document, without the layout', () => {
    const i = input();
    i.templates.manifest.fixedPages = [{ name: 'news-artikel', slug: 'news-artikel', standalone: true }];
    i.templates.pages['news-artikel'] = '<!doctype html><title>Solo</title><link rel="canonical" href="{{site.domain}}{{page.url}}">';
    const { files, problems } = renderSite(i);
    expect(problems).toEqual([]);
    expect(fileOf(files, 'news-artikel.html')).toBe('<!doctype html><title>Solo</title><link rel="canonical" href="https://example.org/news-artikel">');
    expect(fileOf(files, 'en/news-artikel.html')).toContain('https://example.org/en/news-artikel');
  });

  describe('an editable fixed page (manifest.fixedPages[].editable)', () => {
    const TEMPLATE = '{{#if cmsPage}}<div class="cms">{{{content}}}</div>{{else}}<h1>Vorgabe</h1>{{/if}}<div id="list" data-name="{{page.key}}" data-sections="{{sections.length}}"></div>';
    const bound = (page: Partial<PageModel> = {}, fixed: Partial<TemplateManifest['fixedPages'][number]> = {}): RenderInput => {
      const i = input({}, { nav: [node('n-news', 'news', 'scsw_news', { label: 'Alle', labelI18n: { en: 'All' } })] } as Partial<WebsiteModel>);
      i.pages.set('scsw_news', pg(['s-hero'], page));
      i.templates.manifest.legacyRedirects = [];
      i.templates.manifest.fixedPages = [{ name: 'news', slug: 'news', title: 'News', description: 'Vorgabetext', editable: true, ...fixed }];
      i.templates.pages['news'] = TEMPLATE;
      return i;
    };

    it('draws the sections of the tree page with its slug above the template body', () => {
      const { files, problems } = renderSite(bound({ title: 'Aktuelles', abstract: 'Was läuft' }));
      expect(problems).toEqual([]);
      const html = fileOf(files, 'news.html') ?? '';
      expect(html).toContain('Willkommen');
      expect(html).not.toContain('Vorgabe');
      expect(html).toContain('<title>Aktuelles – Fixture Club</title>');
      expect(html).toContain('<meta name="description" content="Was läuft">');
      expect(html).toContain('data-name="news" data-sections="1"');
      expect(fileOf(files, 'en/news.html')).toContain('Welcome');
      expect(files.filter((f) => f.path === 'news.html')).toHaveLength(1);
    });

    it('falls back to the manifest title and description, not to the menu label', () => {
      const html = fileOf(renderSite(bound()).files, 'news.html') ?? '';
      expect(html).toContain('<title>News – Fixture Club</title>');
      expect(html).toContain('<meta name="description" content="Vorgabetext">');
    });

    it('marks the page entry as current and lists it in sitemap.xml', () => {
      const { files } = renderSite(bound());
      expect(fileOf(files, 'news.html')).toContain('aria-current="page"');
      expect(fileOf(files, 'sitemap.xml')).toContain('<loc>https://example.org/news</loc>');
    });

    it('keeps the template heading without a tree page of its slug', () => {
      const i = bound();
      i.site.nav = [];
      const { files, problems } = renderSite(i);
      expect(problems).toEqual([]);
      expect(fileOf(files, 'news.html')).toContain('Vorgabe');
    });

    it('refuses a tree page on the slug of a fixed page that is not editable', () => {
      const { problems } = renderSite(bound({}, { editable: false }));
      expect(problems).toContainEqual({ code: 'slugDuplicate', detail: 'news' });
    });

    it('refuses an editable standalone page: it has no place for the sections', () => {
      const { problems } = renderSite(bound({}, { standalone: true }));
      expect(problems).toContainEqual({ code: 'slugDuplicate', detail: 'news' });
    });
  });

  it('lists every page and language in sitemap.xml', () => {
    const xml = fileOf(renderSite(input()).files, 'sitemap.xml') ?? '';
    expect(xml.match(/<url>/g)?.length).toBe(4);
    expect(xml).toContain('<loc>https://example.org/en/vorstand</loc>');
    expect(xml).toContain('hreflang="en" href="https://example.org/en/vorstand"');
    expect(xml).toContain('<loc>https://example.org/</loc>');
  });

  it('a hidden-only page is published but not in sitemap.xml and carries noindex', () => {
    const i = input();
    (i.site.nav as WebsiteNode[])[0].hidden = true;
    const { files, problems } = renderSite(i);
    expect(problems).toEqual([]);
    expect(fileOf(files, 'vorstand.html')).toContain('<meta name="robots" content="noindex">');
    expect(fileOf(files, 'en/vorstand.html')).toContain('noindex');
    expect(fileOf(files, 'index.html')).not.toContain('noindex');
    const xml = fileOf(files, 'sitemap.xml') ?? '';
    expect(xml).not.toContain('vorstand');
    expect(xml.match(/<url>/g)?.length).toBe(2);
  });

  it('withNoindex inserts once', () => {
    const once = withNoindex('<html><head><title>x</title></head></html>');
    expect(once).toBe('<html><head><meta name="robots" content="noindex"><title>x</title></head></html>');
    expect(withNoindex(once)).toBe(once);
    expect(withNoindex('<p>no head</p>')).toBe('<p>no head</p>');
  });

  it('points robots.txt at the sitemap', () => {
    expect(fileOf(renderSite(input()).files, 'robots.txt')).toContain('Sitemap: https://example.org/sitemap.xml');
  });

  it('writes a static stub per legacy path (no inline script) and legacy-redirects.json with the key to slug map', () => {
    const files = renderSite(input()).files;
    const stub = fileOf(files, 'seite.html') ?? '';
    expect(stub).toContain('<script src="/assets/legacy-redirect.js"></script>');
    expect(stub.match(/<script/g)).toHaveLength(1);
    const map = JSON.parse(fileOf(files, 'legacy-redirects.json') ?? '{}');
    expect(map['seite.html']['scsw_vorstand']).toBe('/vorstand');
    // the stub also exists below each language dir (relative seite.html?key=… on /en/…)
    expect(fileOf(files, 'en/seite.html')).toBe(stub);
    expect(fileOf(files, 'legacy-redirects.json')).toBeDefined();
    expect(files.filter((f) => f.path.endsWith('legacy-redirects.json'))).toHaveLength(1);
  });

  it('returns the validation problems and renders nothing', () => {
    const i = input({}, { homePageKey: '' });
    const { files, problems } = renderSite(i);
    expect(files).toEqual([]);
    expect(problems.map((p) => p.code)).toContain('homeMissing');
  });

  it('turns a broken template into renderFailed', () => {
    const i = input();
    i.templates.sections['article'] = '{{#if title}}unclosed';
    const { files, problems } = renderSite(i);
    expect(files).toEqual([]);
    expect(problems).toHaveLength(1);
    expect(problems[0].code).toBe('renderFailed');
    expect(problems[0].detail).toContain('sections/article.hbs');
  });

  it('names the page and section of a runtime error', () => {
    const i = input();
    i.templates.sections['article'] = '{{missingHelper title}}';
    const { files, problems } = renderSite(i);
    expect(files).toEqual([]);
    expect(problems).toContainEqual(expect.objectContaining({ code: 'renderFailed', pageKey: 'scsw_vorstand', sectionKey: 's-board-@TID@' }));
    expect(problems[0].detail).toContain('sections/article.hbs');
  });

  it('skips archived and foreign-tenant sections without templateMissing', () => {
    const i = input();
    (i.pages.get('scsw_vorstand') as PageModel).sections.push('s-arch', 's-foreign');
    i.sections.set('s-arch', { type: 'weird', state: 'published', roleNeeded: 'public', tenants: ['scs'], isArchived: true, title: 'Archiviert geheim' });
    i.sections.set('s-foreign', { type: 'article', state: 'published', roleNeeded: 'public', tenants: ['other'], title: 'Fremd geheim' });
    const { files, problems } = renderSite(i);
    expect(problems).toEqual([]);
    expect(files.some((f) => f.content.includes('Archiviert geheim') || f.content.includes('Fremd geheim'))).toBe(false);
  });

  it('renders only servable nested accordion sections', () => {
    const i = input();
    i.templates.manifest.sectionTypes.push('accordion');
    i.templates.sections['accordion'] = '{{#each items}}<div>{{label}}:{{{content}}}</div>{{/each}}';
    (i.pages.get('scsw_vorstand') as PageModel).sections.push('s-acc');
    i.sections.set('s-acc', { type: 'accordion', state: 'published', roleNeeded: 'public', tenants: ['scs'], properties: { items: [
      { key: 'n-ok-@TID@', label: 'ok' }, { key: 'n-draft', label: 'draft' }, { key: 'n-arch', label: 'arch' }, { key: 'n-foreign', label: 'foreign' },
    ] } });
    i.sections.set('n-ok-scs', { state: 'published', roleNeeded: 'public', tenants: ['scs'], content: { htmlContent: '<p>Sichtbar</p>' } });
    i.sections.set('n-draft', { state: 'draft', tenants: ['scs'], content: { htmlContent: '<p>Entwurf geheim</p>' } });
    i.sections.set('n-arch', { state: 'published', roleNeeded: 'public', tenants: ['scs'], isArchived: true, content: { htmlContent: '<p>Archiv geheim</p>' } });
    i.sections.set('n-foreign', { state: 'published', roleNeeded: 'public', tenants: ['other'], content: { htmlContent: '<p>Fremd geheim</p>' } });
    const de = fileOf(renderSite(i).files, 'vorstand.html') ?? '';
    expect(de).toContain('<div>ok:<p>Sichtbar</p></div>');
    expect(de).toContain('<div>draft:</div>');
    expect(de).not.toMatch(/Entwurf geheim|Archiv geheim|Fremd geheim/);
  });

  it('refuses a site without domain', () => {
    const { files, problems } = renderSite(input({}, { domain: '' }));
    expect(files).toEqual([]);
    expect(problems).toEqual([{ code: 'domainMissing' }]);
  });
});

describe('sectionContexts', () => {
  it('adds the position on the page, the image-group and the per-type index', () => {
    const ctx = sectionContexts([
      { type: 'article', images: [] },
      { type: 'article', images: [{ url: 'a' }] },
      { type: 'album', images: [{ url: 'b' }] },
      { type: 'learning', locked: true },
      { type: 'learning', locked: false },
      { type: 'article', images: [{ url: 'c' }] },
      'not a record',
    ]);
    expect(ctx.map((c) => [c['sectionIndex'], c['albumIndex'], c['typeIndex']])).toEqual([
      [0, 0, 0],
      [1, 0, 1],
      [2, 1, 0],
      [3, 2, 0],
      [4, 2, 0],
      [5, 2, 2],
      [6, 3, 0],
    ]);
    expect(ctx[1]['type']).toBe('article');
    expect(ctx[6]['type']).toBeUndefined();
  });

  it('hands the indices to the section templates', () => {
    const base = input();
    const templates = { ...base.templates, sections: { ...base.templates.sections, article: '<i>{{sectionIndex}}:{{typeIndex}}</i>' } };
    const { files } = renderSite({ ...base, templates });
    expect(fileOf(files, 'vorstand.html')).toContain('<i>0:0</i>');
    expect(fileOf(files, 'vorstand.html')).toContain('<i>1:1</i>');
  });
});


describe('renderSite with a home layout (manifest.homeLayout)', () => {
  const pub = (type: string, extra: Partial<SectionDoc> = {}): SectionDoc => ({ type, state: 'published', roleNeeded: 'public', tenants: ['scs'], ...extra });

  function homeInput(): RenderInput {
    const i = input();
    i.templates.manifest = { ...i.templates.manifest, homeLayout: 'pages/home', sectionTypes: ['article', 'hero', 'tiles', 'album'] };
    i.templates.layout = '{{#if home}}HOME{{/if}}{{{main}}}';
    i.templates.pages['home'] =
      '<main id="home">{{#each rows}}[{{kind}}|{{name}}|{{#if tinted}}T{{/if}}|{{#if variant}}V{{/if}}|'
      + '{{#if (eq kind "pair")}}{{#each sections}}{{type}};{{/each}}{{else}}{{{html}}}{{/if}}]{{/each}}</main>';
    i.templates.sections['home/article'] = '<a{{#if tinted}} t{{/if}}>{{title}}:{{albumIndex}}</a>';
    i.templates.sections['tiles'] = '<tiles/>';
    i.templates.sections['album'] = '{{#if images.length}}<g>{{albumIndex}}</g>{{/if}}';
    i.pages.set('scsw_home', pg(['h', 'a', 'stat', 'b', 'alb', 'empty', 'c']));
    i.sections.set('h', pub('hero', { name: 'Top', title: 'Hallo' }));
    i.sections.set('a', pub('article', { name: 'ueber-uns', title: 'A' }));
    i.sections.set('stat', pub('tiles', { name: 'zahlen', properties: { variant: 'stat', items: [{ value: '1' }] } }));
    i.sections.set('b', pub('article', { name: 'bild', title: 'B', properties: { images: [{ url: 'x.jpg' }] }, content: { htmlContent: '', position: 4 } as SectionDoc['content'] }));
    i.sections.set('alb', pub('album', { name: 'Album 1', properties: { images: [{ url: 'y.jpg' }] } }));
    i.sections.set('empty', pub('album', { name: 'leer' }));
    i.sections.set('c', pub('article', { name: 'c', title: 'C' }));
    return i;
  }

  it('renders the home page with the layout page template, rows and home section variants', () => {
    const { files, problems } = renderSite(homeInput());
    expect(problems).toEqual([]);
    const home = fileOf(files, 'index.html') ?? '';
    expect(home.startsWith('HOME<main id="home">')).toBe(true);
    const rows = [...home.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1].replace(/\s+/g, ' '));
    expect(rows).toEqual([
      expect.stringMatching(/^hero\|top\|\|\|<section class="hero" id="top">/),
      'pair|ueber-uns|||article;tiles;',
      'single|bild|T|V|<a t>B:0</a>',
      'single|album-1|||<g>0</g>',
      'single|c|T|V|<a t>C:1</a>',
    ]);
  });

  it('keeps the plain layout for every other page', () => {
    const { files } = renderSite(homeInput());
    const vorstand = fileOf(files, 'vorstand.html') ?? '';
    expect(vorstand.startsWith('HOME')).toBe(false);
    expect(vorstand).toContain('<section class="article"');
    expect(vorstand).not.toContain('<a');
  });

  it('counts image groups only for sections drawn by a generic template', () => {
    const i = homeInput();
    i.pages.set('scsw_home', pg(['b', 'alb', 'alb']));
    const home = fileOf(renderSite(i).files, 'index.html') ?? '';
    expect(home).toContain('<g>0</g>');
    expect(home).toContain('<g>1</g>');
  });

  it('reports a missing layout page template', () => {
    const i = homeInput();
    delete i.templates.pages['home'];
    const { files, problems } = renderSite(i);
    expect(files).toEqual([]);
    expect(problems).toContainEqual(expect.objectContaining({ code: 'templateMissing', detail: 'pages/home.hbs' }));
  });

  it('reports an invalid homeLayout', () => {
    const i = homeInput();
    i.templates.manifest.homeLayout = 'layout';
    const { problems } = renderSite(i);
    expect(problems).toContainEqual(expect.objectContaining({ code: 'templateMissing', detail: 'homeLayout "layout"' }));
  });

  it('renders the home page as before without homeLayout, ignoring the home variants', () => {
    const i = homeInput();
    delete i.templates.manifest.homeLayout;
    const home = fileOf(renderSite(i).files, 'index.html') ?? '';
    expect(home.startsWith('HOME')).toBe(false);
    expect(home).not.toContain('<a');
    expect(home).toContain('<section class="article" id="ueber-uns">');
  });
});

describe('renderSite with folder galleries (manifest.folderGalleries, spec bka-website-cms §5.1)', () => {
  const folderRow = (okey: string, parent: string, extra: Partial<FolderRow> = {}): FolderRow =>
    ({ okey, name: okey, title: '', description: '', parents: [parent], coverDocumentKey: '', isArchived: false, ...extra });
  const docRow = (okey: string, folderKeys: string[], extra: Partial<DocRow> = {}): DocRow => ({
    okey, folderKeys, fullPath: `tenant/bka/album/${okey}.jpg`, title: '', description: '', altText: '', credit: '',
    mimeType: 'image/jpeg', isArchived: false, ...extra,
  });
  /** bka-album → natur{fauna, flora, voegel}, berge{alpen}, usa (images, no sub folders) */
  const albumRows = (): { folders: FolderRow[]; docs: DocRow[] } => ({
    folders: [
      folderRow('natur', 'bka-album', { title: 'Natur', description: 'Pflanzen und Tiere', sortOrder: 1 }),
      folderRow('fauna', 'natur', { title: 'Fauna' }),
      folderRow('flora', 'natur', { title: 'Flora', description: 'Blumen' }),
      folderRow('voegel', 'natur', { title: 'Vögel' }),
      folderRow('berge', 'bka-album', { title: 'Berge', sortOrder: 2 }),
      folderRow('alpen', 'berge', { title: 'Alpen' }),
      folderRow('usa', 'bka-album', { title: 'USA', sortOrder: 3 }),
    ],
    docs: [
      docRow('fa1', ['fauna']),
      docRow('fl1', ['flora'], { title: 'Rose', altText: 'Eine Rose', credit: 'Bruno' }),
      docRow('fl2', ['flora']),
      docRow('vo1', ['voegel']),
      docRow('al1', ['alpen']),
      docRow('us1', ['usa']), docRow('us2', ['usa']),
    ],
  });
  const THEME_PAGE = [
    '<h1>{{theme.title}}</h1><p class="lede">{{theme.lede}}</p><span class="count">{{theme.count}}</span>',
    // `{{count}}` would call the count helper: a field named like a helper needs `this.`
    '{{#each galleries}}<a class="g" href="{{url}}" data-count="{{this.count}}"><img src="{{cover}}">{{title}}</a>{{/each}}',
    '{{#each otherThemes}}<a class="other" href="{{url}}">{{title}}</a>{{/each}}',
  ].join('');
  const GALLERY_PAGE = [
    '<h1>{{gallery.title}}</h1><p class="lede">{{gallery.lede}}</p><span class="count">{{gallery.count}}</span>',
    '{{#if theme}}<a class="theme" href="{{theme.url}}">{{theme.title}}</a>{{/if}}',
    '{{#if prev}}<a class="prev" href="{{prev.url}}">{{prev.title}}</a>{{/if}}',
    '{{#if next}}<a class="next" href="{{next.url}}">{{next.title}}</a>{{/if}}',
    '{{#each gallery.images}}<figure data-keys="{{#each this}}{{@key}};{{/each}}"><img src="{{src}}" srcset="{{srcset}}" alt="{{alt}}">',
    '<figcaption>{{title}}|{{description}}|{{credit}}</figcaption></figure>{{/each}}',
  ].join('');
  function galleryInput(rows = albumRows()): RenderInput {
    const templates = fixtureTemplates();
    templates.manifest = {
      ...templates.manifest,
      folderGalleries: { root: 'bka-album', themePath: 'thema', themePage: 'pages/thema', galleryPath: 'galerie', galleryPage: 'pages/galerie' },
    };
    templates.pages['thema'] = THEME_PAGE;
    templates.pages['galerie'] = GALLERY_PAGE;
    return input({ templates, folders: rows, imageUrl: (p) => `https://img.example/${p}?auto=compress` });
  }

  it('renders thema/natur.html and galerie/flora.html', () => {
    const { files, problems } = renderSite(galleryInput());
    expect(problems).toEqual([]);
    const theme = fileOf(files, 'thema/natur.html') ?? '';
    expect(theme).toContain('<h1>Natur</h1>');
    expect(theme).toContain('<p class="lede">Pflanzen und Tiere</p>');
    expect(theme).toContain('<span class="count">4</span>');
    expect(theme).toContain('<a class="g" href="/galerie/flora" data-count="2"><img src="https://img.example/tenant/bka/album/fl1.jpg?auto&#x3D;compress">Flora</a>');
    expect(theme).toContain('<a class="other" href="/thema/berge">Berge</a>');
    expect(theme).not.toContain('class="other" href="/thema/natur"');
    expect(theme).toContain('<title>Natur – Fixture Club</title>');
    expect(theme).toContain('<meta name="description" content="Pflanzen und Tiere">');
    expect(theme).toContain('href="https://example.org/thema/natur"');
    const gallery = fileOf(files, 'galerie/flora.html') ?? '';
    expect(gallery).toContain('<h1>Flora</h1>');
    expect(gallery).toContain('<span class="count">2</span>');
    expect(gallery).toContain('src="https://img.example/tenant/bka/album/fl1.jpg?auto&#x3D;compress"');
    expect(gallery).toContain('srcset="https://img.example/tenant/bka/album/fl1.jpg?auto&#x3D;compress&amp;w&#x3D;400 400w');
    expect(gallery).toContain('1600w"');
    expect(gallery).toContain('alt="Eine Rose"');
    expect(gallery).toContain('<figcaption>Rose||Bruno</figcaption>');
    // German only: no language copies
    expect(files.some((f) => f.path.startsWith('en/thema') || f.path.startsWith('en/galerie'))).toBe(false);
    expect(fileOf(files, 'galerie/usa.html')).toBeDefined();
    expect(fileOf(files, 'thema/berge.html')).toBeDefined();
  });

  it('hands a template only src, srcset, alt, title, description and credit per image', () => {
    const gallery = fileOf(renderSite(galleryInput()).files, 'galerie/flora.html') ?? '';
    expect(gallery).toContain('data-keys="src;srcset;alt;title;description;credit;"');
    expect(gallery).not.toContain('folderKeys');
    expect(gallery).not.toContain('mimeType');
  });

  it('gallery page has theme, prev and next cyclic', () => {
    const { files } = renderSite(galleryInput());
    const flora = fileOf(files, 'galerie/flora.html') ?? '';
    expect(flora).toContain('<a class="theme" href="/thema/natur">Natur</a>');
    expect(flora).toContain('<a class="prev" href="/galerie/fauna">Fauna</a>');
    expect(flora).toContain('<a class="next" href="/galerie/voegel">Vögel</a>');
    const voegel = fileOf(files, 'galerie/voegel.html') ?? '';
    expect(voegel).toContain('<a class="next" href="/galerie/fauna">Fauna</a>');
    const fauna = fileOf(files, 'galerie/fauna.html') ?? '';
    expect(fauna).toContain('<a class="prev" href="/galerie/voegel">Vögel</a>');
    // a theme with a single gallery: no neighbours
    const alpen = fileOf(files, 'galerie/alpen.html') ?? '';
    expect(alpen).toContain('<a class="theme" href="/thema/berge">Berge</a>');
    expect(alpen).not.toContain('class="prev"');
    expect(alpen).not.toContain('class="next"');
  });

  it('prev and next follow the theme gallery order (sortOrder), not the alphabet', () => {
    const rows = albumRows();
    // Vögel first, then Flora, then Fauna: the reverse of title and slug order
    rows.folders = rows.folders.map((f) =>
      f.okey === 'voegel' ? { ...f, sortOrder: 1 } : f.okey === 'flora' ? { ...f, sortOrder: 2 } : f.okey === 'fauna' ? { ...f, sortOrder: 3 } : f);
    const { files, problems } = renderSite(galleryInput(rows));
    expect(problems).toEqual([]);
    const link = (file: string, cls: string): string | undefined =>
      new RegExp(`<a class="${cls}" href="([^"]+)"`).exec(fileOf(files, file) ?? '')?.[1];
    expect(link('galerie/voegel.html', 'prev')).toBe('/galerie/fauna');
    expect(link('galerie/voegel.html', 'next')).toBe('/galerie/flora');
    expect(link('galerie/flora.html', 'prev')).toBe('/galerie/voegel');
    expect(link('galerie/flora.html', 'next')).toBe('/galerie/fauna');
    expect(link('galerie/fauna.html', 'prev')).toBe('/galerie/flora');
    expect(link('galerie/fauna.html', 'next')).toBe('/galerie/voegel');
    const theme = fileOf(files, 'thema/natur.html') ?? '';
    expect([...theme.matchAll(/<a class="g" href="([^"]+)"/g)].map((m) => m[1])).toEqual(['/galerie/voegel', '/galerie/flora', '/galerie/fauna']);
  });

  it('hands a template only the listed keys of theme, galleries[], otherThemes[] and the gallery page theme', () => {
    const i = galleryInput();
    i.templates.pages['thema'] = [
      '<p id="theme">{{#each theme}}{{@key}};{{/each}}</p>',
      '{{#each galleries}}<p class="gk">{{#each this}}{{@key}};{{/each}}</p>{{/each}}',
      '{{#each otherThemes}}<p class="ok">{{#each this}}{{@key}};{{/each}}</p>{{/each}}',
    ].join('');
    i.templates.pages['galerie'] = [
      '<p id="gallery">{{#each gallery}}{{@key}};{{/each}}</p>',
      '<p id="gtheme">{{#each theme}}{{@key}};{{/each}}</p>',
      '<p id="prev">{{#each prev}}{{@key}};{{/each}}</p><p id="next">{{#each next}}{{@key}};{{/each}}</p>',
    ].join('');
    const { files, problems } = renderSite(i);
    expect(problems).toEqual([]);
    const theme = fileOf(files, 'thema/natur.html') ?? '';
    expect(theme).toContain('<p id="theme">slug;title;lede;count;galleryCount;</p>');
    expect(theme.match(/<p class="gk">[^<]*<\/p>/g)).toEqual(Array(3).fill('<p class="gk">slug;title;count;cover;url;isTheme;</p>'));
    expect(theme.match(/<p class="ok">[^<]*<\/p>/g)).toEqual(['<p class="ok">slug;title;url;</p>']);
    const gallery = fileOf(files, 'galerie/flora.html') ?? '';
    expect(gallery).toContain('<p id="gallery">slug;title;lede;count;images;</p>');
    expect(gallery).toContain('<p id="gtheme">slug;title;url;</p>');
    expect(gallery).toContain('<p id="prev">title;url;</p><p id="next">title;url;</p>');
  });

  it('theme-less gallery has no theme/prev/next', () => {
    const usa = fileOf(renderSite(galleryInput()).files, 'galerie/usa.html') ?? '';
    expect(usa).toContain('<h1>USA</h1>');
    expect(usa).not.toContain('class="theme"');
    expect(usa).not.toContain('class="prev"');
    expect(usa).not.toContain('class="next"');
  });

  it('sitemap lists generated pages', () => {
    const xml = fileOf(renderSite(galleryInput()).files, 'sitemap.xml') ?? '';
    expect(xml).toContain('<loc>https://example.org/thema/natur</loc>');
    expect(xml).toContain('<loc>https://example.org/galerie/usa</loc>');
    expect(xml).not.toContain('https://example.org/en/thema');
    expect(xml).not.toContain('https://example.org/en/galerie');
    // 4 tree urls + 2 themes + 5 galleries
    expect(xml.match(/<url>/g)?.length).toBe(11);
  });

  it('site without folderGalleries is unchanged (existing fixtures)', () => {
    const before = renderSite(input());
    const after = renderSite(input({ folders: albumRows() }));
    expect(after).toEqual(before);
  });

  it('missing pages/galerie.hbs is templateMissing', () => {
    const i = galleryInput();
    delete i.templates.pages['galerie'];
    const { files, problems } = renderSite(i);
    expect(files).toEqual([]);
    expect(problems).toContainEqual({ code: 'templateMissing', detail: 'pages/galerie.hbs' });
  });

  it('folderSlugClash refuses the whole publish (no files)', () => {
    const rows = albumRows();
    rows.folders.push(folderRow('Flora', 'berge', { title: 'Flora 2' }));
    rows.docs.push(docRow('x1', ['Flora']));
    const { files, problems } = renderSite(galleryInput(rows));
    expect(files).toEqual([]);
    expect(problems).toEqual([{ code: 'folderSlugClash', detail: 'flora: flora, Flora' }]);
  });

  it('folderSlugInvalid refuses the whole publish, naming the folder', () => {
    const rows = albumRows();
    rows.folders.push(folderRow('Süd Afrika', 'bka-album'));
    rows.docs.push(docRow('sa1', ['Süd Afrika']));
    const { files, problems } = renderSite(galleryInput(rows));
    expect(files).toEqual([]);
    expect(problems).toEqual([{ code: 'folderSlugInvalid', detail: 'Süd Afrika' }]);
  });

  it('refuses a theme or gallery path equal to a language directory', () => {
    const i = galleryInput();
    i.templates.manifest = { ...i.templates.manifest, folderGalleries: { ...i.templates.manifest.folderGalleries!, galleryPath: 'en' } };
    const { files, problems } = renderSite(i);
    expect(files).toEqual([]);
    expect(problems).toContainEqual({ code: 'slugDuplicate', detail: 'folderGalleries.galleryPath "en"' });
  });

  it('image title/credit are escaped', () => {
    const rows = albumRows();
    rows.docs = rows.docs.map((d) => (d.okey === 'fl1' ? { ...d, title: '<b>Rose</b>', credit: '<script>x</script>', description: 'a & b' } : d));
    rows.folders = rows.folders.map((f) => (f.okey === 'flora' ? { ...f, title: '<i>Flora</i>' } : f));
    const { files, problems } = renderSite(galleryInput(rows));
    expect(problems).toEqual([]);
    const gallery = fileOf(files, 'galerie/flora.html') ?? '';
    expect(gallery).toContain('&lt;b&gt;Rose&lt;/b&gt;|a &amp; b|&lt;script&gt;x&lt;/script&gt;');
    expect(gallery).toContain('<h1>&lt;i&gt;Flora&lt;/i&gt;</h1>');
    expect(gallery).not.toContain('<script>x</script>');
    expect(gallery).not.toContain('<b>Rose</b>');
  });
});

describe('imgixSrcset', () => {
  it('lists the widths 400, 800 and 1600, joining the query with & or ?', () => {
    expect(imgixSrcset('https://x.imgix.net/a.jpg?auto=compress')).toBe(
      'https://x.imgix.net/a.jpg?auto=compress&w=400 400w, https://x.imgix.net/a.jpg?auto=compress&w=800 800w, https://x.imgix.net/a.jpg?auto=compress&w=1600 1600w',
    );
    expect(imgixSrcset('https://x.imgix.net/a.svg')).toBe('https://x.imgix.net/a.svg?w=400 400w, https://x.imgix.net/a.svg?w=800 800w, https://x.imgix.net/a.svg?w=1600 1600w');
    expect(imgixSrcset('')).toBe('');
  });
});
