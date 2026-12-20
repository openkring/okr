import type { PublicFooter } from './section-mapper';
import type { PageModel, WebsiteModel, WebsiteNode } from '@okr/shared-models';

import { langPath } from './render-helpers';
import { normalizeLang, pickText } from './section-mapper';
import { isAllowedLinkUrl, isExternalLinkUrl } from './website-link.util';

/** A nav or footer entry in one language. Archived nodes and their subtrees are left out. */
export interface NavItem {
  id: string;
  type: 'menu' | 'page' | 'link';
  /** the label in the render language, else German */
  label: string;
  /**
   * in the render language's directory ('/en/vorstand'); for a menu its optional own link
   * ('' when it has none); '' for an unsafe link or menu url
   */
  url: string;
  /** 'button' = the call-to-action link (e.g. Mitgliederbereich) */
  style: 'default' | 'button';
  /** an https link to another site: rendered with target="_blank" rel="noopener" */
  external: boolean;
  /** this entry (or, for a menu, one of its children) is the page being rendered */
  current: boolean;
  children: NavItem[];
}

export interface SiteContext {
  name: string;
  /** public origin without trailing slash, e.g. 'https://seeclub.org' */
  domain: string;
  /** the footer tagline in the render language */
  tagline: string;
}

export interface FooterContext {
  tagline: string;
  /** the footer columns: usually menus whose children are the links */
  items: NavItem[];
  /** the footer section the site names (`WebsiteModel.footerSectionKey`), mapped; absent = the template's own footer */
  section?: PublicFooter;
}

export interface PageContext {
  /** pages/{key}; for a fixed page its name, e.g. 'news-artikel' */
  key: string;
  /** '' for the home page */
  slug: string;
  /** site path in the render language, '/' or '/en/' for the home page */
  url: string;
  /** SEO title (page.title), else the nav label */
  title: string;
  subTitle: string;
  abstract: string;
  banner: { url: string; alt: string };
  /** the page's `description` meta tag, else its abstract */
  metaDescription: string;
}

export interface SectionContext {
  type: string;
  /** the resolved sections/{key} */
  key: string;
  /** output of sections/<type>.hbs */
  html: string;
}

export interface AlternateLink {
  lang: string;
  /** absolute url of the same page in that language */
  url: string;
}

/**
 * The context of `layout.hbs` (and of `pages/<name>.hbs` for a fixed page). Part 3 templates are
 * authored against this shape; see the header comment of render-site.ts.
 */
export interface TemplateContext {
  lang: string;
  languages: string[];
  site: SiteContext;
  nav: NavItem[];
  footer: FooterContext;
  page: PageContext;
  /** the page's published sections in order; empty for a fixed page (but see `cmsPage`) */
  sections: SectionContext[];
  /** the page body: every section's html joined, or the fixed page's rendered template */
  main: string;
  alternates: AlternateLink[];
  /** the page's first section is a colour band (isColorBand), its banner: page-banner.hbs is left out */
  ownBanner?: boolean;
  /** the page is a group's content page (`<groupKey>_content`, a la21staefa project page) */
  groupPage?: boolean;
  /** true on the home page when `main` comes from the manifest's homeLayout page template */
  home?: boolean;
  /**
   * pages/<name>.hbs of an editable fixed page only: a tree page with the same slug fills it. `page` is
   * that page (`page.key` stays the fixed page's name), `sections` are its sections, `content` their html.
   * The template draws them in place of its own heading. The layout still gets `sections: []`.
   */
  cmsPage?: boolean;
  content?: string;
  /** fixed pages only: the group pages of the tree, for the Termine filter (spec 1.165 EV4) */
  groups?: { key: string; label: string; slug: string }[];
}

/** A link to a generated theme or gallery page (site path, German only). */
export interface FolderPageLink {
  title: string;
  url: string;
}

/**
 * What a theme page (pages/<themePage>.hbs, manifest.folderGalleries) gets on top of the TemplateContext.
 * `count` is also a template helper, which wins over the field: write `{{theme.count}}` and, inside
 * `{{#each galleries}}`, `{{this.count}}` — a bare `{{count}}` silently renders 0.
 */
/** A tile of a theme page. cover: imgix url; url: '/<galleryPath>/<slug>' or, for a sub theme, '/<themePath>/<slug>'. */
export interface ThemePageTile { slug: string; title: string; count: number; cover: string; url: string; isTheme: boolean }

