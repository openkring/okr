import type { Type } from '@angular/core';

import type { DocumentList } from './document-list';
import type { DocumentOrphans } from './document-orphans';
import type { OfflineFoldersPage } from './offline-folders.page';

/**
 * Loaders for the document routes (lazy-loading skill, rule 3). Eager code imports this barrel statically, so
 * `import('@okr/content-document-feature')` would keep every page of the lib in the start bundle.
 */
export async function loadDocumentList(): Promise<Type<DocumentList>> {
  return (await import('./document-list')).DocumentList;
}

export async function loadDocumentOrphans(): Promise<Type<DocumentOrphans>> {
  return (await import('./document-orphans')).DocumentOrphans;
}

export async function loadOfflineFolders(): Promise<Type<OfflineFoldersPage>> {
  return (await import('./offline-folders.page')).OfflineFoldersPage;
}
