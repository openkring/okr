import { DocumentModel } from '@okr/shared-models';

import { nextVersion } from './document-upload.util';

/**
 * All versions of a document found in `documents`, newest first. Works from any version of the chain:
 * climbs to the newest one, then follows `priorVersionKey` down. A deleted (= not listed) version ends
 * the chain, and so does a version that was already visited (re-uploading an old file links in a circle).
 */
export function documentVersions(document: DocumentModel, documents: DocumentModel[]): DocumentModel[] {
  let newest = document;
  const climbed = new Set([document.okey]);
  for (;;) {
    const next = documents.find((d) => d.priorVersionKey === newest.okey && !climbed.has(d.okey));
    if (!next) break;
    climbed.add(next.okey);
    newest = next;
  }
  const versions = new Map<string, DocumentModel>();
  let current: DocumentModel | undefined = newest;
  while (current && !versions.has(current.okey)) {
    versions.set(current.okey, current);
    const priorKey: string = current.priorVersionKey;
    current = !priorKey ? undefined
      : priorKey === document.okey ? document : documents.find((d) => d.okey === priorKey);
  }
  return [...versions.values()];
}

/** `documents` without those that a newer version in the same list replaces; the order is kept. */
export function latestVersions(documents: DocumentModel[]): DocumentModel[] {
  const replaced = new Set(documents.filter((d) => d.priorVersionKey).map((d) => d.priorVersionKey));
  const latest = new Set<string>();
  const covered = new Set<string>();
  const add = (doc: DocumentModel): void => {
    latest.add(doc.okey);
    documentVersions(doc, documents).forEach((d) => covered.add(d.okey));
  };
  documents.filter((d) => !replaced.has(d.okey)).forEach(add);
  // versions linked in a circle have no newest one: keep one of them, or the document would disappear
  documents.forEach((d) => { if (!covered.has(d.okey)) add(d); });
  return documents.filter((d) => latest.has(d.okey));
}

/**
 * The version string of a new version of `prior`: `1.0` → `1.1`. Older app versions stored the placeholder
 * `x.y`; after one of those the number is the count of versions so far (1.0, x.y → `1.2`).
 */
export function nextDocumentVersion(prior: DocumentModel, documents: DocumentModel[], today: string): string {
  return prior.version === 'x.y' ? `1.${documentVersions(prior, documents).length}` : nextVersion(prior, today);
}
