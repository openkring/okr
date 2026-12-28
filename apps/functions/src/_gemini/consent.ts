import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { AI_CONSENT_VERSION } from '@okr/shared-constants';
import { UserCollection, UserModel } from '@okr/shared-models';
import { hasAiConsent } from '@okr/shared-util-core';

/**
 * May this person's content go to Google AI (spec 1.179)? Only a «yes» to the current question counts. No person (a
 * file without `uploadedBy`) means no. Throws when the answer cannot be read, so a caller that can try again does.
 */
export async function readAiConsent(uid: string | undefined): Promise<boolean> {
  if (!uid) return false;
  const snap = await getFirestore().collection(UserCollection).doc(uid).get();
  return hasAiConsent(snap.data() as UserModel | undefined, AI_CONSENT_VERSION);
}

/** Like {@link readAiConsent}, but an unreadable answer means no. */
export async function mayUseAi(uid: string | undefined): Promise<boolean> {
  try {
    return await readAiConsent(uid);
  } catch (err) {
    logger.error('AI consent unreadable, treated as no', { error: (err as Error).message });
    return false;
  }
}

/** The uploader the storage rules tie to a file (`uploaderOk`); files from before 2026-11-27 have none. */
export function uploaderOf(metadata: Record<string, unknown> | undefined): string | undefined {
  const uid = metadata?.['uploadedBy'];
  return typeof uid === 'string' && uid !== '' ? uid : undefined;
}
