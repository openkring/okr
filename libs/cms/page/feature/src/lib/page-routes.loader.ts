import type { Type } from '@angular/core';

import type { AlbumPage } from './album.page';
import type { ErrorPage } from './error.page';
import type { PageDispatcher } from './page.dispatcher';
import type { PageIntegrity } from './page-integrity';
import type { PageList } from './page-list';
import type { PublicAlbumPage } from './public-album.page';
import type { VideoPage } from './video.page';

/**
 * Loaders for the routed pages of this lib (lazy-loading skill, rule 3). A route's
 * `import('@okr/cms-page-feature')` keeps every export of the barrel together, so once the
 * chunk optimizer put the barrel in the dashboard's static closure (7.67.2) those imports loaded
 * nothing lazily (check-lazy-imports). These relative imports give each page a chunk of its own;
 * importing a loader statically binds only the loader.
 */
export async function loadPageDispatcher(): Promise<Type<PageDispatcher>> {
  return (await import('./page.dispatcher')).PageDispatcher;
}

export async function loadErrorPage(): Promise<Type<ErrorPage>> {
  return (await import('./error.page')).ErrorPage;
}

export async function loadAlbumPage(): Promise<Type<AlbumPage>> {
  return (await import('./album.page')).AlbumPage;
}

export async function loadPublicAlbumPage(): Promise<Type<PublicAlbumPage>> {
  return (await import('./public-album.page')).PublicAlbumPage;
}

export async function loadVideoPage(): Promise<Type<VideoPage>> {
  return (await import('./video.page')).VideoPage;
}

export async function loadPageIntegrity(): Promise<Type<PageIntegrity>> {
  return (await import('./page-integrity')).PageIntegrity;
}

export async function loadPageList(): Promise<Type<PageList>> {
  return (await import('./page-list')).PageList;
}
