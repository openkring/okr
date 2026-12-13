// The operator guard every operator-only callable of the website review (spec 1.223) starts with:
// App Check + authentication + `users/{uid}` is the operator (bka admin, see isOperatorUserData).
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import type { Firestore } from 'firebase-admin/firestore';
import { checkAppCheckToken, checkAuthentication, isOperatorUserData } from '@okr/shared-util-functions';

/** Throws `permission-denied` unless the caller is the operator; returns their uid and personKey ('' when unset). */
export async function assertOperator(db: Firestore, request: CallableRequest, cfName: string): Promise<{ uid: string; personKey: string }> {
  checkAppCheckToken(request as never, cfName);
  checkAuthentication(request as never, cfName);
  const uid = request.auth?.uid ?? '';
  const user = (await db.collection('users').doc(uid).get()).data();
  if (!isOperatorUserData(user)) {
    logger.warn(`${cfName}: user ${uid} is not the operator`);
    throw new HttpsError('permission-denied', 'Nur für den Betreiber.');
  }
  const personKey = user?.['personKey'];
  return { uid, personKey: typeof personKey === 'string' ? personKey : '' };
}
