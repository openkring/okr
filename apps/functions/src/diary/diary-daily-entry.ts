import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';

import { diaryAlbumKeys, diaryAutomationOf, dueDiaryEntryDate, getDiaryIndex, newDiary } from '@okr/content-diary-util';
import { DiaryCollection, DiaryModel, DiarySourceModel, DiarySourcesCollection } from '@okr/shared-models';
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
    const diary = dueDiaryEntry(doc.id, doc.data() as Partial<DiarySourceModel>, now);
    if (!diary) continue;
    try {
      const ref = db.collection(DiaryCollection).doc(diary.okey);
      if ((await ref.get()).exists) continue;
      await ref.create(diaryDocument(diary));
      logger.info(`runDiaryDailyEntries: opened ${diary.okey}`);
    } catch (error) {
      // 6 = ALREADY_EXISTS: the author was faster
      if ((error as { code?: number }).code === 6) continue;
      logger.error(`runDiaryDailyEntries: ${diary.okey} not opened`, error as Error);
    }
  }
}