export interface ThemePageExtra {
  /** galleryCount: all galleries below the theme, its sub themes' included */
  theme: { slug: string; title: string; lede: string; count: number; galleryCount: number };
  /** the themes above it, outermost first ([] for a top-level theme): the breadcrumb between «Themen» and it */
  trail: (FolderPageLink & { slug: string })[];
  /** its own galleries, in folder order */
  galleries: ThemePageTile[];
  /** its sub themes, in folder order */
  subThemes: ThemePageTile[];
  /** its galleries and sub themes together, in folder order: the photo wall */
  tiles: ThemePageTile[];
  /** the other themes on the same level (same parent theme), in order */
  otherThemes: (FolderPageLink & { slug: string })[];
}

/** One image of a gallery page: the public cut only. src: imgix url; srcset: widths 400/800/1600. */
export interface GalleryPageImage {
  src: string;
  srcset: string;
  alt: string;
  title: string;
  description: string;
  credit: string;
}

/**
 * What a gallery page (pages/<galleryPage>.hbs) gets on top of the TemplateContext.
 * Write `{{gallery.count}}`, never a bare `{{count}}` (the `count` helper wins and renders 0).
 */
export interface GalleryPageExtra {
  gallery: { slug: string; title: string; lede: string; count: number; images: GalleryPageImage[] };
  /** its theme (direct parent); absent for a gallery without theme */
  theme?: FolderPageLink & { slug: string };
  /** the themes above its theme, outermost first ([] without theme or below a top-level theme) */
  trail: (FolderPageLink & { slug: string })[];
  /** neighbours within the theme, cyclic; absent without theme or with a single gallery */
  prev?: FolderPageLink;
  next?: FolderPageLink;
}

export type ThemePageContext = TemplateContext & ThemePageExtra;
export type GalleryPageContext = TemplateContext & GalleryPageExtra;

/** German first (the source, rendered at the root), then the site's other known languages. */
export function renderLanguages(site: WebsiteModel): string[] {
  const out = ['de'];
  for (const raw of site.languages ?? []) {
    const l = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (normalizeLang(l) === l && !out.includes(l)) out.push(l);
  }
  return out;
}

export function siteOrigin(site: WebsiteModel): string {
  return (site.domain ?? '').trim().replace(/\/+$/, '');
}

/** The site path of a page node: '/' for the home page, else '/<slug>'. */
export function nodePath(node: WebsiteNode, homePageKey: string): string {
  return node.pageKey && node.pageKey === homePageKey ? '/' : `/${node.slug ?? ''}`;
}

export function navItems(nodes: WebsiteNode[], site: WebsiteModel, lang: string, currentKey: string): NavItem[] {
  const out: NavItem[] = [];
  for (const n of nodes) {
    if (n.isArchived || n.hidden === true) continue;
    const children = navItems(n.children ?? [], site, lang, currentKey);
    let url = '';
    if (n.type === 'page') url = langPath(nodePath(n, site.homePageKey), lang);
    else if ((n.type === 'link' || n.type === 'menu') && isAllowedLinkUrl(n.url ?? '')) url = langPath((n.url ?? '').trim(), lang);
    out.push({
      id: n.id,
      type: n.type,
      label: pickText(n.label, n.labelI18n, lang),
      url,
      style: n.style === 'button' ? 'button' : 'default',
      external: n.type !== 'page' && isExternalLinkUrl(url, siteOrigin(site)),
      current: (n.type === 'page' && !!currentKey && n.pageKey === currentKey) || children.some((c) => c.current),
      children,
    });
  }
  return out;
}

export function pageContext(
  key: string,
  slug: string,
  path: string,
  page: PageModel | undefined,
  fallbackTitle: string,
  lang: string,
  imageUrl: (path: string) => string,
): PageContext {
  const description = page?.meta?.find((m) => m.name === 'description')?.content ?? '';
  return {
    key,
    slug,
    url: langPath(path, lang),
    title: page?.title || fallbackTitle,
    subTitle: page?.subTitle ?? '',
    abstract: page?.abstract ?? '',
    banner: { url: page?.bannerUrl ? imageUrl(page.bannerUrl) : '', alt: page?.bannerAltText ?? '' },
    metaDescription: description || page?.abstract || '',
  };
}

export function alternates(path: string, languages: string[], origin: string): AlternateLink[] {
  return languages.map((l) => ({ lang: l, url: `${origin}${langPath(path, l)}` }));
}
