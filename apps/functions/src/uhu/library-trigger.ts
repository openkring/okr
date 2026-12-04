// apps/functions/src/uhu/library-trigger.ts
//
// onUhuLibraryWritten (spec 1.188, owner decision Q2): when an entry enters `review` (an author submits it, or
// edits a published one), every moderator gets a push «Neuer Beitrag zur Prüfung». Best effort: a failed push is
// logged and never fails the trigger. The title and the author are not put into the push.

import { onDocumentWritten } from 'firebase-functions/v2/firestore';

import { UHU_MODERATION_URL } from '@okr/social-uhu-util';

import { pushToUhuModerators } from './moderator-notify';
import { bestEffort, REGION } from './shared';

const FN = 'onUhuLibraryWritten';

interface SnapLike { exists: boolean; data(): Record<string, unknown> | undefined }

export async function handleUhuLibraryWritten(event: { params: { id: string }; data?: { before: SnapLike; after: SnapLike } }): Promise<void> {
  const before = event.data?.before.exists ? event.data.before.data()?.['state'] : undefined;
  const after = event.data?.after.exists ? event.data.after.data()?.['state'] : undefined;
  if (after !== 'review' || before === 'review') return;
  await bestEffort(FN, 'push', () => pushToUhuModerators({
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
