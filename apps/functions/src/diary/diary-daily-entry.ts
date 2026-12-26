import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';

import { diaryAlbumKeys, diaryAutomationOf, dueDiaryEntryDate, getDiaryIndex, newDiary } from '@okr/content-diary-util';
import { DiaryCollection, DiaryModel, DiarySourceModel, DiarySourcesCollection, UserCollection } from '@okr/shared-models';
import { removeKeyFromOkrModel } from '@okr/shared-util-core';

/**
 * A blank entry as the automation writes it. A draft, unlike an entry opened by hand: the feature lines of the day
 * (`appendToDiary`: tasks, Jass, recordings) are never added to a final one, and nobody has read this one yet.
 */
export function automaticDiary(tenantId: string, authorKey: string, date: string): DiaryModel {
  const diary = newDiary(tenantId, authorKey, date);
  diary.status = 'draft';
  return diary;
}

/** The document to store: derived fields filled, no okey, no `undefined` (the Admin SDK rejects it). */
export function diaryDocument(diary: DiaryModel): Record<string, unknown> {
  const complete = { ...diary, albumKeys: diaryAlbumKeys(diary), index: getDiaryIndex(diary) };
  return JSON.parse(JSON.stringify(removeKeyFromOkrModel(complete)));
}

/**
 * The tenant of the owner's diary, or undefined. The settings doc is written by its owner, so its `tenants` proves
 * nothing: the user must be active and belong to that tenant. Without this check the functions, which bypass the
 * rules, would write into (or read the places of) any tenant named there.
 */
export async function ownDiaryTenant(db: Firestore, uid: string, source: Partial<DiarySourceModel> | undefined): Promise<string | undefined> {
  const tenantId: unknown = source?.tenants?.[0];
  if (typeof tenantId !== 'string' || !tenantId || source?.authorKey !== uid) return undefined;
  const user = (await db.collection(UserCollection).doc(uid).get()).data();
  if (!user || user['isArchived'] === true) return undefined;
  const tenants: unknown = user['tenants'];
  return Array.isArray(tenants) && tenants.includes(tenantId) ? tenantId : undefined;
}

/** The entry that is due for one settings doc; undefined when off, too early, or the doc is not its owner's. Pure. */
export function dueDiaryEntry(uid: string, source: Partial<DiarySourceModel>, now: Date): DiaryModel | undefined {
  const tenantId = source.tenants?.[0];
  if (!tenantId || source.authorKey !== uid) return undefined;
  const date = dueDiaryEntryDate(diaryAutomationOf(source), now);
  return date ? automaticDiary(tenantId, uid, date) : undefined;
}

/**
 * Opens today's entry in every diary that asked for it (spec 1.245). `create` fails on an existing document, so an
 * entry the author already wrote, or archived, is never touched. One failing diary does not stop the others.
 */
export async function runDiaryDailyEntries(now: Date = new Date(), db: Firestore = getFirestore()): Promise<void> {
  const sources = await db.collection(DiarySourcesCollection).where('automation.createEntry', '==', true).get();
  for (const doc of sources.docs) {
    // everything about one owner stays inside the try: a malformed settings doc must not stop the others
    try {
      const source = doc.data() as Partial<DiarySourceModel>;
      const diary = dueDiaryEntry(doc.id, source, now);
      if (!diary) continue;
      const ref = db.collection(DiaryCollection).doc(diary.okey);
      if ((await ref.get()).exists) continue;
      if (!(await ownDiaryTenant(db, doc.id, source))) continue;
      await ref.create(diaryDocument(diary));
      logger.info(`runDiaryDailyEntries: opened ${diary.okey}`);
    } catch (error) {
      // 6 = ALREADY_EXISTS: the author was faster
      if ((error as { code?: number }).code === 6) continue;
      logger.error(`runDiaryDailyEntries: entry of ${doc.id} not opened`, error as Error);
    }
  }
}
