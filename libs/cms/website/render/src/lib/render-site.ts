/**
 * The website renderer (design §7.4, §8, §10.1): website tree + pages + sections → static HTML per
 * language, plus sitemap.xml, robots.txt and the legacy redirect stubs. Runs in the publishWebsite
 * Cloud Function and in the developer preview/deploy scripts; Node-only, no Angular.
 *
 * Template set (per tenant website, `website.json` = TemplateManifest):
 *   layout.hbs              the page shell; gets a TemplateContext (render-context.ts)
 *   partials/<name>.hbs     `{{> nav}}`, `{{> footer}}`, … available in every template
 *   sections/<type>.hbs     one per manifest.sectionTypes entry; gets mapSection()'s output plus
 *                           its place on the page (sectionContexts: sectionIndex, albumIndex, typeIndex)
 *   pages/<name>.hbs        one per manifest.fixedPages entry ({ name, slug, title?, description?, standalone?, editable? }, rendered to <slug>.html); gets a TemplateContext (sections: []);
 *                           `standalone`: the output is the whole document, layout.hbs is skipped
 *                           `editable`: a page entry of the tree with the same slug fills the page: the
 *                           template gets `cmsPage: true`, that page, its `sections` and their html (`content`)
 *   sections/home/<type>.hbs optional homepage look of a section type (only with manifest.homeLayout)
 *   pages/<themePage>.hbs, pages/<galleryPage>.hbs  only with manifest.folderGalleries (spec bka-website-cms §5.1):
 *                           one page per theme / gallery of the album tree (folder-gallery-pages.ts), German only
 *
 * Home layout (manifest.homeLayout = 'pages/<name>'): the home page's `main` is pages/<name>.hbs,
 * rendered with the TemplateContext plus `rows` (HomeRow[], home-layout.ts): hero / pair / single
 * rows with `name` (anchor id), `tinted`, `variant` and the section contexts. Each hero/single
 * section is rendered with `sections/home/<type>.hbs` when present, else `sections/<type>.hbs`, and
 * gets `tinted` in its context; a pair (text article + stat tiles) is drawn by the page template
 * from `sections`. A row whose template renders only whitespace is left out and takes no tint slot.
 * There `albumIndex` counts only sections drawn by a generic template (a home variant registers no
 * image group). The layout gets `home: true`.
 *
 * Layout context (TemplateContext):
 *   {
 *     lang, languages,                       // 'en'; ['de', 'en'] — German first, at the root
 *     site: { name, domain, tagline },       // tagline in `lang`
 *     nav: NavItem[],                        // { id, type, label, url, style, current, children }
 *     footer: { tagline, items: NavItem[] }, // label/url per lang, archived nodes left out
 *     page: { key, slug, url, title, subTitle, abstract, banner: { url, alt }, metaDescription },
 *     sections: [{ type, key, html }],       // html = sections/<type>.hbs output, in page order
 *     main,                                  // the page body: sections joined, or the fixed page
 *     alternates: [{ lang, url }],           // absolute url of this page per language
 *   }
 * Theme page context: TemplateContext (sections: [], page.title, page.metaDescription = lede, de alternate only) plus
 *   theme { slug, title, lede, count }, galleries[] { slug, title, count, cover, url }, otherThemes[] { slug, title, url }.
 * Gallery page context: TemplateContext plus gallery { slug, title, lede, count, images[] { src, srcset, alt, title,
 *   description, credit } }, theme? { slug, title, url }, prev? / next? { title, url } (cyclic within the theme;
 *   absent without theme or with a single gallery). cover / src are imgix urls (`imageUrl`), srcset 400/800/1600 w.
 *   `count` is also a helper and wins over the field: write `{{theme.count}}`, `{{gallery.count}}` or, inside
 *   `{{#each galleries}}`, `{{this.count}}` — never a bare `{{count}}` (it silently renders 0).
 * Every template also gets `@lang` and `@year`. Helpers: `eq`, `url`, `t`, `year`, and the pure data
 * helpers `or`, `and`, `not`, `gt`, `add`, `sub`, `mod`, `startsWith`, `contains`, `initials`, `count`,
 * `runs`, `json` (render-helpers.ts).
 * Escaping is on: `{{x}}` is always safe; use `{{{x}}}` only for `main`, `sections.[].html` and a
 * section's sanitized rich text (`content`, accordion `items.[].content`).
 *
 * Output paths: German at the root (`index.html`, `vorstand.html`), other languages below their
 * code (`en/index.html`, `en/vorstand.html`); every active page node renders as `<slug>.html`, the
 * home page as `index.html`; fixed pages as `<name>.html` per language; generated theme / gallery pages as
 * `<themePath>/<slug>.html` / `<galleryPath>/<slug>.html` in German only, listed in sitemap.xml.
 *
 * All-or-nothing: validation problems, or any template/render error, return no files.
 */
