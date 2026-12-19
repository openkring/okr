// The lock of a Benutzername after too many failed sign-ins (`login-throttle`, see afterFailure in login-id.decide.ts).
import { createHash } from 'node:crypto';

import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentReference } from 'firebase-admin/firestore';

/** `loginId` as normalizeLoginIdInput gives it. */
export const throttleRef = (tenantId: string, loginId: string): DocumentReference =>
  getFirestore().collection('login-throttle').doc(createHash('sha256').update(`${tenantId}:${loginId}`).digest('hex'));
