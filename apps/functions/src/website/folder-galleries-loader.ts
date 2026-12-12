// Folder galleries (spec bka-website-cms §5.1): the Firestore side of buildFolderGalleries. publishWebsite
// calls it only when the template manifest has a `folderGalleries` block; the preview / deploy scripts bundle
// this file and call it the same way, so the local render sees the same rows.
import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { DocumentCollection, FolderCollection } from '@okr/shared-models';
import type { DocRow, FolderRow } from '@okr/cms-website-render';

/** Firestore's limit for array-contains-any. */
const MAX_TENANTS = 30;

/** The fields the render needs (select() keeps the payload to these; no author, hash, tags, dates, owner). */
const FOLDER_FIELDS = ['name', 'title', 'description', 'parents', 'sortOrder', 'coverDocumentKey', 'isArchived', 'ownerKey', 'matrixRoomId', 'learningRoom'];
const DOC_FIELDS = ['folderKeys', 'fullPath', 'title', 'description', 'altText', 'credit', 'mimeType', 'isArchived'];

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function toFolderRow(snap: QueryDocumentSnapshot): FolderRow {
  const d = snap.data();
  const ownerKey = str(d['ownerKey']);
  const row: FolderRow = {
    okey: snap.id,
    name: str(d['name']),
    title: str(d['title']),
    description: str(d['description']),
    parents: strings(d['parents']),
    coverDocumentKey: str(d['coverDocumentKey']),
    isArchived: d['isArchived'] === true,
    ...(ownerKey ? { ownerKey } : {}),
  };
  const sortOrder = d['sortOrder'];
  if (typeof sortOrder === 'number' && Number.isFinite(sortOrder)) row.sortOrder = sortOrder;
  return row;
}

/** A chat-room or learning-room folder is never part of the public album tree. */
function isPublishable(snap: QueryDocumentSnapshot): boolean {
  const d = snap.data();
  return str(d['matrixRoomId']) === '' && d['learningRoom'] !== true;
}

function toDocRow(snap: QueryDocumentSnapshot): DocRow {
  const d = snap.data();
  return {
    okey: snap.id,
    folderKeys: strings(d['folderKeys']),
    fullPath: str(d['fullPath']),
    title: str(d['title']),
    description: str(d['description']),
    altText: str(d['altText']),
    credit: str(d['credit']),
    mimeType: str(d['mimeType']),
    isArchived: d['isArchived'] === true,
  };
}

/**
 * The folders and documents of the site's tenants, coalesced for buildFolderGalleries (missing fields of
 * legacy docs get their defaults; archive, tree and image filtering happen there, in memory).
 * Two reads, each a single `tenants array-contains-any` filter (no composite index), projected with select().
 *
 * Cost ceiling: the docs read returns every document of the tenants (bka ≈ 500, a few hundred KB after the
 * projection). A tenant with tens of thousands of docs would need narrowing by `folderKeys` batches of the
 * album folders instead (array-contains-any ≤ 30 keys per query) — not needed for bka (spec §5.1).
 */
export async function loadFolderRows(db: Firestore, tenants: string[]): Promise<{ folders: FolderRow[]; docs: DocRow[] }> {
  const scoped = [...new Set(tenants.filter(Boolean))].slice(0, MAX_TENANTS);
  if (scoped.length === 0) return { folders: [], docs: [] };
  const folderSnap = await db.collection(FolderCollection).where('tenants', 'array-contains-any', scoped).select(...FOLDER_FIELDS).get();
  const docSnap = await db.collection(DocumentCollection).where('tenants', 'array-contains-any', scoped).select(...DOC_FIELDS).get();
  return { folders: folderSnap.docs.filter(isPublishable).map(toFolderRow), docs: docSnap.docs.map(toDocRow) };
}
