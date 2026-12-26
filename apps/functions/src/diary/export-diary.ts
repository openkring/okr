import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';
import { Firestore, getFirestore } from 'firebase-admin/firestore';

import {
  changedExportParts, DIARY_FILE_NAME, DIARY_FIRST_YEAR, diaryAvatarName, diaryYearBounds, DiaryExportContext, diaryFileName, isDiaryCalendarDay,
  mergeDiaryFile, parseDiaryMarkdown, renderDiaryMarkdown, toDiaryFile, withDiaryLocations,
} from '@okr/content-diary-util';
import { AliasCollection, AliasModel, AvatarInfo, DiaryCollection, DiaryModel, UserCollection } from '@okr/shared-models';
import { toAliasSlug } from '@okr/system-alias-util';

import { driveDownloadText, driveFolderAlive, driveListChildren, driveUploadText, getDriveAccessToken, isDriveId } from './drive-client';
import { DayFolderResult, ensureDayFolder } from './drive-day-folder';
import { onSecureCall } from '../_shared/secure-call';
import {
  DIARY_DRIVE_CLIENT_ID, DIARY_DRIVE_CLIENT_SECRET, DIARY_DRIVE_REFRESH_TOKEN, DIARY_OWNER_UID, isArchiveOwner,
} from './list-diary-media';

/** The id of the Drive folder `archive`, the parent of `202x`. */
export const DIARY_ARCHIVE_ROOT_ID = defineSecret('DIARY_ARCHIVE_ROOT_ID');

export type DiaryExportResult =
  | { status: 'skipped'; reason: string }
  | { status: 'unchanged' }
  | { status: 'written'; fileId: string; created: boolean };

/** Everything the export touches outside its own logic — fakes in the spec, Drive + Firestore in the trigger. */
export interface DiaryExportDeps {
  rootId: string;
  ownerUid: string;
  ctx: DiaryExportContext;
  /** Called only once an entry is known to be exported: a skipped write costs no token exchange. */
  getToken: () => Promise<string>;
  ensureDayFolder: (token: string, rootId: string, date: string) => Promise<DayFolderResult>;
  listChildren: (token: string, folderId: string) => Promise<{ id: string; name: string; mimeType: string }[]>;
  downloadText: (token: string, fileId: string) => Promise<string>;
  uploadText: (token: string, target: { fileId: string } | { parentId: string; name: string }, text: string) => Promise<string>;
  writeFolderId: (diaryKey: string, folderId: string) => Promise<void>;
  /**
   * The doc as it is now. Events arrive unordered: a late create event would otherwise write an older
   * state over a newer file. The parts still come from the event's before/after.
   */
  readCurrent?: (diaryKey: string) => Promise<DiaryModel | undefined>;
  /** False for a stored day folder that was trashed or deleted; asked only when it holds no diary file. */
  folderAlive?: (token: string, folderId: string) => Promise<boolean>;
}

/** `bka__travel__<slug>` → `<slug>`; '' for no trip. */
export function tripSlugOf(tripKey: string): string {
  return tripKey ? tripKey.slice(tripKey.lastIndexOf('__') + 2) : '';
}

/**
 * An entry that only the automation wrote so far (spec 1.245): a draft without a word from its author. Exporting it
 * would fix the file name before the entry has a title; the first real edit exports the whole entry.
 */
function isUntouchedDraft(diary: DiaryModel): boolean {
  return diary.status === 'draft' && !diary.driveFolderId && !diary.title?.trim() && !diary.text?.trim()
    && !diary.done?.length && !diary.events?.length && !diary.people?.length;
}

function skipReason(before: DiaryModel | undefined, after: DiaryModel | undefined, ownerUid: string): string {
  if (!after) return 'deleted';
  if (after.isArchived) return 'archived';
  if (!isArchiveOwner(after.authorKey, ownerUid)) return 'not-owner';
  if (after.scope !== 'day' || !isDiaryCalendarDay(after.date)) return 'not-a-day';
  if (changedExportParts(before, after).length === 0) return 'no-change';
  if (isUntouchedDraft(after)) return 'untouched-draft';
  return '';
}

/**
 * Spec 1.34 Teilprojekt 4: writes one day entry of the archive owner into its Drive day folder —
 * a new file for an app entry, a patch of only the changed parts for an archive file. Deleting or
 * archiving an entry never touches the file. Errors are logged (key and step only, never diary
 * text) and returned as skipped: a retried export could loop.
 */
