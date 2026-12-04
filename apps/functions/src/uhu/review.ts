// apps/functions/src/uhu/review.ts
//
// reviewUhuEntry (spec 1.188, owner decision Q2): a moderator approves or returns an entry the author submitted
// for review. Approve is the ONLY place that sets `published` / `publishedAt` (the rules forbid clients both);
// reject sets `draft` + `reviewNote` (≤ 500). Only an entry in `review` may be reviewed. One transaction; the
// author's push comes after the commit and is best effort.

import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';

import { zurichStoreDateTime } from '@okr/shared-util-core';
import { UhuLibraryCollection } from '@okr/shared-models';
import { UHU_REVIEW_NOTE_MAX } from '@okr/social-uhu-util';

import { checkRateLimit } from '../matrix-simple/shared';
import { pushToPersons } from '../srv/push';
import { bestEffort, checkUhuModerator, readKey, readText, REGION, tenantOfPerson, uhuLibraryEntryPath } from './shared';

const FN = 'reviewUhuEntry';

export async function handleReviewUhuEntry(request: CallableRequest<Record<string, unknown>>): Promise<{ ok: boolean }> {
  const uid = await checkUhuModerator(request, FN);
  checkRateLimit(uid, FN, 30);

  const data = (request.data ?? {}) as Record<string, unknown>;
  const key = readKey(data['key'], 'key');
  const action = data['action'];
  if (action !== 'approve' && action !== 'reject') throw new HttpsError('invalid-argument', 'action must be approve or reject');
  const note = action === 'reject' ? readText(data['note'], 'note', { max: UHU_REVIEW_NOTE_MAX }).trim() : '';

  const db = getFirestore();
  const ref = db.collection(UhuLibraryCollection).doc(key);
  const entry = await db.runTransaction(async (tx) => {
    const e = (await tx.get(ref)).data();
    if (!e) throw new HttpsError('not-found', 'Entry not found.');
    if (e['state'] !== 'review') throw new HttpsError('failed-precondition', 'notInReview');
    if (action === 'approve') tx.update(ref, { state: 'published', publishedAt: zurichStoreDateTime(), reviewNote: '' });
    else tx.update(ref, { state: 'draft', reviewNote: note });
    return e;
  });

  const authorPersonKey = String(entry['authorPersonKey'] ?? '');
  const title = String(entry['title'] ?? '');
  if (authorPersonKey) {
    const authorTenant = await tenantOfPerson(authorPersonKey);
    await bestEffort(FN, 'push', () => pushToPersons([authorPersonKey], {
      type: 'uhu',
      tenantId: authorTenant,
      title: action === 'approve' ? 'Dein Beitrag ist freigegeben' : 'Dein Beitrag wurde zurückgegeben',
      body: action === 'approve'
        ? `«${title}» ist jetzt in der Bibliothek zu finden.`
        : note ? `«${title}» braucht noch eine Anpassung: ${note}` : `«${title}» braucht noch eine Anpassung.`,
      url: uhuLibraryEntryPath(key),
      channelId: `uhu-entry-${key}`,
    }, FN));
  }
  return { ok: true };
}

export const reviewUhuEntry = onCall(
  { cors: true, region: REGION, enforceAppCheck: true },
  handleReviewUhuEntry,
);