import type { PageModel, WebsiteModel, WebsiteNode } from '@okr/shared-models';

import { editableFixedPage, publishedPageSections, resolveServableSection, validateForPublish, type PublishProblem, type TemplateManifest } from './publish-validation';
import {
  alternates,
  navItems,
  nodePath,
  pageContext,
  renderLanguages,
  siteOrigin,
  type SectionContext,
  type TemplateContext,
} from './render-context';
import { compileTemplate, createTemplateEnv, escapeXml, langPath, type RenderData, type RenderFn } from './render-helpers';
import { columnPairStarts, homeRowPlan, type HomeRow } from './home-layout';
import { sectionColumnWidths, sectionRows, type SectionColumnWidths } from './section-row';
import { isColorBand, mapFooter, mapSection, pickText, type PublicFooter, type PublicTile, type SanitizeFn, type SectionDoc } from './section-mapper';
import { groupPagesInTree, hiddenOnlyPageKeys } from './website-tree-read.util';
import type { PublicPerson } from './group-people';
import type { PublicContact } from './contact-source';
import type { PublicLocation } from './location-source';
import { buildFolderGalleries, type DocRow, type FolderRow } from './folder-galleries';
import { folderGalleryPages, manifestPageName, type FolderGalleryPage } from './folder-gallery-pages';
import { folderTileItems } from './folder-tiles';
import { groupTileItems, safeHexColor, type PublicGroup } from './group-tiles';

export interface TemplateSet {
  manifest: TemplateManifest;
  layout: string;
  /** partial name (e.g. 'nav') → source */
  partials: Record<string, string>;
  /** section type → source */
  sections: Record<string, string>;
  /** fixed page name (e.g. 'news-artikel') → source */
  pages: Record<string, string>;
}

export interface RenderInput {
  site: WebsiteModel;
  pages: Map<string, PageModel>;
  sections: Map<string, SectionDoc>;
  templates: TemplateSet;
  /** storage path → public image url (the page banner) */
  imageUrl: (path: string) => string;
  /** the rich-text sanitizer, built by the caller with createSanitizer(sanitizeHtml) */
  sanitize: SanitizeFn;
  /**
   * people source key (`peopleSourceKey`) → public persons, for people sections of type 'group'
   * (resolveGroupPeople) and 'responsibility' (resolveRolePeople)
   */
  people?: ReadonlyMap<string, PublicPerson[]>;
  /** group key → what its card shows, for tiles sections with source 'groups' (loaded only when one exists) */
  groups?: ReadonlyMap<string, PublicGroup>;
  /** contact source key (`contactSourceKey`) → org / person data of the contact sections (spec 1.214 §5.7) */
  contacts?: ReadonlyMap<string, PublicContact>;
  /** location key → name and position for zoom heroes and maps (spec 1.216 §4.3); a missing key falls back to the section's snapshot */
  locations?: ReadonlyMap<string, PublicLocation>;
  /** the album rows of manifest.folderGalleries (spec bka-website-cms §5.1); loaded only when the manifest has the block */
  folders?: { folders: FolderRow[]; docs: DocRow[] };
}

export interface RenderedFile {
  /** relative to the hosting root, e.g. 'index.html', 'en/vorstand.html', 'sitemap.xml' */
  path: string;
  content: string;
}

export interface RenderResult {
  files: RenderedFile[];
  problems: PublishProblem[];
}

const SLUG = /^[a-z0-9-]+$/;
const LEGACY_KEY = /^[\w-]+$/;
const LEGACY_PATH = /^[\w-]+(\/[\w-]+)*\.html$/;