export async function exportDiaryEntry(
  deps: DiaryExportDeps,
  rawBefore: DiaryModel | undefined,
  rawAfter: DiaryModel | undefined,
  diaryKey: string,
): Promise<DiaryExportResult> {
  const before = rawBefore ? withDiaryLocations(rawBefore) : undefined;
  const after = rawAfter ? withDiaryLocations(rawAfter) : undefined;
  const reason = skipReason(before, after, deps.ownerUid);
  if (reason || !after) return { status: 'skipped', reason: reason || 'deleted' };
  const parts = changedExportParts(before, after);

  let step = 'read';
  try {
    let current = after;
    if (deps.readCurrent) {
      const raw = await deps.readCurrent(diaryKey);
      if (!raw) return { status: 'skipped', reason: 'deleted' };
      if (raw.isArchived) return { status: 'skipped', reason: 'archived' };
      current = withDiaryLocations(raw);
    }
    step = 'token';
    const token = await deps.getToken();
    step = 'folder';
    const stored = isDriveId(current.driveFolderId ?? '') ? current.driveFolderId ?? '' : '';
    let folderId = stored;
    const findFolder = async (): Promise<DiaryExportResult | undefined> => {
      const found = await deps.ensureDayFolder(token, deps.rootId, current.date);
      if ('ambiguous' in found) {
        logger.warn(`exportDiaryEntry: ambiguous day folder for diary ${diaryKey}`);
        return { status: 'skipped', reason: 'ambiguous-folder' };
      }
      folderId = found.id;
      await deps.writeFolderId(diaryKey, folderId);
      return undefined;
    };
    if (!folderId) {
      const skipped = await findFolder();
      if (skipped) return skipped;
    }

    step = 'file';
    const diaryFiles = async () => (await deps.listChildren(token, folderId)).filter(f => DIARY_FILE_NAME.test(f.name));
    let files = await diaryFiles();
    // an empty stored folder may sit in the trash: never write the new file there
    if (files.length === 0 && stored && deps.folderAlive && !(await deps.folderAlive(token, stored))) {
      step = 'folder';
      const skipped = await findFolder();
      if (skipped) return skipped;
      step = 'file';
      files = await diaryFiles();
    }
    if (files.length > 1) {
      logger.warn(`exportDiaryEntry: ${files.length} diary files in the day folder of diary ${diaryKey}`);
      return { status: 'skipped', reason: 'ambiguous-file' };
    }
    const generated = toDiaryFile(current, deps.ctx);
    if (files.length === 0) {
      step = 'upload';
      const fileId = await deps.uploadText(token, { parentId: folderId, name: diaryFileName(current) }, renderDiaryMarkdown(generated));
      return { status: 'written', fileId, created: true };
    }

    step = 'download';
    const existing = await deps.downloadText(token, files[0].id);
    step = 'merge';
    const parsed = parseDiaryMarkdown(existing);
    // CRLF or no frontmatter: a merge would put a second header above the file's own
    if (existing.includes('\r') || parsed.frontmatter.length === 0) {
      logger.warn(`exportDiaryEntry: the diary file of diary ${diaryKey} has no readable frontmatter`);
      return { status: 'skipped', reason: 'unparsed' };
    }
    const text = renderDiaryMarkdown(mergeDiaryFile(parsed, generated, parts));
    if (text === existing) return { status: 'unchanged' };
    step = 'upload';
    const fileId = await deps.uploadText(token, { fileId: files[0].id }, text);
    return { status: 'written', fileId, created: false };
  } catch (error) {
    logger.error(`exportDiaryEntry: diary ${diaryKey} failed at step ${step}: ${(error as Error).message}`);
    return { status: 'skipped', reason: `error:${step}` };
  }
}

/** targetKey `person.<okey>` / `location.<okey>` → the archive slug of that target. */
export function slugsByTarget(aliases: Pick<AliasModel, 'space' | 'alias' | 'targetKey' | 'isEnabled' | 'isArchived'>[]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const a of aliases) {
    if (a.isArchived || a.isEnabled === false || !a.targetKey || !a.alias) continue;
    result.set(a.targetKey, [...(result.get(a.targetKey) ?? []), toAliasSlug(a.alias)].sort());
  }
  return result;
}

/**
 * The slug of an avatar: of a predefined person/location its alias — the one equal to the slug of
 * its name if there is one, else the first in order; of free text (`key ''`) or a target without
 * alias the slug of its name.
 */
export function avatarSlug(slugs: Map<string, string[]>, space: 'person' | 'location', a: AvatarInfo): string {
  const own = toAliasSlug(diaryAvatarName(a));
  const known = a.key ? slugs.get(`${space}.${a.key}`) ?? [] : [];
  return known.includes(own) || known.length === 0 ? own : known[0];
}

