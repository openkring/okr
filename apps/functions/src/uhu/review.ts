// apps/functions/src/uhu/review.ts
//
// reviewUhuEntry (spec 1.188, owner decision Q2): a moderator approves or returns an entry the author submitted
// for review. Approve is the ONLY place that sets `published` / `publishedAt` (the rules forbid clients both);
// reject sets `draft` + `reviewNote` (≤ 500). Only a non-archived entry in `review` may be reviewed, and not by
// its own author unless that is the operator (`ownEntry`). Approve carries `fingerprint`, the
// `uhuEntryFingerprint` of the version the moderator read: an entry whose content changed since is refused
// (`changed`), so an author cannot swap the text between reading and approval. One transaction; the
// author's push comes after the commit and is best effort.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';

import { zurichStoreDateTime } from '@okr/shared-util-core';
import { UhuLibraryCollection } from '@okr/shared-models';
import { UHU_REVIEW_NOTE_MAX, uhuEntryFingerprint } from '@okr/social-uhu-util';

import { checkRateLimit } from '../matrix-simple/shared';
import { pushToPersons } from '../srv/push';
import { bestEffort, checkUhuModeratorCaller, readKey, readText, REGION, tenantOfPerson, uhuLibraryEntryPath } from './shared';

import { onSecureCall } from '../_shared/secure-call';
const FN = 'reviewUhuEntry';

export async function handleReviewUhuEntry(request: CallableRequest<Record<string, unknown>>): Promise<{ ok: boolean }> {
  const caller = await checkUhuModeratorCaller(request, FN);
  checkRateLimit(caller.uid, FN, 30);

  const data = (request.data ?? {}) as Record<string, unknown>;
  const key = readKey(data['key'], 'key');
  const action = data['action'];
  if (action !== 'approve' && action !== 'reject') throw new HttpsError('invalid-argument', 'action must be approve or reject');
  const note = action === 'reject' ? readText(data['note'], 'note', { max: UHU_REVIEW_NOTE_MAX }).trim() : '';
  const seen = action === 'approve' ? readText(data['fingerprint'], 'fingerprint', { min: 64, max: 64, required: true }) : '';

  const db = getFirestore();
  const ref = db.collection(UhuLibraryCollection).doc(key);
  const entry = await db.runTransaction(async (tx) => {
    const e = (await tx.get(ref)).data();
    if (!e) throw new HttpsError('not-found', 'Entry not found.');
    if (e['state'] !== 'review') throw new HttpsError('failed-precondition', 'notInReview');
    // an entry its author removed while in review is gone: approving it would publish deleted content
    if (e['isArchived'] === true) throw new HttpsError('failed-precondition', 'notInReview');
    // a volunteer moderator never reviews their own entry (ruling R6); the operator may
    if (!caller.isOperator && caller.personKey && e['authorPersonKey'] === caller.personKey) throw new HttpsError('failed-precondition', 'ownEntry');
    if (action === 'approve' && (await uhuEntryFingerprint(e)) !== seen) throw new HttpsError('failed-precondition', 'changed');
    if (action === 'approve') tx.update(ref, { state: 'published', publishedAt: zurichStoreDateTime(), reviewNote: '' });
    else tx.update(ref, { state: 'draft', reviewNote: note });
    return e;
  });

  const authorPersonKey = String(entry['authorPersonKey'] ?? '');
  const title = String(entry['title'] ?? '');
  if (authorPersonKey) {
    const authorTenant = await tenantOfPerson(authorPersonKey);
    await bestEffort(FN, 'push', () => pushToPersons([authorPersonKey], {
      source: 'uhu',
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

export const reviewUhuEntry = onSecureCall('reviewUhuEntry',
  { cors: true, region: REGION, enforceAppCheck: true },
  handleReviewUhuEntry,
);
