/**
 * The generated theme and gallery pages of a site with `manifest.folderGalleries` (spec 2026-12-12
 * bka-website-cms §5.1): what buildFolderGalleries found, turned into one page per theme
 * (`<themePath>/<slug>`) and per gallery (`<galleryPath>/<slug>`) with the template context of
 * pages/<themePage>.hbs and pages/<galleryPage>.hbs. Pure; render-site draws them (German only).
 *
 * A template only ever sees the public cut of an image (src, srcset, alt, title, description, credit):
 * the doc rows' folderKeys, mimeType and isArchived stay here.
 */
import type { FolderGalleries, PublicGallery } from './folder-galleries';
import type { FolderGalleriesManifest } from './publish-validation';
import type { GalleryPageExtra, ThemePageExtra } from './render-context';

/** The widths of an imgix `srcset`. */
const SRCSET_WIDTHS = [400, 800, 1600];

/** A responsive `srcset` of an imgix url (as RenderInput.imageUrl returns it): widths 400, 800, 1600; '' for ''. */
export function imgixSrcset(url: string): string {
  if (!url) return '';
  const sep = url.includes('?') ? '&' : '?';
  return SRCSET_WIDTHS.map((w) => `${url}${sep}w=${w} ${w}w`).join(', ');
}

export interface FolderGalleryPage {
  /** output path without `.html`, e.g. 'thema/natur' */
  file: string;
  /** site path, e.g. '/thema/natur' */
  path: string;
  /** the page template (manifest page name without `pages/`), e.g. 'thema' */
  template: string;
  title: string;
  /** the meta description */
  lede: string;
  extra: ThemePageExtra | GalleryPageExtra;
}

/** The page name of a manifest page entry ('pages/thema' → 'thema'). */
export const manifestPageName = (page: string): string => page.replace(/^pages\//, '');

export function folderGalleryPages(fg: FolderGalleries, manifest: FolderGalleriesManifest, imageUrl: (path: string) => string): FolderGalleryPage[] {
  const themeUrl = (slug: string): string => `/${manifest.themePath}/${slug}`;
  const galleryUrl = (slug: string): string => `/${manifest.galleryPath}/${slug}`;
  const bySlug = new Map(fg.galleries.map((g) => [g.slug, g]));
  const out: FolderGalleryPage[] = [];

  for (const t of fg.themes) {
    const galleries = t.gallerySlugs.flatMap((s) => {
      const g = bySlug.get(s);
      return g ? [{ slug: g.slug, title: g.title, count: g.count, cover: imageUrl(g.cover), url: galleryUrl(g.slug) }] : [];
    });
    out.push({
      file: `${manifest.themePath}/${t.slug}`,
      path: themeUrl(t.slug),
      template: manifestPageName(manifest.themePage),
      title: t.title,
      lede: t.lede,
      extra: {
        theme: { slug: t.slug, title: t.title, lede: t.lede, count: t.count },
        galleries,
        otherThemes: fg.themes.filter((o) => o.slug !== t.slug).map((o) => ({ slug: o.slug, title: o.title, url: themeUrl(o.slug) })),
      },
    });
  }

  const themeOf = new Map(fg.themes.map((t) => [t.slug, t]));
  const link = (g: PublicGallery): { title: string; url: string } => ({ title: g.title, url: galleryUrl(g.slug) });
  for (const g of fg.galleries) {
    const theme = g.themeSlug !== undefined ? themeOf.get(g.themeSlug) : undefined;
    const siblings = theme ? theme.gallerySlugs.flatMap((s) => bySlug.get(s) ?? []) : [];
    const at = siblings.findIndex((s) => s.slug === g.slug);
    // neighbours within the theme, cyclic; none without theme or with a single gallery
    const neighbours = theme && siblings.length > 1 && at >= 0
      ? { prev: link(siblings[(at - 1 + siblings.length) % siblings.length]), next: link(siblings[(at + 1) % siblings.length]) }
      : {};
    out.push({
      file: `${manifest.galleryPath}/${g.slug}`,
      path: galleryUrl(g.slug),
      template: manifestPageName(manifest.galleryPage),
      title: g.title,
      lede: g.lede,
      extra: {
        gallery: {
          slug: g.slug, title: g.title, lede: g.lede, count: g.count,
          images: g.images.map((img) => {
            const src = imageUrl(img.path);
            return { src, srcset: imgixSrcset(src), alt: img.alt, title: img.title, description: img.description, credit: img.credit };
          }),
        },
        ...(theme ? { theme: { slug: theme.slug, title: theme.title, url: themeUrl(theme.slug) } } : {}),
        ...neighbours,
      },
    });
  }
  return out;
}
