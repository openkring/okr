// The blocking function for sign-ins that go straight to Firebase Auth with email and password (spec 1.228, Plan F). Everything
// that ends in a custom token does not come through here: those functions ask sign-in-block.ts themselves.
//
// DANGER. Firebase waits for this function at every such sign-in of every app. An error, or no answer within 7 s, refuses the
// sign-in. So everything that fails here lets the person in. Deleting the function in the Google Cloud
// console or with gcloud while it is registered locks everybody out. `firebase functions:delete` unregisters it first, but rather
// do it by hand: set it to «None» (Firebase console › Authentication › Settings › Blocking functions), sign in to check, delete.
// scripts/deploy-functions.mjs deploys it only when it is named. An ordinary deploy never switches it on again, a named one
// does. The script stops when the function is live but gone from the code.
//
// Firebase calls it after the password, and with a second factor after that one. A sign-in with an email link or another
// provider comes here too and is treated alike. Anonymous sign-ins and custom tokens do not.
import { logger } from 'firebase-functions/v2';
import { beforeUserSignedIn, HttpsError } from 'firebase-functions/v2/identity';
import { safeErrorCode } from '../_shared/error-code';
import { withinBudget } from './activity-check';
import { BLOCK_RECORD_MS, decideSignInBlock, recordBlocked } from './sign-in-block';
import type { SignInToCheck } from './sign-in-block';
import { SERVER_ASNS } from './sweep-step';

/** A second limit around the one of decideSignInBlock (3 s). With the recording the answer is there after 4.2 s at most. */
const DECIDE_MS = 3_200;

/**
 * True when the sign-in must be refused. Never rejects. The decision comes before the event, so that a sign-in from Google's
 * networks raises none: loginWithLoginId and stepUp check passwords from there and have asked already. An unknown network may be
 * theirs too. An attacker on a machine at Google passes as well; the sweep still evaluates that sign-in (sign-in-check.ts).
 */
async function refuses(s: SignInToCheck): Promise<boolean> {
  try {
    const blocked = await withinBudget(decideSignInBlock(s), DECIDE_MS);
    if (!blocked || blocked.geo.asn === 0 || SERVER_ASNS.includes(blocked.geo.asn)) return false;
    await withinBudget(recordBlocked(s, blocked), BLOCK_RECORD_MS)
      .catch((error: unknown) => logger.error(`beforeSignIn: the refusal was not recorded (${safeErrorCode(error)})`));
    return true;
  } catch (error) {
    logger.error(`beforeSignIn: the check failed, the sign-in passes (${safeErrorCode(error)})`);
    return false;
  }
}

export const beforeSignIn = beforeUserSignedIn({ region: 'europe-west6', memory: '256MiB', minInstances: 1 }, async (event) => {
  const uid = event.data?.uid;
  if (!uid) return;
  // method 'password' also tells the sweep that this refusal has its event already
  const refused = await refuses({ uid, ip: event.ipAddress ?? '', userAgent: event.userAgent ?? '', method: 'password' });
  if (refused) throw new HttpsError('permission-denied', 'sign-in-blocked');
});
