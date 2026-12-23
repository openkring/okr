// apps/functions/src/drawing/drawing-versions.job.ts
//
// Weekly drawing version cleanup (spec 1.239 §10, nightlyMaintenance on Sundays). Every save of a drawing writes one
// version (a `DocumentModel` chained by `priorVersionKey`, plus JSON/SVG/PNG files in Storage). This job thins each
// chain with the pure `selectVersionsToKeep` (ruling R8): it deletes the files and documents of the thinned versions
// and relinks the next kept version past them, so the chain stays continuous.
//
// Safety: every field of a drawing and its version documents is client-written, so nothing read from them names a file
// to delete. Delete (and read) paths are COMPUTED by the util path helpers from three validated values: the drawing's
// key (a Firestore auto-id), its one owning tenant, and each version's save time (strict ISO). A drawing whose chain is
// uncertain (missing link, cycle, a link that is no version of this drawing, a version of another tenant, an
// unreadable or oversized file, an invalid time) is skipped and logged, never partly thinned. The current version (the
// one the drawing points at) is always kept, as are versions restored from and the versions that restored them. The
// relink is written BEFORE anything is deleted: a crash midway leaves orphan documents or files, never a dangling link.
// A thinned version's files are kept when a kept version or the current save time computes the same paths.
// The run has a time budget; a drawing that reaches it is given up before anything is written.
// Kept apart from Angular and Fabric: the util lib is pure.
import { logger } from 'firebase-functions/v2';
import { FieldPath, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { DocumentCollection, DrawingCollection } from '@okr/shared-models';
import {
  DRAWING_FILE_EXTENSION, drawingVersionBasePath, selectVersionsToKeep, type DrawingVersionInfo,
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
/** The job stops working after this long: it shares the nightly slot (540 s) with the other jobs. */
export const DRAWING_CLEANUP_BUDGET_MS = 60_000;
/** A version file larger than this is not downloaded: its drawing is skipped. */
export const DRAWING_CLEANUP_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Drawings worked on at the same time. */
export const DRAWING_CLEANUP_CONCURRENCY = 4;
/** Version files of one drawing read at the same time. */
const FILE_READ_CONCURRENCY = 6;
/** Longest chain the job walks; a longer one is treated as broken. */
const MAX_CHAIN = 1000;
/** A drawing key as `createModel` makes it: a Firestore auto-id (20 letters and digits, no `-`, `/` or `.`). */
const DRAWING_KEY_PATTERN = /^[A-Za-z0-9]{20}$/;
/** A version's save time as `saveVersion` writes it (`new Date().toISOString()`); it names the version's files. */
const SAVE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** The files of one version: native JSON, SVG and PNG rendition. */
const VERSION_EXTENSIONS = [DRAWING_FILE_EXTENSION, '.svg', '.png'];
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
  tenants?: string[];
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

/** The base path (without extension) of a version's files, computed — never read from a document. */
function basePathOf(tenantId: string, drawingKey: string, v: VersionRow): string {
  return drawingVersionBasePath(tenantId, drawingKey, v.version ?? '');
}

/** A version document of this drawing in this tenant, with a valid save time and the file path that time computes. */
function checkVersion(v: VersionRow, tenantId: string, drawingKey: string): void {
  if (v.type !== DRAWING_DOCUMENT_TYPE) throw new SkipDrawing(`${v.okey} is no drawing version`);
  if (!SAVE_TIME_PATTERN.test(v.version ?? '') || Number.isNaN(Date.parse(v.version ?? ''))) {
    throw new SkipDrawing(`invalid version time on ${v.okey}`);
  }
  const tenants = v.tenants ?? [];
  if (tenants.length !== 1 || tenants[0] !== tenantId) throw new SkipDrawing(`${v.okey} belongs to another tenant`);
  if (v.fullPath !== basePathOf(tenantId, drawingKey, v) + DRAWING_FILE_EXTENSION) {
    throw new SkipDrawing(`${v.okey} is no version file of this drawing`);
  }
}

/** The chain from the current version, newest first; throws SkipDrawing when it is not certain. */
async function readChain(drawing: DrawingRow, tenantId: string, ports: DrawingVersionsPorts, over: () => boolean): Promise<VersionRow[]> {
  const chain: VersionRow[] = [];
  const visited = new Set<string>();
  let key = drawing.documentKey ?? '';
  while (key) {
    if (over()) throw new SkipDrawing('time budget spent');
    if (visited.has(key)) throw new SkipDrawing(`cycle at ${key}`);
    if (chain.length >= MAX_CHAIN) throw new SkipDrawing('chain too long');
    visited.add(key);
    const version = await ports.readVersion(key);
    if (!version) throw new SkipDrawing(`missing version ${key}`);
    checkVersion(version, tenantId, drawing.okey);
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

function objectCountOf(json: unknown): number {
  const objects = (json as { fabric?: { objects?: unknown } } | null)?.fabric?.objects;
  if (!Array.isArray(objects)) throw new SkipDrawing('version file without objects');
  return objects.length;
}

async function infoOf(v: VersionRow, base: string, restored: Set<string>, ports: DrawingVersionsPorts): Promise<DrawingVersionInfo> {
  const jsonPath = base + DRAWING_FILE_EXTENSION;
  const jsonSize = await ports.fileSize(jsonPath).catch(() => undefined);
  if (jsonSize === undefined) throw new SkipDrawing(`no size for ${v.okey}`);
  if (jsonSize > DRAWING_CLEANUP_MAX_FILE_BYTES) throw new SkipDrawing(`${v.okey} is larger than ${DRAWING_CLEANUP_MAX_FILE_BYTES} bytes`);
  let json: unknown;
  try {
    json = await ports.readJson(jsonPath);
  } catch {
    throw new SkipDrawing(`cannot read ${v.okey}`);
  }
  // the size on the rendering only steers the decision; a missing one is read from the computed SVG path
  const recorded = (v.renderings ?? []).find((r) => r.format === 'svg')?.size;
  const svgSize = typeof recorded === 'number' && recorded > 0 ? recorded : await ports.fileSize(base + '.svg').catch(() => undefined);
  if (svgSize === undefined) throw new SkipDrawing(`no SVG size for ${v.okey}`);
  return { key: v.okey, createdAt: v.version ?? '', objectCount: objectCountOf(json), svgSize, restoredFrom: restored.has(v.okey) };
}

/** Thins one drawing; returns the number of deleted versions. Nothing is written once `over()` says the budget is spent. */
async function cleanDrawing(drawing: DrawingRow, now: Date, ports: DrawingVersionsPorts, over: () => boolean): Promise<number> {
  if (!DRAWING_KEY_PATTERN.test(drawing.okey)) throw new SkipDrawing('drawing key is no auto-id');
  const tenants = drawing.tenants ?? [];
  if (tenants.length !== 1 || !tenants[0]) throw new SkipDrawing(`${tenants.length} tenants, expected one`);
  const tenantId = tenants[0];
  const chain = await readChain(drawing, tenantId, ports, over);
  if (chain.length < 2) return 0;
  const restored = restoreKeys(chain);
  const current = chain[0].okey;

  // without object counts and sizes, «bigger change» keeps nothing: when the rest keeps every version already, no file is read
  const rough = selectVersionsToKeep(chain.map((v) => ({
    key: v.okey, createdAt: v.version ?? '', objectCount: 0, svgSize: 0, restoredFrom: restored.has(v.okey),
  })), now);
  rough.add(current);
  if (chain.every((v) => rough.has(v.okey))) return 0;

  const bases = chain.map((v) => basePathOf(tenantId, drawing.okey, v));
  const infos: DrawingVersionInfo[] = new Array(chain.length);
  let budgetHit = false;
  await pool(chain.map((v, i) => ({ v, i })), FILE_READ_CONCURRENCY, () => !(budgetHit ||= over()), async ({ v, i }) => {
    infos[i] = await infoOf(v, bases[i], restored, ports);
  });
  if (budgetHit || infos.some((x) => x === undefined)) throw new SkipDrawing('time budget spent');
  const keep = selectVersionsToKeep(infos, now);
  keep.add(current);   // the version the drawing points at, whatever its time says
  const thinned = chain.filter((v) => !keep.has(v.okey));
  if (thinned.length === 0) return 0;
  if (over()) throw new SkipDrawing('time budget spent');

  // 1. relink: every kept version points at the next kept one (or nothing)
  const kept = chain.filter((v) => keep.has(v.okey));
  const updates: { key: string; priorVersionKey: string }[] = [];
  kept.forEach((v, i) => {
    const prior = kept[i + 1]?.okey ?? '';
    if ((v.priorVersionKey ?? '') !== prior) updates.push({ key: v.okey, priorVersionKey: prior });
  });
  if (updates.length > 0) await ports.relink(updates);

  // 2. the thinned documents, then 3. their computed files (an orphan file is harmless)
  await ports.deleteVersions(thinned.map((v) => v.okey));
  const protectedBases = new Set(chain.filter((v) => keep.has(v.okey)).map((v) => basePathOf(tenantId, drawing.okey, v)));
  if (drawing.updatedAt) protectedBases.add(drawingVersionBasePath(tenantId, drawing.okey, drawing.updatedAt));
  const doomed = new Set(thinned.map((v) => basePathOf(tenantId, drawing.okey, v)).filter((b) => !protectedBases.has(b)));
  for (const base of doomed) {
    for (const ext of VERSION_EXTENSIONS) {
      try {
        await ports.deleteFile(base + ext);
      } catch (err) {
        logger.warn(`drawingVersionsWeekly: ${drawing.okey} could not delete a version file`, err);
      }
    }
  }
  return thinned.length;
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
  const over = (): boolean => ports.nowMs() - start >= budget;
  await pool(rows, opts.concurrency ?? DRAWING_CLEANUP_CONCURRENCY, () => !over(), async (drawing) => {
    drawings++;
    if (drawing.isArchived || (drawing.versionCount ?? 0) < 2) return;
    try {
      // not `deleted += await …`: that reads `deleted` before the await and loses the other lanes' counts
      const removed = await cleanDrawing(drawing, now, ports, over);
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