/** A page to render: the home page (file 'index') or an active page node (file = slug). */
interface PageEntry {
  key: string;
  file: string;
  /** site path in German */
  path: string;
  node?: WebsiteNode;
}

interface Compiled {
  layout: RenderFn;
  sections: Map<string, RenderFn>;
  pages: Map<string, RenderFn>;
  /** partials/section-pair.hbs ({ name, left, right }): the two-column row of a text article + form */
  pair?: RenderFn;
  /** partials/section-row.hbs ({ cols: [{ html, sm, md, lg }] }): consecutive sections narrower than the page, side by side */
  row?: RenderFn;
}

function activePageNodes(nodes: WebsiteNode[], out: WebsiteNode[] = []): WebsiteNode[] {
  for (const n of nodes) {
    if (n.isArchived) continue;
    if (n.type === 'page' && n.pageKey) out.push(n);
    activePageNodes(n.children ?? [], out);
  }
  return out;
}

function pageEntries(site: WebsiteModel): PageEntry[] {
  const nodes = activePageNodes([...(site.nav ?? []), ...(site.footer ?? [])]);
  const home: PageEntry = { key: site.homePageKey, file: 'index', path: '/', node: nodes.find((n) => n.pageKey === site.homePageKey) };
  return [home, ...nodes.map((n) => ({ key: n.pageKey as string, file: n.slug ?? '', path: nodePath(n, site.homePageKey), node: n }))];
}

/**
 * The sections an accordion may show, as publicApi builds them: each item key resolved against the
 * site's tenants, servable sections only. Stored under the listed key (what mapSection looks up) and
 * the resolved key.
 */
function nestedSectionsOf(section: SectionDoc, tenants: string[], sections: Map<string, SectionDoc>): Map<string, SectionDoc> {
  const nested = new Map<string, SectionDoc>();
  if (section.type !== 'accordion') return nested;
  const items = (section.properties?.['items'] as { key?: unknown }[] | undefined) ?? [];
  for (const it of Array.isArray(items) ? items : []) {
    if (typeof it?.key !== 'string' || !it.key) continue;
    const found = resolveServableSection(it.key, tenants, sections);
    if (!found) continue;
    nested.set(it.key, found.section);
    nested.set(found.sectionKey, found.section);
  }
  return nested;
}

/**
 * The context of each `sections/<type>.hbs`: mapSection()'s output (a non-object counts as `{}`)
 * plus the section's place on the page, for markup whose ids/indices count across sections:
 *   sectionIndex  its position among the page's published sections (0-based)
 *   albumIndex    how many earlier sections have a non-empty `images` array — a page-wide image-group
 *                 number (e.g. a lightbox registry key). mapSection leaves an article's `images` empty
 *                 when it shows none. `countsAlbum(type)` false: that section type adds no group.
 *   typeIndex     how many earlier sections of the same `type` are not `locked`
 */
