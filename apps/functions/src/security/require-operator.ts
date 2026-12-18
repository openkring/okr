// The operator check of the security callables (spec 1.228): role claims are never minted, so the caller's users doc decides.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import { UserCollection } from '@okr/shared-models';
import { isOperatorUserData } from '@okr/shared-util-functions';

/** The uid of the operator; throws `unauthenticated` or `permission-denied` for anyone else. */
export async function requireOperator(uid: string | undefined, caller: string): Promise<string> {
  if (!uid) throw new HttpsError('unauthenticated', 'user must be authenticated.');
  const snap = await getFirestore().collection(UserCollection).doc(uid).get();
  if (!isOperatorUserData(snap.data())) {
    logger.error(`${caller}: the caller is not the operator`);
    throw new HttpsError('permission-denied', 'Diese Funktion gibt es nur in der Betreiber-App.');
  }
  return uid;
}
