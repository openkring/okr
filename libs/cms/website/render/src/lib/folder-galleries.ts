/**
 * Folder galleries (spec 2026-12-12 bka-website-cms §5.1): themes and galleries of a public website, built from
 * the album folder tree. Pure — the publish run loads the rows, the renderer draws the pages.
 *
 * Structure: up to MAX_FOLDER_DEPTH (3) levels below `root`, deeper is ignored. A folder at depth 1 or 2 with at
 * least one sub folder that yields a gallery is a theme (its own images are ignored); its sub folders become its
 * galleries and sub themes. Any other folder with at least one image is a gallery: below a theme it belongs to that
 * theme, at the top level it is a gallery without theme. Example: Natur (theme) → Afrika (sub theme) → Sambia.
 */

/** A `folders` row, coalesced by the loader. `parents` holds the direct parent only. */
export interface FolderRow {
  okey: string;
  name: string;
  title: string;
  description: string;
  parents: string[];
  sortOrder?: number;
  coverDocumentKey: string;
  /** personKey of the creator; only read when the manifest lists `ownerKeys` */
  ownerKey?: string;
  isArchived: boolean;
}

/** A `docs` row, coalesced by the loader (already scoped to the site's tenants). */
export interface DocRow {
  okey: string;
  folderKeys: string[];
  fullPath: string;
  title: string;
  description: string;
  altText: string;
  credit: string;
  mimeType: string;
  isArchived: boolean;
}

/** The narrowest public cut of an image: `path` is a storage path (the renderer maps it to an imgix url). */
export interface FolderGalleryImage {
  path: string;
  alt: string;
  title: string;
  description: string;
  credit: string;
}

export interface PublicGallery {
  slug: string;
  title: string;
  lede: string;
  count: number;
  /** storage path */
  cover: string;
  images: FolderGalleryImage[];
  /** the theme it belongs to (its direct parent); absent for a gallery without theme */
  themeSlug?: string;
}

export interface PublicTheme {
  slug: string;
  title: string;
  lede: string;
  /** sum over all galleries below it, its sub themes' included */
  count: number;
  /** storage path */
  cover: string;
  /** its own galleries, in folder order */
  gallerySlugs: string[];
  /** its sub themes, in folder order (only a top-level theme has any) */
  subThemeSlugs: string[];
  /** the theme it lies in; absent for a top-level theme */
  parentSlug?: string;
}

export interface FolderGalleryProblem {
  code: 'folderSlugInvalid' | 'folderSlugClash';
  /** folderSlugInvalid: the folder name; folderSlugClash: `<slug>: <name>, <name>…` */
  detail: string;
}

export interface FolderGalleries {
  /** a theme, then its sub themes, in home order */
  themes: PublicTheme[];
  /** in home order, a theme's galleries in their order after it */
  galleries: PublicGallery[];
  /** home order: themes and theme-less galleries mixed */
  top: { kind: 'theme' | 'gallery'; slug: string }[];
  problems: FolderGalleryProblem[];
}

// Twin of IMAGE_MIMETYPES (@okr/shared-constants) and of resolveMimeType (@okr/shared-util-core, file.util.ts):
// this lib may not import the util barrels (render.no-angular.spec) and resolveMimeType needs the `mime` package,
// so the image rule is mirrored here like parseRenderImageRef. folder-galleries.spec compares both with the
// originals; change them together.
export const RENDER_IMAGE_MIMETYPES: readonly string[] = ['image/png', 'image/jpg', 'image/jpeg', 'image/webp', 'image/gif', 'image/tiff', 'image/bmp'];

const IMAGE_EXTENSION_MIMETYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', tif: 'image/tiff', tiff: 'image/tiff', bmp: 'image/bmp',
};

/** The declared mime type, else the one of the file extension — for images only; any other extension gives ''. */
export function renderImageMimeType(path: string, declaredMimeType: string | undefined): string {
  if (declaredMimeType) return declaredMimeType;
  const ext = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  return IMAGE_EXTENSION_MIMETYPES[ext] ?? '';
}

// Twin of ALBUM_FOLDER_NAME_PATTERN (@okr/content-folder-util, album-folder-name.util.ts), which the app and
// file-sync apply to folder names below the album root (lower-cased here); change both together.
const SLUG_PATTERN = /^[a-z0-9-]+$/;
/** How many folder levels below the album root take part: theme → sub theme → gallery. */
export const MAX_FOLDER_DEPTH = 3;
const UPLOAD_PREFIX = /^[0-9a-z]{8}-/;
/** A title that is really a file name (`fauna01.jpg`) is never shown. */
const FILE_NAME_TITLE = /\.(jpe?g|png|webp|gif|tiff?|bmp|heic|heif|avif|svg)$/i;

const titleCollator = new Intl.Collator('de');
const fileNameCollator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });

/**
 * A storage path that may become an image URL: relative, no `..` segment, no scheme, backslash, query or fragment,
 * no control characters. The paths come from member-writable document rows, so they are checked again here.
 */
