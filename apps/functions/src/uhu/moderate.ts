// apps/functions/src/uhu/moderate.ts
//
// moderateUhu (spec 1.188 §16): a moderator (the operator or a `roles.uhuModerator` user) resolves a report. `hide` archives the reported helper profile,
// request or rating; hiding a rating also takes it out of the helper's (or, for a library entry rating, the entry's)
// `ratingCount` / `ratingSum` — once,
// in the same transaction, and only when the rating was still visible (a second report on the same rating
// changes no counter). `dismiss` only resolves. The target is the REPORT's, read here; a client that names
// another target is refused. An already resolved report is a no-op.
// A library entry (target 'entry', phase B) is hidden by `state: 'hidden'`, not archived: the author can still
// see it, cannot set it back to published (rules), and its thanks / rating counters stay untouched.
// Authorization is `checkUhuModeratorCaller` only — no `requireUhuCaller`: moderation must not depend on the
// caller's tenant enabling UHU or on a personKey. A volunteer moderator is refused (`ownTarget`) on a report about
// themselves (`uhuReportTargetPersonKeys`); the operator is not.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import {
  UhuHelperCollection, UhuLibraryCollection, UhuRatingCollection, UhuReportCollection, UhuRequestCollection, type UhuReportTarget,
} from '@okr/shared-models';

import { uhuReportTargetPersonKeys } from '@okr/social-uhu-util';

import { checkRateLimit } from '../matrix-simple/shared';
import { checkUhuModeratorCaller, readKey, REGION } from './shared';

import { onSecureCall } from '../_shared/secure-call';
const FN = 'moderateUhu';
const COLLECTION_OF: Record<UhuReportTarget, string> = {
  helper: UhuHelperCollection,
  request: UhuRequestCollection,
  rating: UhuRatingCollection,
  entry: UhuLibraryCollection,
};

export async function handleModerateUhu(request: CallableRequest<Record<string, unknown>>): Promise<{ ok: boolean }> {
  const caller = await checkUhuModeratorCaller(request, FN);
  checkRateLimit(caller.uid, FN, 30);

  const data = (request.data ?? {}) as Record<string, unknown>;
  const reportKey = readKey(data['reportKey'], 'reportKey');
  const action = data['action'];
  if (action !== 'hide' && action !== 'dismiss') throw new HttpsError('invalid-argument', 'action must be hide or dismiss');

  const db = getFirestore();
  const reportRef = db.collection(UhuReportCollection).doc(reportKey);
  await db.runTransaction(async (tx) => {
    const report = (await tx.get(reportRef)).data();
    if (!report) throw new HttpsError('not-found', 'Report not found.');
    const target = report['target'] as UhuReportTarget;
    const targetKey = String(report['targetKey'] ?? '');
    if ((data['target'] !== undefined && data['target'] !== target) || (data['targetKey'] !== undefined && data['targetKey'] !== targetKey)) {
      throw new HttpsError('invalid-argument', 'target does not match the report');
    }
    if (report['state'] === 'resolved') return;

    const targetRef = COLLECTION_OF[target] && targetKey && !targetKey.includes('/')
      ? db.collection(COLLECTION_OF[target]).doc(targetKey) : undefined;
    const targetDoc = targetRef ? (await tx.get(targetRef)).data() : undefined;
    // a volunteer moderator never resolves a report about themselves (ruling R6, like reviewUhuEntry's ownEntry);
    // the operator may. A rating of a library entry is about the entry's author.
    if (!caller.isOperator && caller.personKey) {
      const involved = uhuReportTargetPersonKeys(target, targetDoc);
      const ratedEntryKey = target === 'rating' ? String(targetDoc?.['entryKey'] ?? '') : '';
      if (ratedEntryKey && !ratedEntryKey.includes('/')) {
        const author = (await tx.get(db.collection(UhuLibraryCollection).doc(ratedEntryKey))).data()?.['authorPersonKey'];
        if (typeof author === 'string') involved.push(author);
      }
      if (involved.includes(caller.personKey)) throw new HttpsError('failed-precondition', 'ownTarget');
    }

    if (action === 'hide' && targetRef) {
      if (target === 'entry') {
        if (targetDoc && targetDoc['state'] !== 'hidden') tx.update(targetRef, { state: 'hidden' });
      } else if (targetDoc && targetDoc['isArchived'] !== true) {
        if (target === 'rating') {
          // a helper rating moves the helper's counters back, a library entry rating (phase B) the entry's
          const entryKey = String(targetDoc['entryKey'] ?? '');
          const helperKey = String(targetDoc['helperKey'] ?? '');
          const ownerRef = entryKey && !entryKey.includes('/')
            ? db.collection(UhuLibraryCollection).doc(entryKey)
            : helperKey && !helperKey.includes('/') ? db.collection(UhuHelperCollection).doc(helperKey) : undefined;
          const ownerExists = ownerRef ? (await tx.get(ownerRef)).exists : false;
          const stars = Number(targetDoc['stars']) || 0;
          if (ownerRef && ownerExists) {
            tx.update(ownerRef, { ratingCount: FieldValue.increment(-1), ratingSum: FieldValue.increment(-stars) });
          }
        }
        tx.update(targetRef, { isArchived: true });
      }
    }
    tx.update(reportRef, { state: 'resolved' });
  });
  return { ok: true };
}

export const moderateUhu = onSecureCall('moderateUhu',
  { cors: true, region: REGION, enforceAppCheck: true },
  handleModerateUhu,
);
