import { MenuItemModel, PageModel, SectionModel } from '@okr/shared-models';

export const OFFLINE_PAGES_INDEX_VERSION = 1;
/** Directory of the saved page images within the offline area; never `files/`, whose sweep deletes unknown files. */
export const OFFLINE_PAGES_DIR = 'pages';
/** A background sync reads the pages again after this time (saves ship internet and Firestore reads). */
export const OFFLINE_PAGES_REFRESH_MS = 6 * 60 * 60 * 1000;
/** Average size of a 1600 px webp photo, for the estimate before the download. */
export const OFFLINE_PAGE_IMAGE_BYTES = 300 * 1024;
const IMAGE_PARAMS = 'auto=compress&fit=max&w=1600&fm=webp';
const IMAGE_PATH = /^tenant\/[^?#]+\.(jpe?g|png|webp|avif|heic|heif|gif|svg)$/i;
const FILE_PATTERN = /^[A-Za-z0-9._-]+\.(webp|gif|svg)$/;

/** One menu whose pages are saved on the device. */
export interface OfflinePagesMenu {
  label: string;
  pinnedAt: string;
  syncedAt: string;
  pages: string[];
  images: string[];
}

export interface OfflinePageImage {
  file: string;   // file name within OFFLINE_PAGES_DIR
  bytes: number;
}

export interface OfflinePagesIndex {
  version: 1;
  menus: Record<string, OfflinePagesMenu>;       // by menu item name
  images: Record<string, OfflinePageImage>;      // by storage path
}

export function emptyOfflinePagesIndex(): OfflinePagesIndex {
  return { version: OFFLINE_PAGES_INDEX_VERSION, menus: {}, images: {} };
}

/** The documents of the saved pages as read from the server: menu item name -> `collection/key` -> data. */
export type OfflinePageDocs = Record<string, Record<string, Record<string, unknown>>>;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Parses the stored documents; garbage, missing or other-version content yields none, and the next sync reads them again. */
export function parseOfflinePageDocs(json: string | undefined): OfflinePageDocs {
  if (!json) return {};
  try {
    const raw = JSON.parse(json) as { version?: number; menus?: unknown } | null;
    if (raw?.version !== OFFLINE_PAGES_INDEX_VERSION || !isRecord(raw.menus)) return {};
    return Object.fromEntries(Object.entries(raw.menus).filter(([, docs]) => isRecord(docs) && Object.values(docs).every(isRecord))) as OfflinePageDocs;
  } catch {
    return {};
  }
}

export function serializeOfflinePageDocs(menus: OfflinePageDocs): string {
  return JSON.stringify({ version: OFFLINE_PAGES_INDEX_VERSION, menus });
}

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(v => typeof v === 'string');

/** Parses a stored index; garbage, missing or other-version content yields an empty index. */
export function parseOfflinePagesIndex(json: string | undefined): OfflinePagesIndex {
  if (!json) return emptyOfflinePagesIndex();
  try {
    const raw = JSON.parse(json) as Partial<OfflinePagesIndex> | null;
    if (!raw || raw.version !== OFFLINE_PAGES_INDEX_VERSION) return emptyOfflinePagesIndex();
    return {
      version: OFFLINE_PAGES_INDEX_VERSION,
      menus: Object.fromEntries(Object.entries(raw.menus ?? {}).filter(([, m]) => isStringList(m?.pages) && isStringList(m?.images))),
      images: Object.fromEntries(Object.entries(raw.images ?? {}).filter(([, i]) => typeof i?.file === 'string' && FILE_PATTERN.test(i.file))),
    };
  } catch {
    return emptyOfflinePagesIndex();
  }
}

/** The menu items by name; a tenant's own copy (`<name>_<tenantId>`) wins over the shared original. */
function menuItemsByName(items: MenuItemModel[], tenantId: string): Map<string, MenuItemModel> {
  const byName = new Map<string, MenuItemModel>();
  for (const item of items) {
    if (!byName.has(item.name) || item.okey === `${item.name}_${tenantId}`) byName.set(item.name, item);
  }
  return byName;
}

/** The page a menu item opens (`/private/<pageId>/…`, `/public/<pageId>`), undefined for any other target. */
export function menuItemPageKey(item: MenuItemModel, tenantId: string): string | undefined {
  if (item.action !== 'navigate') return undefined;
  const key = /^\/?(?:private|public)\/([^/?#]+)/.exec(item.url ?? '')?.[1];
  return key?.replace(/@TID@/g, tenantId);
}

/** Every page at or below a menu item, in menu order, each once. Disabled and archived branches are skipped. */
export function menuPageKeys(items: MenuItemModel[], name: string, tenantId: string): string[] {
  const byName = menuItemsByName(items, tenantId);
  const visited = new Set<string>();
  const pages = new Set<string>();
  const visit = (itemName: string): void => {
    const item = byName.get(itemName);
    if (!item || visited.has(itemName) || item.isDisabled || item.isArchived) return;
    visited.add(itemName);
    const key = menuItemPageKey(item, tenantId);
    if (key) pages.add(key);
    (item.menuItems ?? []).forEach(visit);
  };
  visit(name);
  return [...pages];
}

/** The submenus of the main menu that contain at least one page: what «Seiten» offers. */
export function offlineMenuCandidates(items: MenuItemModel[], tenantId: string): MenuItemModel[] {
  const byName = menuItemsByName(items, tenantId);
  return (byName.get(`main_${tenantId}`)?.menuItems ?? [])
    .map(name => byName.get(name))
    .filter((item): item is MenuItemModel => !!item && (item.menuItems ?? []).length > 0
      && menuPageKeys(items, item.name, tenantId).length > 0);
}

/** The section keys a page or an accordion section refers to. */
export function pageSectionKeys(page: Pick<PageModel, 'sections'>, tenantId: string): string[] {
  return (page.sections ?? []).filter(k => !!k).map(k => k.replace(/@TID@/g, tenantId));
}

export function nestedSectionKeys(section: SectionModel, tenantId: string): string[] {
  if (section.type !== 'accordion') return [];
  return (section.properties?.items ?? []).map(i => i.key).filter(k => !!k).map(k => k.replace(/@TID@/g, tenantId));
}

/** Every stored image path anywhere in a page or section document, each once. */
export function offlineImagePaths(value: unknown): string[] {
  const paths = new Set<string>();
  const visit = (v: unknown): void => {
    if (typeof v === 'string') {
      if (IMAGE_PATH.test(v)) paths.add(v);
    } else if (v && typeof v === 'object') {
      Object.values(v).forEach(visit);
    }
  };
  visit(value);
  return [...paths];
}

/** Original format for svg and gif (imgix would flatten or freeze them), webp for photos. */
function isKeptAsIs(path: string): boolean {
  return /\.(svg|gif)$/i.test(path);
}

/** A file name safe on every device: the readable end of the path plus a hash of the whole path. */
export function offlineImageFile(path: string): string {
  let hash = 5381;
  for (const char of path) hash = ((hash * 33) ^ (char.codePointAt(0) ?? 0)) >>> 0;
  const stem = path.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9-]+/g, '_').slice(-80);
  const ext = isKeptAsIs(path) ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : 'webp';
  return `${stem}-${hash.toString(36)}.${ext}`;
}

/** The address the image is downloaded from. */
export function offlineImageSource(path: string, imgixBaseUrl: string): string {
  const url = `${imgixBaseUrl}/${path.includes('%') ? path : encodeURI(path)}`;
  return isKeptAsIs(path) ? url : `${url}?${IMAGE_PARAMS}`;
}

/** The images the saved menus need but the device does not hold yet. */
export function pendingOfflineImages(index: OfflinePagesIndex): string[] {
  const wanted = new Set(Object.values(index.menus).flatMap(m => m.images));
  return [...wanted].filter(path => !index.images[path]);
}

/** Drops the images no saved menu uses any more; returns the new index and the files to delete. */
export function pruneOfflineImages(index: OfflinePagesIndex): { index: OfflinePagesIndex; remove: string[] } {
  const wanted = new Set(Object.values(index.menus).flatMap(m => m.images));
  const kept = Object.entries(index.images).filter(([path]) => wanted.has(path));
  const files = new Set(kept.map(([, i]) => i.file));
  return {
    index: { ...index, images: Object.fromEntries(kept) },
    remove: Object.values(index.images).map(i => i.file).filter(f => !files.has(f)),
  };
}

/** What a saved menu holds on the device. */
export function offlineMenuSize(index: OfflinePagesIndex, name: string): { pages: number; images: number; stored: number; bytes: number } {
  const menu = index.menus[name];
  const stored = (menu?.images ?? []).map(p => index.images[p]).filter(i => !!i);
  return {
    pages: menu?.pages.length ?? 0,
    images: menu?.images.length ?? 0,
    stored: stored.length,
    bytes: stored.reduce((sum, i) => sum + i.bytes, 0),
  };
}

/** Whether a background sync should read the pages again. */
export function isOfflinePagesStale(index: OfflinePagesIndex, now: number): boolean {
  return Object.values(index.menus).some(m => !(now - Date.parse(m.syncedAt) < OFFLINE_PAGES_REFRESH_MS));
}
