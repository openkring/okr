import { FolderModel } from '@okr/shared-models';

/**
 * Folder names inside a website's album tree (spec bka-website-cms §5.1): the website turns the name, lower-cased,
 * into the address of a theme or gallery page (`/galerie/safari-sambia`), so it may only hold letters a–z, digits
 * and `-` (capitals are fine, they are lower-cased). Twin of SLUG_PATTERN in @okr/cms-website-render
 * (folder-galleries.ts, which may not import this lib): change both together.
 */
export const ALBUM_FOLDER_NAME_PATTERN = /^[A-Za-z0-9-]+$/;

/** The longest parent chain walked; a deeper or cyclic chain counts as outside every album. */
const MAX_ALBUM_DEPTH = 32;

/** Whether `name` may name a folder inside an album tree. */
export function isValidAlbumFolderName(name: string): boolean {
  return ALBUM_FOLDER_NAME_PATTERN.test(name);
}

/**
 * Whether a folder with these parents lies inside one of the album trees: its direct-parent chain (`parents[0]`,
 * as the website reads it) reaches one of `albumRoots`. The root itself is not inside its own tree.
 * `lookup` resolves a folder key; an unknown key ends the walk (outside).
 */
export function isInAlbumTree(parents: readonly string[] | undefined, albumRoots: readonly string[], lookup: (key: string) => Pick<FolderModel, 'parents'> | undefined): boolean {
  if (albumRoots.length === 0) return false;
  const seen = new Set<string>();
  let parent = parents?.[0];
  while (parent && seen.size < MAX_ALBUM_DEPTH && !seen.has(parent)) {
    if (albumRoots.includes(parent)) return true;
    seen.add(parent);
    parent = lookup(parent)?.parents?.[0];
  }
  return false;
}

/** Whether saving a folder with this name and these parents must be refused: inside an album tree, invalid name. */
export function isAlbumFolderNameRefused(name: string, parents: readonly string[] | undefined, albumRoots: readonly string[], lookup: (key: string) => Pick<FolderModel, 'parents'> | undefined): boolean {
  return !isValidAlbumFolderName(name) && isInAlbumTree(parents, albumRoots, lookup);
}

/** The album roots of the given websites docs (`albumRootKey`, see WebsiteModel); archived sites and empty keys left out. */
export function albumRootsOf(sites: readonly { albumRootKey?: string; isArchived?: boolean }[]): string[] {
  return [...new Set(sites.filter((s) => s.isArchived !== true && !!s.albumRootKey).map((s) => s.albumRootKey as string))];
}