export function isSafeStoragePath(path: string): boolean {
  if (!isSafeStoragePathOnce(path)) return false;
  // a percent-encoded `..` or `/` must not slip through: the decoded form has to pass as well
  try {
    return path.includes('%') ? isSafeStoragePathOnce(decodeURIComponent(path)) : true;
  } catch {
    return false;
  }
}

function isSafeStoragePathOnce(path: string): boolean {
  if (!path || path.startsWith('/') || /[\\:?#]/.test(path)) return false;
  for (let i = 0; i < path.length; i++) if (path.charCodeAt(i) < 32) return false;
  return !path.split('/').some((seg) => seg === '..' || seg === '.' || seg === '');
}

function isImage(d: DocRow): boolean {
  return !d.isArchived && isSafeStoragePath(d.fullPath) && RENDER_IMAGE_MIMETYPES.includes(renderImageMimeType(d.fullPath, d.mimeType));
}

function fileNameOf(path: string): string {
  return (path.split('/').pop() ?? '').replace(UPLOAD_PREFIX, '');
}

function byFileName(a: DocRow, b: DocRow): number {
  return fileNameCollator.compare(fileNameOf(a.fullPath), fileNameOf(b.fullPath)) || (a.okey < b.okey ? -1 : a.okey > b.okey ? 1 : 0);
}

const hasOrder = (f: FolderRow): boolean => typeof f.sortOrder === 'number' && Number.isFinite(f.sortOrder);
const displayTitle = (f: FolderRow): string => f.title || f.name;

/** sortOrder ascending (absent after all numbered ones; 0 is a number), then title (German), then name, then okey. */
function byFolderOrder(a: FolderRow, b: FolderRow): number {
  const ao = hasOrder(a), bo = hasOrder(b);
  if (ao !== bo) return ao ? -1 : 1;
  if (ao && bo && a.sortOrder !== b.sortOrder) return (a.sortOrder as number) - (b.sortOrder as number);
  return titleCollator.compare(displayTitle(a), displayTitle(b)) || titleCollator.compare(a.name, b.name) || (a.okey < b.okey ? -1 : a.okey > b.okey ? 1 : 0);
}

function toImage(d: DocRow): FolderGalleryImage {
  const trimmed = d.title.trim();
  const title = FILE_NAME_TITLE.test(trimmed) ? '' : trimmed;
  return { path: d.fullPath, alt: d.altText || title || '', title, description: d.description, credit: d.credit };
}

/**
 * Depth of a folder below `root` (1 = top level, 2 = sub folder, …), walking the direct-parent chain through live
 * (not archived) folders only; undefined when the chain does not reach `root` (foreign root, archived ancestor, cycle).
 */
function depthUnder(root: string, f: FolderRow, live: Map<string, FolderRow>): number | undefined {
  let depth = 1;
  let parent = f.parents[0];
  const seen = new Set<string>([f.okey]);
  while (parent !== undefined) {
    if (parent === root) return depth;
    const p = live.get(parent);
    if (!p || seen.has(parent)) return undefined;
    seen.add(parent);
    depth++;
    parent = p.parents[0];
  }
  return undefined;
}

/**
 * `ownerKeys` (manifest.folderGalleries.ownerKeys): when non-empty, only folders created by one of these persons take
 * part — any member may create a folder below the album root, and unreviewed photos must not reach the public site.
 * A folder that does not qualify is treated as absent (its sub folders then no longer reach the root).
 */
export function buildFolderGalleries(root: string, folders: FolderRow[], docs: DocRow[], ownerKeys: readonly string[] = []): FolderGalleries {
  const problems: FolderGalleryProblem[] = [];
  const allowed = (f: FolderRow): boolean => ownerKeys.length === 0 || (!!f.ownerKey && ownerKeys.includes(f.ownerKey));
  const live = new Map(folders.filter((f) => !f.isArchived && f.okey !== root && allowed(f)).map((f) => [f.okey, f]));

  const images = docs.filter(isImage);
  const imagesOf = new Map<string, DocRow[]>();
  for (const d of images) {
    for (const key of new Set(d.folderKeys)) {
      const list = imagesOf.get(key);
      if (list) list.push(d);
      else imagesOf.set(key, [d]);
    }
  }
  for (const list of imagesOf.values()) list.sort(byFileName);

  const childrenOf = new Map<string, FolderRow[]>();
  for (const f of live.values()) {
    const depth = depthUnder(root, f, live);
    if (depth === undefined || depth > MAX_FOLDER_DEPTH) continue;
    const list = childrenOf.get(f.parents[0]);
    if (list) list.push(f);
    else childrenOf.set(f.parents[0], [f]);
  }
  for (const list of childrenOf.values()) list.sort(byFolderOrder);
  const tops = childrenOf.get(root) ?? [];

  const hasImages = (f: FolderRow): boolean => (imagesOf.get(f.okey)?.length ?? 0) > 0;
  const validSlug = (f: FolderRow): string | undefined => {
    const slug = f.name.toLowerCase();
    if (SLUG_PATTERN.test(slug)) return slug;
    problems.push({ code: 'folderSlugInvalid', detail: f.name });
    return undefined;
  };

  // Slug clashes per path prefix (galleries among galleries, themes among themes); the first in order wins.
  const clashes = new Map<string, { kind: 'theme' | 'gallery'; slug: string; names: string[] }>();
  const taken = (kind: 'theme' | 'gallery', slug: string, f: FolderRow, owners: Map<string, string>): boolean => {
    const first = owners.get(slug);
    if (first === undefined) {
      owners.set(slug, f.name);
      return false;
    }
    const id = `${kind}:${slug}`;
    const clash = clashes.get(id) ?? { kind, slug, names: [first] };
    clash.names.push(f.name);
    clashes.set(id, clash);
    return true;
  };
  const themeOwners = new Map<string, string>();
  const galleryOwners = new Map<string, string>();

  const gallery = (f: FolderRow, themeSlug?: string): PublicGallery | undefined => {
    const slug = validSlug(f);
    if (slug === undefined || taken('gallery', slug, f, galleryOwners)) return undefined;
    const list = imagesOf.get(f.okey) ?? [];
    // the cover must be an image of this very folder, never a foreign (possibly private) document
    const coverDoc = list.find((d) => d.okey === f.coverDocumentKey);
    return {
      slug, title: displayTitle(f), lede: f.description, count: list.length,
      cover: coverDoc ? coverDoc.fullPath : list[0].fullPath,
      images: list.map(toImage),
      ...(themeSlug !== undefined ? { themeSlug } : {}),
    };
  };

  /** Whether the folder at this depth would publish anything: images of its own, or a sub folder that does. */
  const yields = (f: FolderRow, depth: number): boolean =>
    hasImages(f) || (depth < MAX_FOLDER_DEPTH && (childrenOf.get(f.okey) ?? []).some((c) => yields(c, depth + 1)));

  type Built =
    | { kind: 'gallery'; gallery: PublicGallery; images: DocRow[] }
    | { kind: 'theme'; theme: PublicTheme; themes: PublicTheme[]; galleries: PublicGallery[]; images: DocRow[] };

  const build = (f: FolderRow, depth: number, parentSlug?: string): Built | undefined => {
    const kids = depth < MAX_FOLDER_DEPTH ? (childrenOf.get(f.okey) ?? []).filter((c) => yields(c, depth + 1)) : [];
    if (kids.length === 0) {
      if (!hasImages(f)) return undefined;
      const g = gallery(f, parentSlug);
      return g ? { kind: 'gallery', gallery: g, images: imagesOf.get(f.okey) ?? [] } : undefined;
    }
    const slug = validSlug(f);
    const themeOk = slug !== undefined && !taken('theme', slug, f, themeOwners);
    // the sub folders are built even under a refused theme, so their own problems are reported too
    const built = kids.map((c) => build(c, depth + 1, slug)).filter((b): b is Built => b !== undefined);
    if (!themeOk || slug === undefined || built.length === 0) return undefined;
    const subtreeGalleries = built.flatMap((b) => (b.kind === 'gallery' ? [b.gallery] : b.galleries));
    const images = built.flatMap((b) => b.images);
    // the cover must be an image of one of the theme's built galleries; else the first image of the first one
    const coverDoc = images.find((d) => d.okey === f.coverDocumentKey);
    const theme: PublicTheme = {
      slug, title: displayTitle(f), lede: f.description,
      count: subtreeGalleries.reduce((n, g) => n + g.count, 0),
      cover: coverDoc ? coverDoc.fullPath : images[0].fullPath,
      gallerySlugs: built.flatMap((b) => (b.kind === 'gallery' ? [b.gallery.slug] : [])),
      subThemeSlugs: built.flatMap((b) => (b.kind === 'theme' ? [b.theme.slug] : [])),
      ...(parentSlug !== undefined ? { parentSlug } : {}),
    };
    return {
      kind: 'theme', theme, galleries: subtreeGalleries, images,
      themes: [theme, ...built.flatMap((b) => (b.kind === 'theme' ? b.themes : []))],
    };
  };

  const themes: PublicTheme[] = [];
  const galleries: PublicGallery[] = [];
  const top: FolderGalleries['top'] = [];
  for (const f of tops) {
    const b = build(f, 1);
    if (!b) continue;
    if (b.kind === 'theme') {
      themes.push(...b.themes);
      galleries.push(...b.galleries);
      top.push({ kind: 'theme', slug: b.theme.slug });
    } else {
      galleries.push(b.gallery);
      top.push({ kind: 'gallery', slug: b.gallery.slug });
    }
  }

  for (const c of clashes.values()) problems.push({ code: 'folderSlugClash', detail: `${c.slug}: ${c.names.join(', ')}` });
  return { themes, galleries, top, problems };
}
