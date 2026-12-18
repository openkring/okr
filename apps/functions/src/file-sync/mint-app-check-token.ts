// apps/functions/src/file-sync/mint-app-check-token.ts
//
// macOS file sync (spec 1.190 §5.3): the sync program runs in Node, signs in as a person with the
// Firebase JS SDK and has no reCAPTCHA, yet App Check is enforced on Firestore and Storage. It gets
// its App Check tokens here. The caller proves who they are with the Firebase ID token (callable
// auth), the function checks the users/{uid} doc and a per-uid hourly limit, then mints a token for
// the dedicated «file-sync» Web App (registered with no attestation provider).

import { getFirestore } from 'firebase-admin/firestore';
import { getAppCheck } from 'firebase-admin/app-check';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';

import { decideMint, MINT_TTL_MILLIS, MINT_WINDOW_MILLIS } from './mint-app-check-token.decide';

import { onSecureCall } from '../_shared/secure-call';
// The «file-sync» Web App (project bkaiser-org). Its id is public, so it is a code constant: a
// defineString param has nowhere to live here, because .env files are git-ignored and dist/apps/functions
// is rebuilt on every deploy (see auth/login-with-login-id.ts). Empty would make the callable answer
// failed-precondition.
export const FILE_SYNC_APP_ID = '1:502368729998:web:0db18cedfc705b218802df';

/** Rate counter doc: server-only, the collection has no client rule (default deny). */
const rateDocPath = (uid: string) => `rate-limits/fileSyncMint_${uid}`;

export interface MintResult { token: string; expireTimeMillis: number }

export const mintFileSyncAppCheckToken = onSecureCall('mintFileSyncAppCheckToken',
  // No App Check on the callable itself: the caller is exactly the client that has no token yet.
  { region: 'europe-west6', enforceAppCheck: false, cors: false },
  async (request): Promise<MintResult> => {
    const uid = request.auth?.uid;
    const appId = FILE_SYNC_APP_ID;
    const db = getFirestore();

    const userSnap = uid ? await db.doc(`users/${uid}`).get() : undefined;
    const userDoc = userSnap?.exists ? (userSnap.data() as Parameters<typeof decideMint>[0]['userDoc']) : undefined;
    const base = { uid, userDoc, appIdConfigured: !!appId };

    const pre = decideMint({ ...base, callsLastHour: 0 });
    if (!pre.ok) throw new HttpsError(pre.code, pre.code);

    // Count this call in a fixed one-hour window; the decision uses the count before this call.
    await db.runTransaction(async (tx) => {
      const ref = db.doc(rateDocPath(uid as string));
      const snap = await tx.get(ref);
      const now = Date.now();
      const state = snap.exists ? (snap.data() as { windowStart: number; count: number }) : undefined;
      const fresh = !state || now - state.windowStart >= MINT_WINDOW_MILLIS;
      const count = fresh ? 0 : state.count;
      const decision = decideMint({ ...base, callsLastHour: count });
      if (!decision.ok) throw new HttpsError(decision.code, decision.code);
      tx.set(ref, { windowStart: fresh ? now : state.windowStart, count: count + 1 });
    });

    const { token, ttlMillis } = await getAppCheck().createToken(appId, { ttlMillis: MINT_TTL_MILLIS });
    logger.info('mintFileSyncAppCheckToken', { uid });
    return { token, expireTimeMillis: Date.now() + ttlMillis };
  },
);