export async function loadExportContext(db: Firestore, tenantId: string): Promise<DiaryExportContext> {
  // served by the composite index (tenants, isArchived, space, …) in firestore.indexes.json
  const snapshot = await db.collection(AliasCollection)
    .where('tenants', 'array-contains', tenantId)
    .where('isArchived', '==', false)
    .where('space', 'in', ['person', 'location'])
    .get();
  const slugs = slugsByTarget(snapshot.docs.map(d => d.data() as AliasModel));
  return {
    personSlug: a => avatarSlug(slugs, 'person', a),
    locationSlug: a => avatarSlug(slugs, 'location', a),
    tripSlug: tripSlugOf,
  };
}

export interface DiaryBacklogRequest {
  year: number;
  dryRun: boolean;
  /** StoreDate inside `year` to resume a run that stopped at its time limit (its `nextDate`). */
  fromDate?: string;
}
export interface DiaryBacklogResult {
  written: number;
  created: number;
  unchanged: number;
  skipped: Record<string, number>;
  /** Set when the run stopped at its time limit: call again with `fromDate: nextDate`. */
  nextDate?: string;
}

/** The current year in Zurich, where the diary is written; UTC lags it on New Year's night. */
export function zurichYear(now = new Date()): number {
  return Number(new Intl.DateTimeFormat('en', { timeZone: 'Europe/Zurich', year: 'numeric' }).format(now));
}

/** Owner-only, one plausible year: the refresh token opens the owner's whole Drive. */
export function assertBacklogCaller(
  callerUid: string | undefined,
  ownerUid: string,
  data: Partial<DiaryBacklogRequest> | undefined,
  now = new Date(),
): void {
  if (!isArchiveOwner(callerUid, ownerUid)) throw new HttpsError('permission-denied', 'This operation is not available to this account.');
  const year = data?.year;
  if (typeof year !== 'number' || !Number.isInteger(year) || year < DIARY_FIRST_YEAR || year > zurichYear(now)) {
    throw new HttpsError('invalid-argument', `exportDiaryBacklog: year must be between ${DIARY_FIRST_YEAR} and this year`);
  }
  const from = data?.fromDate;
  if (from !== undefined && (typeof from !== 'string' || !/^\d{8}$/.test(from) || !from.startsWith(String(year)))) {
    throw new HttpsError('invalid-argument', 'exportDiaryBacklog: fromDate must be a date (yyyyMMdd) inside the year');
  }
}

/**
 * Deps that only count: nothing is created or uploaded, the folder id is not written back.
 * `findDayFolder` looks a day folder up without creating it; a missing folder (`id ''`) has no files.
 */
export function dryRunDeps(
  deps: DiaryExportDeps,
  findDayFolder: DiaryExportDeps['ensureDayFolder'] = async () => ({ id: '', created: true }),
): DiaryExportDeps {
  return {
    ...deps,
    ensureDayFolder: findDayFolder,
    listChildren: (token, folderId) => (folderId ? deps.listChildren(token, folderId) : Promise.resolve([])),
    uploadText: async () => 'dry-run',
    writeFolderId: async () => undefined,
  };
}

/**
 * Exports each entry with all parts (`before` undefined), one after the other, and counts the outcomes.
 * Stops before `deadline` (ms, on the `now` clock) and returns the date of the first entry it left.
 */
export async function runDiaryBacklog(
  deps: DiaryExportDeps,
  entries: { key: string; model: DiaryModel }[],
  limit: { deadline: number; now: () => number } = { deadline: Infinity, now: Date.now },
): Promise<DiaryBacklogResult> {
  const result: DiaryBacklogResult = { written: 0, created: 0, unchanged: 0, skipped: {} };
  let token: Promise<string> | undefined;
  const shared: DiaryExportDeps = { ...deps, getToken: () => (token ??= deps.getToken()) };
  for (const { key, model } of entries) {
    if (limit.now() >= limit.deadline) {
      result.nextDate = model.date;
      break;
    }
    const r = await exportDiaryEntry(shared, undefined, model, key);
    if (r.status === 'written') {
      result.written++;
      if (r.created) result.created++;
    } else if (r.status === 'unchanged') {
      result.unchanged++;
    } else {
      result.skipped[r.reason] = (result.skipped[r.reason] ?? 0) + 1;
    }
  }
  return result;
}

function driveDeps(db: Firestore, rootId: string, ownerUid: string, ctx: DiaryExportContext): DiaryExportDeps {
  return {
    rootId,
    ownerUid,
    ctx,
    getToken: () => getDriveAccessToken(DIARY_DRIVE_REFRESH_TOKEN.value(), DIARY_DRIVE_CLIENT_ID.value(), DIARY_DRIVE_CLIENT_SECRET.value()),
    ensureDayFolder,
    listChildren: driveListChildren,
    downloadText: driveDownloadText,
    uploadText: driveUploadText,
    // driveFolderId only: changedExportParts ignores it, so this write-back exports nothing
    writeFolderId: (key, folderId) => db.collection(DiaryCollection).doc(key).update({ driveFolderId: folderId }).then(() => undefined),
    folderAlive: driveFolderAlive,
    readCurrent: async (key) => {
      const doc = await db.collection(DiaryCollection).doc(key).get();
      return doc.exists ? (doc.data() as DiaryModel) : undefined;
    },
  };
}

