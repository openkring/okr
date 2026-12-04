// apps/functions/src/uhu/moderate.ts
//
// moderateUhu (spec 1.188 §16): the operator resolves a report. `hide` archives the reported helper profile,
// request or rating; hiding a rating also takes it out of the helper's (or, for a library entry rating, the entry's)
// `ratingCount` / `ratingSum` — once,
// in the same transaction, and only when the rating was still visible (a second report on the same rating
// changes no counter). `dismiss` only resolves. The target is the REPORT's, read here; a client that names
// another target is refused. An already resolved report is a no-op.
// A library entry (target 'entry', phase B) is hidden by `state: 'hidden'`, not archived: the author can still
// see it, cannot set it back to published (rules), and its thanks / rating counters stay untouched.
// Authorization is `checkOperatorTenant` only — no `requireUhuCaller`: moderation is an operator duty and
// must not depend on the operator tenant enabling UHU or on the operator having a personKey.

import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

import { checkOperatorTenant } from '@okr/shared-util-functions';
import {
  UhuHelperCollection, UhuLibraryCollection, UhuRatingCollection, UhuReportCollection, UhuRequestCollection, type UhuReportTarget,
} from '@okr/shared-models';

import { checkRateLimit } from '../matrix-simple/shared';
import { readKey, REGION, requireAuthUid } from './shared';

const FN = 'moderateUhu';
const COLLECTION_OF: Record<UhuReportTarget, string> = {
  helper: UhuHelperCollection,
  request: UhuRequestCollection,
  rating: UhuRatingCollection,
  entry: UhuLibraryCollection,
};

export async function handleModerateUhu(request: CallableRequest<Record<string, unknown>>): Promise<{ ok: boolean }> {
  const uid = requireAuthUid(request);
  await checkOperatorTenant(request, FN);
  checkRateLimit(uid, FN, 30);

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

    if (action === 'hide' && COLLECTION_OF[target] && targetKey && !targetKey.includes('/')) {
      const targetRef = db.collection(COLLECTION_OF[target]).doc(targetKey);
      const targetDoc = (await tx.get(targetRef)).data();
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

export const moderateUhu = onCall(
  { cors: true, region: REGION, enforceAppCheck: true },
  handleModerateUhu,
);
