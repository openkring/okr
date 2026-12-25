// apps/functions/src/uhu/library-trigger.ts
//
// onUhuLibraryWritten (spec 1.188, owner decision Q2): when an entry enters `review` (an author submits it, or
// edits a published one), every moderator gets a push «Neuer Beitrag zur Prüfung». Best effort: a failed push is
// logged and never fails the trigger. The title and the author are not put into the push.
// Uploaded video (phase B, §10): when the entry is deleted, archived, or names another video path, the previous file
// is deleted from the private bucket (best effort, before the review-push guard). Only a path inside the entry's own
// folder (`isUhuEntryVideoPath`) is ever deleted. A hidden, non-archived entry keeps its file (a moderator may still
// look at it).

import { onDocumentWritten } from 'firebase-functions/v2/firestore';

import { isUhuEntryVideoPath, UHU_MODERATION_URL } from '@okr/social-uhu-util';

import { privateBucket } from '../_storage/private-bucket';
import { pushToUhuModerators } from './moderator-notify';
import { bestEffort, REGION } from './shared';

const FN = 'onUhuLibraryWritten';

interface SnapLike { exists: boolean; data(): Record<string, unknown> | undefined }

/**
 * The video file to delete after a write of entry `id`: the BEFORE path, when it is a valid path of this entry and
 * the entry is gone, was archived (false → true) or names another path now. `undefined` otherwise (also for a
 * hidden entry that keeps its path).
 */
export function uhuVideoToDelete(id: string, before?: Record<string, unknown>, after?: Record<string, unknown>): string | undefined {
  const path = before?.['videoDocumentKey'];
  if (typeof path !== 'string' || !isUhuEntryVideoPath(id, path)) return undefined;
  if (!after) return path;
  if (after['isArchived'] === true && before?.['isArchived'] !== true) return path;
  return after['videoDocumentKey'] !== path ? path : undefined;
}

export async function handleUhuLibraryWritten(event: { params: { id: string }; data?: { before: SnapLike; after: SnapLike } }): Promise<void> {
  const beforeData = event.data?.before.exists ? event.data.before.data() : undefined;
  const afterData = event.data?.after.exists ? event.data.after.data() : undefined;
  const oldVideo = uhuVideoToDelete(event.params.id, beforeData, afterData);
  if (oldVideo) {
    await bestEffort(FN, 'video delete', () => privateBucket().file(oldVideo).delete({ ignoreNotFound: true }));
  }
  const before = beforeData?.['state'];
  const after = afterData?.['state'];
  if (after !== 'review' || before === 'review') return;
  await bestEffort(FN, 'push', () => pushToUhuModerators({
    source: 'uhu',
    type: 'uhu',
    title: 'Neuer Beitrag zur Prüfung',
    body: 'Ein Beitrag in der Bibliothek wartet auf deine Prüfung.',
    url: UHU_MODERATION_URL,
    channelId: `uhu-review-${event.params.id}`,
  }, FN));
}

export const onUhuLibraryWritten = onDocumentWritten(
  { document: 'uhu-library/{id}', region: REGION },
  (event) => handleUhuLibraryWritten(event as never),
);
