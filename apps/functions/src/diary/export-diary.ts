import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';
import { Firestore, getFirestore } from 'firebase-admin/firestore';

import {
  changedExportParts, DIARY_FILE_NAME, diaryAvatarName, DiaryExportContext, diaryFileName, isDiaryCalendarDay,
  mergeDiaryFile, parseDiaryMarkdown, renderDiaryMarkdown, toDiaryFile, withDiaryLocations,
} from '@okr/content-diary-util';
import { AliasCollection, AliasModel, AvatarInfo, DiaryCollection, DiaryModel } from '@okr/shared-models';
import { toAliasSlug } from '@okr/system-alias-util';

import { driveDownloadText, driveListChildren, driveUploadText, getDriveAccessToken, isDriveId } from './drive-client';
import { DayFolderResult, ensureDayFolder } from './drive-day-folder';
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
}

/** `bka__travel__<slug>` → `<slug>`; '' for no trip. */
export function tripSlugOf(tripKey: string): string {
  return tripKey ? tripKey.slice(tripKey.lastIndexOf('__') + 2) : '';
}

function skipReason(before: DiaryModel | undefined, after: DiaryModel | undefined, ownerUid: string): string {
  if (!after) return 'deleted';
  if (after.isArchived) return 'archived';
  if (!isArchiveOwner(after.authorKey, ownerUid)) return 'not-owner';
  if (after.scope !== 'day' || !isDiaryCalendarDay(after.date)) return 'not-a-day';
  if (changedExportParts(before, after).length === 0) return 'no-change';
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

  let step = 'token';
  try {
    const token = await deps.getToken();
    step = 'folder';
    let folderId = isDriveId(after.driveFolderId ?? '') ? after.driveFolderId : '';
    if (!folderId) {
      const found = await deps.ensureDayFolder(token, deps.rootId, after.date);
      if ('ambiguous' in found) {
        logger.warn(`exportDiaryEntry: ambiguous day folder for diary ${diaryKey}`);
        return { status: 'skipped', reason: 'ambiguous-folder' };
      }
      folderId = found.id;
      await deps.writeFolderId(diaryKey, folderId);
    }

    step = 'file';
    const files = (await deps.listChildren(token, folderId)).filter(f => DIARY_FILE_NAME.test(f.name));
    if (files.length > 1) {
      logger.warn(`exportDiaryEntry: ${files.length} diary files in the day folder of diary ${diaryKey}`);
      return { status: 'skipped', reason: 'ambiguous-file' };
    }
    const generated = toDiaryFile(after, deps.ctx);
    if (files.length === 0) {
      step = 'upload';
      const fileId = await deps.uploadText(token, { parentId: folderId, name: diaryFileName(after) }, renderDiaryMarkdown(generated));
      return { status: 'written', fileId, created: true };
    }

    step = 'download';
    const existing = await deps.downloadText(token, files[0].id);
    step = 'merge';
    const text = renderDiaryMarkdown(mergeDiaryFile(parseDiaryMarkdown(existing), generated, parts));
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
  const snapshot = await db.collection(AliasCollection)
    .where('tenants', 'array-contains', tenantId)
    .where('space', 'in', ['person', 'location'])
    .get();
  const slugs = slugsByTarget(snapshot.docs.map(d => d.data() as AliasModel));
  return {
    personSlug: a => avatarSlug(slugs, 'person', a),
    locationSlug: a => avatarSlug(slugs, 'location', a),
    tripSlug: tripSlugOf,
  };
}

export const onDiaryDocWritten = onDocumentWritten(
  {
    document: `${DiaryCollection}/{id}`,
    region: 'europe-west6',
    retry: false,
    timeoutSeconds: 120,
    secrets: [DIARY_DRIVE_CLIENT_ID, DIARY_DRIVE_CLIENT_SECRET, DIARY_DRIVE_REFRESH_TOKEN, DIARY_OWNER_UID, DIARY_ARCHIVE_ROOT_ID],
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
    const result = await exportDiaryEntry({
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
    }, before, after, diaryKey);
    logger.info(`onDiaryDocWritten: diary ${diaryKey}: ${result.status}${'reason' in result ? ` (${result.reason})` : ''}`);
  },
);
