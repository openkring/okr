// apps/functions/src/drawing/drawing-versions.job.ts
//
// Weekly drawing version cleanup (spec 1.239 §10, nightlyMaintenance on Sundays). Every save of a drawing writes one
// version (a `DocumentModel` chained by `priorVersionKey`, plus JSON/SVG/PNG files in Storage). This job thins each
// chain with the pure `selectVersionsToKeep` (ruling R8): it deletes the files and documents of the thinned versions
// and relinks the next kept version past them, so the chain stays continuous.
//
// Safety, in this order: a drawing whose chain is uncertain (missing link, cycle, a link that is no version of this
// drawing, an unreadable file, an invalid time) is skipped and logged, never partly thinned. The current version (the
// one the drawing points at) is always kept, as are versions restored from and the versions that restored them. The
// relink is written BEFORE anything is deleted: a crash midway leaves orphan documents or files, never a dangling link.
// Only files under the drawing's own version prefix are deleted — pictures (`drawing-image-*`) are shared and stay.
// Kept apart from Angular and Fabric: the util lib is pure.
import { logger } from 'firebase-functions/v2';
import { FieldPath, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { DocumentCollection, DrawingCollection } from '@okr/shared-models';
import {
  DRAWING_IMAGE_PREFIX, drawingVersionBasePath, drawingVersionPathPrefix, selectVersionsToKeep, type DrawingVersionInfo,
} from '@okr/instruments-vectordraw-util';

/** Drawings looked at per run (spec §10); the rest wait for the next Sunday. */
export const DRAWING_CLEANUP_MAX_DRAWINGS = 500;
/**
 * Only drawings saved within this many days can have anything to thin: an untouched drawing's newest version leaves
 * the 30-day daily window after 31 days, so by the next Sunday (≤ 38 days) its chain is final. 60 days leave room for
 * three missed runs. (Spec §10 says «versions newer than the last run»; that alone would never let untouched daily
 * versions collapse into weekly ones.)
 */
export const DRAWING_CLEANUP_WINDOW_DAYS = 60;
/** The job stops starting new drawings after this long: it shares the nightly slot (540 s) with the other jobs. */
export const DRAWING_CLEANUP_BUDGET_MS = 90_000;
/** Drawings worked on at the same time. */
export const DRAWING_CLEANUP_CONCURRENCY = 4;
/** Version files of one drawing read at the same time. */
const FILE_READ_CONCURRENCY = 6;
/** Longest chain the job walks; a longer one is treated as broken (a loop the visited set did not catch). */
const MAX_CHAIN = 5000;
/** Firestore batch size (500 writes per batch at most). */
const BATCH_SIZE = 400;
/** `DocumentModel.type` of a drawing version (DRAWING_DOCUMENT_TYPE in the Angular data-access lib). */
const DRAWING_DOCUMENT_TYPE = 'drawing';
/** `DocumentModel.notes` of a version written by «Diese Version wiederherstellen» (RESTORED_FROM_PREFIX in data-access). */
const RESTORED_FROM_PREFIX = 'restoredFrom:';

/** The drawing fields the job reads. */
export interface DrawingRow {
  okey: string;
  tenants?: string[];
  isArchived?: boolean;
  documentKey?: string;
  updatedAt?: string;
  versionCount?: number;
}

/** The version (`DocumentModel`) fields the job reads. */
export interface VersionRow {
  okey: string;
  type?: string;
  fullPath?: string;
  priorVersionKey?: string;
  version?: string;
  notes?: string;
  renderings?: { format?: string; fullPath?: string; size?: number }[];
}

/** Firestore and Storage access of the job (admin SDK in production, in memory in the tests). */
export interface DrawingVersionsPorts {
  nowMs(): number;
  /** Drawings with `updatedAt >= sinceIso`, ordered by updatedAt then key, at most `limit`. */
  listDrawings(sinceIso: string, limit: number): Promise<DrawingRow[]>;
  readVersion(key: string): Promise<VersionRow | undefined>;
  /** The parsed JSON of a Storage file; rejects when it cannot be read. */
  readJson(path: string): Promise<unknown>;
  /** Byte size of a Storage file, undefined when unknown. */
  fileSize(path: string): Promise<number | undefined>;
  /** Sets `priorVersionKey` of existing version documents (fails when one is gone). */
  relink(updates: { key: string; priorVersionKey: string }[]): Promise<void>;
  deleteVersions(keys: string[]): Promise<void>;
  /** Deletes a Storage file; a missing file is not an error. */
  deleteFile(path: string): Promise<void>;
}

export interface DrawingCleanupOptions {
  concurrency?: number;
  budgetMs?: number;
}

/** Why a drawing is left alone this week. */
class SkipDrawing extends Error {}

/** Runs `work` over `items` with at most `limit` at a time; `canStart` is asked before each item. */
async function pool<T>(items: T[], limit: number, canStart: () => boolean, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    while (next < items.length && canStart()) {
      const item = items[next++];
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
}

/** The version prefixes of a drawing (one per tenant it belongs to). */
function prefixesOf(drawing: DrawingRow): string[] {
  return (drawing.tenants ?? []).filter((t) => !!t).map((t) => drawingVersionPathPrefix(t, drawing.okey));
}

function isVersionOf(version: VersionRow, prefixes: string[]): boolean {
  return version.type === DRAWING_DOCUMENT_TYPE && prefixes.some((p) => (version.fullPath ?? '').startsWith(p));
}

/** The chain from the current version, newest first; throws SkipDrawing when it is not certain. */
async function readChain(drawing: DrawingRow, prefixes: string[], ports: DrawingVersionsPorts): Promise<VersionRow[]> {
  const chain: VersionRow[] = [];
  const visited = new Set<string>();
  let key = drawing.documentKey ?? '';
  while (key) {
    if (visited.has(key)) throw new SkipDrawing(`cycle at ${key}`);
    if (chain.length >= MAX_CHAIN) throw new SkipDrawing('chain too long');
    visited.add(key);
    const version = await ports.readVersion(key);
    if (!version) throw new SkipDrawing(`missing version ${key}`);
    if (!isVersionOf(version, prefixes)) throw new SkipDrawing(`${key} is no version of this drawing`);
    chain.push(version);
    key = version.priorVersionKey ?? '';
  }
  return chain;
}

/** Keys someone restored from AND the versions that restored them (so the protection survives the next run). */
function restoreKeys(chain: VersionRow[]): Set<string> {
  const keys = new Set<string>();
  for (const v of chain) {
    const notes = v.notes ?? '';
    if (notes.startsWith(RESTORED_FROM_PREFIX)) {
      keys.add(notes.substring(RESTORED_FROM_PREFIX.length).trim());
      keys.add(v.okey);
    }
  }
  return keys;
}

function svgRendering(v: VersionRow): { fullPath?: string; size?: number } | undefined {
  return (v.renderings ?? []).find((r) => r.format === 'svg');
}

function objectCountOf(json: unknown): number {
  const objects = (json as { fabric?: { objects?: unknown } } | null)?.fabric?.objects;
  if (!Array.isArray(objects)) throw new SkipDrawing('version file without objects');
  return objects.length;
}

async function infoOf(v: VersionRow, restored: Set<string>, ports: DrawingVersionsPorts): Promise<DrawingVersionInfo> {
  let json: unknown;
  try {
    json = await ports.readJson(v.fullPath ?? '');
  } catch {
    throw new SkipDrawing(`cannot read ${v.okey}`);
  }
  const svg = svgRendering(v);
  let svgSize = typeof svg?.size === 'number' && svg.size > 0 ? svg.size : undefined;
  if (svgSize === undefined && svg?.fullPath) svgSize = await ports.fileSize(svg.fullPath).catch(() => undefined);
  if (svgSize === undefined) throw new SkipDrawing(`no SVG size for ${v.okey}`);
  return { key: v.okey, createdAt: v.version ?? '', objectCount: objectCountOf(json), svgSize, restoredFrom: restored.has(v.okey) };
}

/** Thins one drawing; returns the number of deleted versions. */
async function cleanDrawing(drawing: DrawingRow, now: Date, ports: DrawingVersionsPorts): Promise<number> {
  const prefixes = prefixesOf(drawing);
  if (prefixes.length === 0) throw new SkipDrawing('no tenant');
  const chain = await readChain(drawing, prefixes, ports);
  if (chain.length < 2) return 0;
  for (const v of chain) {
    if (!v.version || Number.isNaN(Date.parse(v.version))) throw new SkipDrawing(`invalid version time on ${v.okey}`);
  }
  const restored = restoreKeys(chain);
  const current = chain[0].okey;

  // without object counts and sizes, «bigger change» keeps nothing: when the rest keeps every version already, no file is read
  const rough = selectVersionsToKeep(chain.map((v) => ({
    key: v.okey, createdAt: v.version ?? '', objectCount: 0, svgSize: 0, restoredFrom: restored.has(v.okey),
  })), now);
  rough.add(current);
  if (chain.every((v) => rough.has(v.okey))) return 0;

  const infos: DrawingVersionInfo[] = new Array(chain.length);
  await pool(chain.map((v, i) => ({ v, i })), FILE_READ_CONCURRENCY, () => true, async ({ v, i }) => {
    infos[i] = await infoOf(v, restored, ports);
  });
  const keep = selectVersionsToKeep(infos, now);
  keep.add(current);   // the version the drawing points at, whatever its time says
  const thinned = chain.filter((v) => !keep.has(v.okey));
  if (thinned.length === 0) return 0;

  // 1. relink: every kept version points at the next kept one (or nothing)
  const kept = chain.filter((v) => keep.has(v.okey));
  const updates: { key: string; priorVersionKey: string }[] = [];
  kept.forEach((v, i) => {
    const prior = kept[i + 1]?.okey ?? '';
    if ((v.priorVersionKey ?? '') !== prior) updates.push({ key: v.okey, priorVersionKey: prior });
  });
  if (updates.length > 0) await ports.relink(updates);

  // 2. the thinned documents, then 3. their files (an orphan file is harmless)
  await ports.deleteVersions(thinned.map((v) => v.okey));
  const currentBases = (drawing.tenants ?? []).filter((t) => !!t && !!drawing.updatedAt)
    .map((t) => drawingVersionBasePath(t, drawing.okey, drawing.updatedAt ?? ''));
  for (const v of thinned) {
    const paths = new Set([v.fullPath ?? '', ...(v.renderings ?? []).map((r) => r.fullPath ?? '')]);
    for (const path of paths) {
      if (!deletable(path, prefixes, currentBases)) continue;
      try {
        await ports.deleteFile(path);
      } catch (err) {
        logger.warn(`drawingVersionsWeekly: ${drawing.okey} could not delete a version file`, err);
      }
    }
  }
  return thinned.length;
}

/** A file of this drawing's versions — never a shared picture, never a file of the current version. */
function deletable(path: string, prefixes: string[], currentBases: string[]): boolean {
  if (!path || path.includes('..')) return false;
  const name = path.substring(path.lastIndexOf('/') + 1);
  if (name.startsWith(DRAWING_IMAGE_PREFIX)) return false;
  if (currentBases.some((b) => path.startsWith(b + '.'))) return false;
  return prefixes.some((p) => path.startsWith(p));
}

/**
 * Thins the version chains of up to DRAWING_CLEANUP_MAX_DRAWINGS drawings saved within DRAWING_CLEANUP_WINDOW_DAYS,
 * oldest save first (they are the next to leave the window). Archived drawings are skipped. Idempotent.
 * @returns the drawings looked at and the versions deleted
 */
export async function cleanDrawingVersions(
  now: Date, ports: DrawingVersionsPorts, opts: DrawingCleanupOptions = {},
): Promise<{ drawings: number; deleted: number }> {
  const start = ports.nowMs();
  const budget = opts.budgetMs ?? DRAWING_CLEANUP_BUDGET_MS;
  const since = new Date(now.getTime() - DRAWING_CLEANUP_WINDOW_DAYS * 86_400_000).toISOString();
  const rows = await ports.listDrawings(since, DRAWING_CLEANUP_MAX_DRAWINGS);
  let drawings = 0;
  let deleted = 0;
  let skipped = 0;
  await pool(rows, opts.concurrency ?? DRAWING_CLEANUP_CONCURRENCY, () => ports.nowMs() - start < budget, async (drawing) => {
    drawings++;
    if (drawing.isArchived || (drawing.versionCount ?? 0) < 2) return;
    try {
      // not `deleted += await …`: that reads `deleted` before the await and loses the other lanes' counts
      const removed = await cleanDrawing(drawing, now, ports);
      deleted += removed;
    } catch (err) {
      skipped++;
      // keys and reasons only: no names, no content
      const reason = err instanceof SkipDrawing ? err.message : err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      logger.warn(`drawingVersionsWeekly: ${drawing.okey} skipped (${reason})`);
    }
  });
  logger.info(`drawingVersionsWeekly: drawings=${drawings}/${rows.length} deleted=${deleted} skipped=${skipped}` +
    (rows.length >= DRAWING_CLEANUP_MAX_DRAWINGS ? ' (cap reached, the rest next week)' : ''));
  return { drawings, deleted };
}

function errorCode(err: unknown): number | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'number' ? code : undefined;
}

/** The admin-SDK ports of the job. */
export function adminDrawingVersionsPorts(db: Firestore = getFirestore()): DrawingVersionsPorts {
  const bucket = getStorage().bucket();
  return {
    nowMs: () => Date.now(),
    listDrawings: async (sinceIso, limit) => {
      const snap = await db.collection(DrawingCollection)
        .where('updatedAt', '>=', sinceIso)
        .orderBy('updatedAt').orderBy(FieldPath.documentId())
        .select('tenants', 'isArchived', 'documentKey', 'updatedAt', 'versionCount')
        .limit(limit).get();
      return snap.docs.map((d) => ({ ...(d.data() as Omit<DrawingRow, 'okey'>), okey: d.id }));
    },
    readVersion: async (key) => {
      const snap = await db.collection(DocumentCollection).doc(key).get();
      return snap.exists ? { ...(snap.data() as Omit<VersionRow, 'okey'>), okey: snap.id } : undefined;
    },
    readJson: async (path) => {
      const [bytes] = await bucket.file(path).download();
      return JSON.parse(bytes.toString('utf8'));
    },
    fileSize: async (path) => {
      const [metadata] = await bucket.file(path).getMetadata();
      const size = Number(metadata.size);
      return Number.isFinite(size) && size > 0 ? size : undefined;
    },
    relink: async (updates) => {
      for (let i = 0; i < updates.length; i += BATCH_SIZE) {
        const batch = db.batch();
        for (const u of updates.slice(i, i + BATCH_SIZE)) {
          batch.update(db.collection(DocumentCollection).doc(u.key), { priorVersionKey: u.priorVersionKey });
        }
        await batch.commit();
      }
    },
    deleteVersions: async (keys) => {
      for (let i = 0; i < keys.length; i += BATCH_SIZE) {
        const batch = db.batch();
        for (const key of keys.slice(i, i + BATCH_SIZE)) batch.delete(db.collection(DocumentCollection).doc(key));
        await batch.commit();
      }
    },
    deleteFile: async (path) => {
      try {
        await bucket.file(path).delete({ ignoreNotFound: true });
      } catch (err) {
        if (errorCode(err) !== 404) throw err;
      }
    },
  };
}

/** nightlyMaintenance, Sundays (spec 1.239 §10). */
export async function runDrawingVersionsWeekly(now: Date): Promise<{ drawings: number; deleted: number }> {
  return cleanDrawingVersions(now, adminDrawingVersionsPorts());
}