const BACKLOG_BUDGET_MS = 480_000;

const EXPORT_SECRETS = [DIARY_DRIVE_CLIENT_ID, DIARY_DRIVE_CLIENT_SECRET, DIARY_DRIVE_REFRESH_TOKEN, DIARY_OWNER_UID, DIARY_ARCHIVE_ROOT_ID];

/**
 * The entries written before the trigger existed: the owner's day entries of one year, each
 * exported with all parts. `dryRun` counts without creating or uploading anything.
 */
export const exportDiaryBacklog = onSecureCall<DiaryBacklogRequest, Promise<DiaryBacklogResult>>('exportDiaryBacklog',
  { region: 'europe-west6', enforceAppCheck: true, timeoutSeconds: 540, memory: '512MiB', secrets: EXPORT_SECRETS },
  async (request) => {
    const ownerUid = DIARY_OWNER_UID.value();
    assertBacklogCaller(request.auth?.uid, ownerUid, request.data);
    const rootId = DIARY_ARCHIVE_ROOT_ID.value();
    if (!isDriveId(rootId)) throw new HttpsError('failed-precondition', 'exportDiaryBacklog: DIARY_ARCHIVE_ROOT_ID is not set');
    const db = getFirestore();
    const user = await db.collection(UserCollection).doc(ownerUid).get();
    const tenantId = (user.data()?.['tenants'] as string[] | undefined)?.[0] ?? '';
    if (!tenantId) throw new HttpsError('failed-precondition', 'exportDiaryBacklog: the owner has no tenant');
    const startedAt = Date.now();
    const bounds = diaryYearBounds(request.data.year);
    const from = request.data.fromDate ?? bounds.from;
    const to = bounds.to;
    const snapshot = await db.collection(DiaryCollection)
      .where('authorKey', '==', ownerUid)
      .where('tenants', 'array-contains', tenantId)
      .where('scope', '==', 'day')
      .where('date', '>=', from)
      .where('date', '<=', to)
      .orderBy('date', 'asc')
      .get();
    const ctx = await loadExportContext(db, tenantId);
    const live = driveDeps(db, rootId, ownerUid, ctx);
    const deps = request.data.dryRun ? dryRunDeps(live, (token, root, date) => ensureDayFolder(token, root, date, false)) : live;
    // leave a minute of the 540 s for the reply; a cut-off run names its nextDate to resume from
    const entries = snapshot.docs.map(d => ({ key: d.id, model: d.data() as DiaryModel }));
    const result = await runDiaryBacklog(deps, entries, { deadline: startedAt + BACKLOG_BUDGET_MS, now: Date.now });
    logger.info(`exportDiaryBacklog ${request.data.year}${request.data.dryRun ? ' (dry run)' : ''}: ${JSON.stringify(result)}`);
    return result;
  },
);

export const onDiaryDocWritten = onDocumentWritten(
  {
    document: `${DiaryCollection}/{id}`,
    region: 'europe-west6',
    retry: false,
    timeoutSeconds: 120,
    // one event at a time: two quick saves of a new day would each create the folder and the file
    maxInstances: 1,
    concurrency: 1,
    secrets: EXPORT_SECRETS,
  },
  async (event) => {
    const before = event.data?.before.exists ? (event.data.before.data() as DiaryModel) : undefined;
    const after = event.data?.after.exists ? (event.data.after.data() as DiaryModel) : undefined;
    const ownerUid = DIARY_OWNER_UID.value();
    // cheap gates first: most writes never need the alias read
    if (skipReason(before, after, ownerUid) || !after) return;
    const rootId = DIARY_ARCHIVE_ROOT_ID.value();
    if (!isDriveId(rootId)) {
      logger.error('onDiaryDocWritten: DIARY_ARCHIVE_ROOT_ID is not set to a Drive folder id');
      return;
    }
    const db = getFirestore();
    const diaryKey = event.params.id;
    let ctx: DiaryExportContext;
    try {
      ctx = await loadExportContext(db, after.tenants?.[0] ?? '');
    } catch (error) {
      logger.error(`onDiaryDocWritten: diary ${diaryKey}: alias read failed: ${(error as Error).message}`);
      return;
    }
    const result = await exportDiaryEntry(driveDeps(db, rootId, ownerUid, ctx), before, after, diaryKey);
    logger.info(`onDiaryDocWritten: diary ${diaryKey}: ${result.status}${'reason' in result ? ` (${result.reason})` : ''}`);
  },
);