export function sectionContexts(mapped: unknown[], countsAlbum: (type: string) => boolean = () => true): Record<string, unknown>[] {
  let albums = 0;
  const perType = new Map<string, number>();
  return mapped.map((m, sectionIndex) => {
    const own = m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : {};
    const type = typeof own['type'] === 'string' ? own['type'] : '';
    const context = { ...own, sectionIndex, albumIndex: albums, typeIndex: perType.get(type) ?? 0 };
    if (Array.isArray(own['images']) && own['images'].length > 0 && countsAlbum(type)) albums++;
    if (own['locked'] !== true) perType.set(type, (perType.get(type) ?? 0) + 1);
    return context;
  });
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function compileAll(templates: TemplateSet): Compiled {
  const hbs = createTemplateEnv();
  for (const [name, source] of Object.entries(templates.partials)) {
    compileTemplate(hbs, `partials/${name}.hbs`, source); // syntax check, named
    hbs.registerPartial(name, source);
  }
  const compileEach = (dir: string, set: Record<string, string>): Map<string, RenderFn> =>
    new Map(Object.entries(set).map(([name, source]) => [name, compileTemplate(hbs, `${dir}/${name}.hbs`, source)]));
  return {
    layout: compileTemplate(hbs, 'layout.hbs', templates.layout),
    sections: compileEach('sections', templates.sections),
    pages: compileEach('pages', templates.pages),
    pair: templates.partials['section-pair'] === undefined ? undefined : compileTemplate(hbs, 'partials/section-pair.hbs', templates.partials['section-pair']),
    row: templates.partials['section-row'] === undefined ? undefined : compileTemplate(hbs, 'partials/section-row.hbs', templates.partials['section-row']),
  };
}

const filePath = (lang: string, file: string): string => (lang === 'de' ? `${file}.html` : `${lang}/${file}.html`);

/** The static legacy page: no inline script (CSP), /assets/legacy-redirect.js does the redirect. */
const LEGACY_STUB = [
  '<!doctype html>',
  '<html lang="de"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Weiterleitung</title>',
  '<noscript><meta http-equiv="refresh" content="0; url=/"></noscript>',
  '<script src="/assets/legacy-redirect.js"></script></head><body><a href="/">Weiter zur Startseite</a></body></html>',
  '',
].join('\n');

/**
 * One static stub per legacy path plus legacy-redirects.json `{ "<from>": { "<key>": "/<slug>" } }`
 * (design §10.1), the stub in every language dir. The script reads `?key=` and `location.replace`s to the
 * mapped path (language-prefixed below a language dir). The map stays at the root.
 */
function legacyStubs(site: WebsiteModel, manifest: TemplateManifest, problems: PublishProblem[], languages: string[]): RenderedFile[] {
  const map: Record<string, Record<string, string>> = {};
  for (const { from, key } of manifest.legacyRedirects ?? []) {
    if (!LEGACY_PATH.test(from ?? '') || !LEGACY_KEY.test(key ?? '')) {
      problems.push({ code: 'renderFailed', detail: `legacyRedirects: ${JSON.stringify({ from, key })}` });
      continue;
    }
    const node = activePageNodes([...(site.nav ?? []), ...(site.footer ?? [])]).find((n) => n.pageKey === key);
    (map[from] ??= {})[key] = key === site.homePageKey || !node ? '/' : nodePath(node, site.homePageKey);
  }
  const paths = Object.keys(map);
  if (paths.length === 0) return [];
  // The stub also lives below every language dir: a relative `seite.html?key=…` on /en/… resolves to /en/seite.
  const stubs = paths.flatMap((path) => languages.map((lang) => ({ path: lang === 'de' ? path : `${lang}/${path}`, content: LEGACY_STUB })));
  return [...stubs, { path: 'legacy-redirects.json', content: JSON.stringify(map, null, 2) + '\n' }];
}

/** Marks a page as not for search engines: inserts a robots meta right after the opening head tag. */
export function withNoindex(html: string): string {
  if (/<meta\s+name=["']robots["']/i.test(html)) return html;
  return html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}<meta name="robots" content="noindex">`);
}

/** One `<url>` per page and language, each with its hreflang alternates; `germanOnly` paths get one `<url>` without. */
function sitemap(entries: PageEntry[], site: WebsiteModel, languages: string[], germanOnly: string[] = []): string {
  const origin = siteOrigin(site);
  const paths = [...new Set(entries.map((e) => e.path))];
  const urls = paths.flatMap((path) =>
    languages.map((lang) => {
      const links = alternates(path, languages, origin)
        .map((a) => `    <xhtml:link rel="alternate" hreflang="${escapeXml(a.lang)}" href="${escapeXml(a.url)}"/>`)
        .join('\n');
      return `  <url>\n    <loc>${escapeXml(origin + langPath(path, lang))}</loc>\n${links}\n  </url>`;
    }),
  );
  urls.push(...germanOnly.map((path) => `  <url>\n    <loc>${escapeXml(origin + path)}</loc>\n  </url>`));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n');
}

function robots(site: WebsiteModel): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin(site)}/sitemap.xml\n`;
}

/**
 * The footer section the site names (`footerSectionKey`), mapped for the layout's footer partial — only a
 * published footer section of one of the site's tenants; anything else keeps the template footer.
 */
export function siteFooterSection(site: WebsiteModel, sections: ReadonlyMap<string, SectionDoc>, tenants: string[]): PublicFooter | undefined {
  const key = site.footerSectionKey?.trim();
  const found = key ? resolveServableSection(key, tenants, sections as Map<string, SectionDoc>) : undefined;
  if (!found || found.section.type !== 'footer') return undefined;
  return mapFooter((found.section.properties ?? {}) as Record<string, unknown>);
}

/**
 * The theme and gallery pages of manifest.folderGalleries (none without the block). Pushes the folder problems
 * (folderSlugInvalid / folderSlugClash), a missing page template and a path that is a language directory
 * (`en/…` would mix with the English pages). A path equal to a tree page slug is fine (`galerie.html` and
 * `galerie/` coexist, spec §5.1); an exact file collision is still caught by the «two files» check.
 */
function folderGalleryPagesOf(input: RenderInput, compiled: Compiled, languages: string[], problems: PublishProblem[]): { pages: FolderGalleryPage[]; tiles: PublicTile[] } {
  const manifest = input.templates.manifest.folderGalleries;
  if (!manifest) return { pages: [], tiles: [] };
  let ok = true;
  for (const key of ['themePath', 'galleryPath'] as const) {
    if (!languages.includes(manifest[key])) continue;
    problems.push({ code: 'slugDuplicate', detail: `folderGalleries.${key} ${JSON.stringify(manifest[key])}` });
    ok = false;
  }
  for (const page of [manifest.themePage, manifest.galleryPage]) {
    if (compiled.pages.has(manifestPageName(page))) continue;
    problems.push({ code: 'templateMissing', detail: `${page}.hbs` });
    ok = false;
  }
  const rows = input.folders ?? { folders: [], docs: [] };
  const fg = buildFolderGalleries(albumRootOf(input.site, manifest), rows.folders, rows.docs, manifest.ownerKeys);
  problems.push(...fg.problems);
  if (!ok || fg.problems.length > 0) return { pages: [], tiles: [] };
  return { pages: folderGalleryPages(fg, manifest, input.imageUrl), tiles: folderTileItems(fg, manifest) };
}

/**
 * The folder whose tree the site publishes: the site's own `albumRootKey` (set in the app, read by the app and
 * file-sync for the folder name rule) wins over the template manifest's `folderGalleries.root`.
 */
export function albumRootOf(site: Pick<WebsiteModel, 'albumRootKey'>, manifest: { root: string }): string {
  const own = typeof site.albumRootKey === 'string' ? site.albumRootKey.trim() : '';
  return own && !/[/\s]/.test(own) ? own : manifest.root;
}

export function renderSite(input: RenderInput): RenderResult {
  const { site, pages, sections, templates, imageUrl, sanitize } = input;
  const validation = validateForPublish(site, pages, sections, templates.manifest);
  if (validation.length > 0) return { files: [], problems: validation };

  let compiled: Compiled;
  try {
    compiled = compileAll(templates);
  } catch (e) {
    return { files: [], problems: [{ code: 'renderFailed', detail: message(e) }] };
  }

  const problems: PublishProblem[] = [];
  const entries = pageEntries(site).filter((e) => {
    if (e.file === 'index' || SLUG.test(e.file)) return true;
    problems.push({ code: 'renderFailed', nodeId: e.node?.id, pageKey: e.key, detail: `slug ${JSON.stringify(e.file)}` });
    return false;
  });
  const fixedPages = templates.manifest.fixedPages.filter(({ name, slug }) => {
    if (SLUG.test(slug) && compiled.pages.has(name)) return true;
    problems.push({ code: 'templateMissing', detail: `pages/${name}.hbs` });
    return false;
  });
  const homeLayout = templates.manifest.homeLayout;
  let homePage: RenderFn | undefined;
  if (homeLayout !== undefined) {
    const name = /^pages\/([\w-]+)$/.exec(homeLayout)?.[1];
    homePage = name ? compiled.pages.get(name) : undefined;
    if (!name) problems.push({ code: 'templateMissing', detail: `homeLayout ${JSON.stringify(homeLayout)}` });
    else if (!homePage) problems.push({ code: 'templateMissing', detail: `pages/${name}.hbs` });
  }
  const homeVariant = (type: string): RenderFn | undefined => compiled.sections.get(`home/${type}`);
  const groupTiles = groupTileItems(groupPagesInTree(site.nav ?? []), input.groups, pages);
  // the content pages of the groups (a la21staefa project page): the layout styles their content (groupPage)
  const groupPageKeys = new Set(groupPagesInTree(site.nav ?? [], true).map((g) => `${g.key}_content`));
  const languages = renderLanguages(site);
  const tenants = site.tenants ?? [];
  const footerSection = siteFooterSection(site, sections, tenants);
  const year = new Date().getFullYear();
  const files: RenderedFile[] = [];
  const { pages: folderPages, tiles: folderTiles } = folderGalleryPagesOf(input, compiled, languages, problems);

  const layoutContext = (lang: string, key: string, path: string): Omit<TemplateContext, 'page' | 'sections' | 'main'> => ({
    lang,
    languages,
    site: { name: site.name ?? '', domain: siteOrigin(site), tagline: pickText(site.tagline, site.taglineI18n, lang) },
    nav: navItems(site.nav ?? [], site, lang, key),
    footer: { tagline: pickText(site.tagline, site.taglineI18n, lang), items: navItems(site.footer ?? [], site, lang, key), section: footerSection },
    alternates: alternates(path, languages, siteOrigin(site)),
  });

  // the group's card colour rides along (the Termine page colours an event's group label with it)
  const fixedGroups = groupPagesInTree(site.nav ?? []).map((g) => ({ ...g, color: safeHexColor(input.groups?.get(g.key)?.color) }));
  // editable fixed pages a tree page fills: rendered with that page, not a second time from the manifest
  const filled = new Set(entries.flatMap((e) => (e.file === 'index' ? [] : [editableFixedPage(fixedPages, e.file)?.name ?? ''])));

  const hiddenOnly = hiddenOnlyPageKeys(site);
  const renderLayout = (file: string, lang: string, context: TemplateContext, data: RenderData, pageKey: string): void => {
    try {
      const html = compiled.layout(context, data);
      files.push({ path: filePath(lang, file), content: hiddenOnly.has(pageKey) ? withNoindex(html) : html });
    } catch (e) {
      problems.push({ code: 'renderFailed', pageKey, detail: message(e) });
    }
  };

  for (const lang of languages) {
    const data: RenderData = { lang, year };
    for (const entry of entries) {
      const page = pages.get(entry.key);
      const rendered: SectionContext[] = [];
      const published = publishedPageSections(page, tenants, sections);
      const failed = new Set<number>();
      const asHome = entry.file === 'index' && homePage !== undefined;
      const contexts = sectionContexts(
        published.map(({ raw, sectionKey, section }, i) => {
          try {
            return mapSection(sectionKey, section, nestedSectionsOf(section, tenants, sections), sanitize, lang, input.people, groupTiles, input.contacts, input.locations, folderTiles);
          } catch (e) {
            failed.add(i);
            problems.push({ code: 'renderFailed', pageKey: entry.key, sectionKey: raw, detail: message(e) });
            return undefined;
          }
        }),
        asHome ? (type) => !homeVariant(type) : undefined,
      );
      if (asHome) {
        const ok = published.flatMap(({ raw, sectionKey, section }, i) => {
          if (failed.has(i)) return [];
          const type = section.type ?? 'article';
          if (!homeVariant(type) && !compiled.sections.has(type)) {
            problems.push({ code: 'templateMissing', pageKey: entry.key, sectionKey: raw, detail: type });
            return [];
          }
          return [{ raw, sectionKey, type, context: contexts[i] }];
        });
        const rows: HomeRow[] = [];
        let drawn = 0;
        for (const plan of homeRowPlan(ok.map((s) => s.context))) {
          const items = plan.sections.map((c) => ok.find((s) => s.context === c) as (typeof ok)[number]);
          const tinted = plan.kind !== 'hero' && drawn % 2 === 1;
          if (plan.kind === 'pair') {
            drawn++;
            rows.push({ ...plan, tinted, variant: false, html: '' });
            rendered.push(...items.map((s) => ({ type: s.type, key: s.sectionKey, html: '' })));
            continue;
          }
          const [s] = items;
          const variant = homeVariant(s.type);
          try {
            const html = (variant ?? (compiled.sections.get(s.type) as RenderFn))({ ...s.context, tinted }, data);
            if (!html.trim()) continue;
            if (plan.kind !== 'hero') drawn++;
            rows.push({ ...plan, tinted, variant: !!variant, html });
            rendered.push({ type: s.type, key: s.sectionKey, html });
          } catch (e) {
            problems.push({ code: 'renderFailed', pageKey: entry.key, sectionKey: s.raw, detail: message(e) });
          }
        }
        const base: TemplateContext = {
          ...layoutContext(lang, entry.key, entry.path),
          page: pageContext(entry.key, '', entry.path, page, entry.node ? pickText(entry.node.label, entry.node.labelI18n, lang) : '', lang, imageUrl),
          sections: rendered,
          main: '',
          home: true,
        };
        try {
          renderLayout(entry.file, lang, { ...base, main: (homePage as RenderFn)({ ...base, rows }, data) }, data, entry.key);
        } catch (e) {
          problems.push({ code: 'renderFailed', pageKey: entry.key, detail: message(e) });
        }
        continue;
      }
      // The title band — the page banner (partials/page-banner.hbs, drawn when no section is a hero) or a
      // leading hero section — already shows the title: the next section with the same title would repeat
      // it right below — drop that heading. A leading colour band (isColorBand: the header banner of a
      // la21staefa project page) is the page's banner, too: the layout then leaves page-banner.hbs out.
      const shown = contexts.map((_, i) => i).filter((i) => !failed.has(i));
      const hasHero = contexts.some((c) => c['type'] === 'hero');
      const leadBand = !hasHero && isColorBand(contexts[shown[0]]);
      const leadHero = (hasHero && contexts[shown[0]]?.['type'] === 'hero') || leadBand;
      const nextShown = leadHero ? shown[1] : hasHero ? undefined : shown[0];
      if (nextShown !== undefined) {
        const next = contexts[nextShown];
        const same = (a: unknown, b: unknown): boolean =>
          typeof a === 'string' && typeof b === 'string' && !!a.trim() && a.trim().toLowerCase() === b.trim().toLowerCase();
        const bandTitle = leadHero
          ? contexts[shown[0]]['title']
          : page?.title || (entry.node ? pickText(entry.node.label, entry.node.labelI18n, lang) : '');
        if (same(next['title'], bandTitle)) contexts[nextShown] = { ...next, title: '' };
      }
      // a text article followed by a form becomes one two-column row (partials/section-pair.hbs);
      // both are rendered with `inColumn: true`, which drops their own section wrapper
      // consecutive sections narrower than the page (colSize) share one row (partials/section-row.hbs), each
      // rendered with `inColumn: true`; they never take part in a pair
      const rowOf = new Map<number, number[]>();
      if (compiled.row) {
        const runs = sectionRows(published.map(({ section }, i) => (failed.has(i) ? null
          : { type: contexts[i]['type'] ?? section.type, colSize: section.colSize, slideshow: contexts[i]['slideshow'],
              hasBlocks: contexts[i]['hasBlocks'], blocks: contexts[i]['blocks'] })));
        for (const run of runs) for (const i of run) rowOf.set(i, run);
      }
      const pairStarts = compiled.pair ? columnPairStarts(contexts.map((c, i) => (failed.has(i) || rowOf.has(i) ? {} : c))) : new Set<number>();
      const blocks: string[] = [];
      let pending: { name: string; left: string } | undefined;
      let rowRun: number[] | undefined;
      let rowCols: (SectionColumnWidths & { html: string })[] = [];
      const flushRow = (): void => {
        if (rowCols.length) blocks.push((compiled.row as RenderFn)({ cols: rowCols }, data));
        rowCols = [];
        rowRun = undefined;
      };
      published.forEach(({ raw, sectionKey, section }, i) => {
        if (failed.has(i)) return;
        const run = rowOf.get(i);
        if (run !== rowRun) flushRow();
        const type = section.type ?? 'article';
        const template = compiled.sections.get(type);
        if (!template) {
          problems.push({ code: 'templateMissing', pageKey: entry.key, sectionKey: raw, detail: type });
          return;
        }
        const inColumn = pairStarts.has(i) || pairStarts.has(i - 1) || run !== undefined;
        try {
          const html = template(inColumn ? { ...contexts[i], inColumn: true } : contexts[i], data);
          rendered.push({ type, key: sectionKey, html });
          if (run) {
            rowRun = run;
            rowCols.push({ html, ...sectionColumnWidths(section.colSize) });
          } else if (pairStarts.has(i)) {
            pending = { name: String(contexts[i]['name'] ?? ''), left: html };
          } else if (pending && pairStarts.has(i - 1)) {
            blocks.push((compiled.pair as RenderFn)({ name: pending.name, left: pending.left, right: html }, data));
            pending = undefined;
          } else {
            blocks.push(html);
          }
        } catch (e) {
          problems.push({ code: 'renderFailed', pageKey: entry.key, sectionKey: raw, detail: message(e) });
        }
      });
      flushRow();
      if (pending) blocks.push(pending.left); // the form failed: the article stands alone
      const label = entry.node ? pickText(entry.node.label, entry.node.labelI18n, lang) : '';
      const slug = entry.file === 'index' ? '' : entry.file;
      const fixed = editableFixedPage(fixedPages, slug);
      if (fixed) {
        // the menu label of such an entry is often «Alle»: the manifest's title and description come first.
        // page.key stays the fixed page's name, by which the layout loads the page script.
        const fixedPage = pageContext(fixed.name, slug, entry.path, page, fixed.title || label, lang, imageUrl);
        fixedPage.metaDescription = fixedPage.metaDescription || (fixed.description ?? '');
        const base: TemplateContext = { ...layoutContext(lang, entry.key, entry.path), page: fixedPage, sections: [], main: '', ownBanner: leadBand, groups: fixedGroups };
        try {
          const main = (compiled.pages.get(fixed.name) as RenderFn)({ ...base, sections: rendered, cmsPage: true, content: blocks.join('\n') }, data);
          renderLayout(entry.file, lang, { ...base, main }, data, entry.key);
        } catch (e) {
          problems.push({ code: 'renderFailed', pageKey: entry.key, detail: message(e) });
        }
        continue;
      }
      const context: TemplateContext = {
        ...layoutContext(lang, entry.key, entry.path),
        page: pageContext(entry.key, slug, entry.path, page, label, lang, imageUrl),
        sections: rendered,
        main: blocks.join('\n'),
        ownBanner: leadBand,
        groupPage: groupPageKeys.has(entry.key),
      };
      renderLayout(entry.file, lang, context, data, entry.key);
    }
    for (const { name, slug, title, description, standalone } of fixedPages) {
      if (filled.has(name)) continue;
      const path = `/${slug}`;
      const page = pageContext(name, slug, path, undefined, title ?? '', lang, imageUrl);
      page.metaDescription = description ?? '';
      const base: TemplateContext = {
        ...layoutContext(lang, '', path),
        page,
        sections: [],
        main: '',
        groups: fixedGroups,
      };
      try {
        const main = (compiled.pages.get(name) as RenderFn)(base, data);
        if (standalone) files.push({ path: filePath(lang, slug), content: main });
        else renderLayout(slug, lang, { ...base, main }, data, name);
      } catch (e) {
        problems.push({ code: 'renderFailed', pageKey: name, detail: message(e) });
      }
    }
  }

  // generated theme and gallery pages (manifest.folderGalleries): German only
  for (const fp of folderPages) {
    const data: RenderData = { lang: 'de', year };
    const page = pageContext(fp.template, fp.file, fp.path, undefined, fp.title, 'de', imageUrl);
    page.metaDescription = fp.lede;
    const base: TemplateContext = {
      ...layoutContext('de', '', fp.path),
      alternates: alternates(fp.path, ['de'], siteOrigin(site)),
      page,
      sections: [],
      main: '',
    };
    try {
      const main = (compiled.pages.get(fp.template) as RenderFn)({ ...base, ...fp.extra }, data);
      renderLayout(fp.file, 'de', { ...base, main }, data, fp.file);
    } catch (e) {
      problems.push({ code: 'renderFailed', pageKey: fp.file, detail: message(e) });
    }
  }

  files.push(...legacyStubs(site, templates.manifest, problems, languages));
  files.push({
    path: 'sitemap.xml',
    content: sitemap(entries.filter((e) => !hiddenOnly.has(e.key)), site, languages, folderPages.map((fp) => fp.path)),
  });
  files.push({ path: 'robots.txt', content: robots(site) });

  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.path)) problems.push({ code: 'renderFailed', detail: `two files at ${f.path}` });
    seen.add(f.path);
  }
  if (problems.length > 0) {
    const unique = [...new Map(problems.map((p) => [JSON.stringify(p), p])).values()];
    return { files: [], problems: unique };
  }
  return { files, problems: [] };
}
