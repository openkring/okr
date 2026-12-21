import { diaryDayFolderName } from '@okr/content-diary-util';
import { driveCreateFolder, driveFindChild, driveListChildren } from './drive-client';

const FOLDER_MIME = 'application/vnd.google-apps.folder';

/** The archive's decade folder of a store date: `202x` for 2020–2029. */
export function decadeFolderName(date: string): string {
  return `${date.slice(0, 3)}x`;
}

export type DayFolderResult = { id: string; created: boolean } | { ambiguous: true };

/** One level below `parentId`: the existing folder, a new one, or undefined when two share the name. */
async function level(token: string, parentId: string, name: string, create: boolean): Promise<{ id: string; created: boolean } | undefined> {
  const ids = await driveFindChild(token, parentId, name, 'folder');
  if (ids.length > 1) return undefined;
  if (ids.length === 1) return { id: ids[0], created: false };
  return { id: create ? await driveCreateFolder(token, name, parentId) : '', created: true };
}

/**
 * The day folder of `date` (yyyyMMdd) under the archive root: `root → 202x → yyyy → MM → day`, each
 * missing level created (spec 1.34 «Drive-Export»). The day level accepts a titled folder
 * (`20260820doToteFische`): any child of `MM` whose name starts with the date. Two candidates at any
 * level → ambiguous; the caller skips rather than guesses. With `create: false` (a dry run) nothing is
 * created: a missing level returns `{ id: '', created: true }`.
 */
export async function ensureDayFolder(token: string, rootId: string, date: string, create = true): Promise<DayFolderResult> {
  if (!/^\d{8}$/.test(date)) throw new Error(`ensureDayFolder: invalid date ${date}`);
  let parent = rootId;
  let created = false;
  for (const name of [decadeFolderName(date), date.slice(0, 4), date.slice(4, 6)]) {
    const found = await level(token, parent, name, create);
    if (!found) return { ambiguous: true };
    if (!found.id) return found;
    parent = found.id;
    created = found.created;
  }
  const days = created ? [] : (await driveListChildren(token, parent)).filter((f) => f.mimeType === FOLDER_MIME && f.name.startsWith(date));
  if (days.length > 1) return { ambiguous: true };
  if (days.length === 1) return { id: days[0].id, created: false };
  return { id: create ? await driveCreateFolder(token, diaryDayFolderName(date), parent) : '', created: true };
}
