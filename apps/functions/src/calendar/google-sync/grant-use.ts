// apps/functions/src/calendar/google-sync/grant-use.ts
//
// Google keeps one grant per account and OAuth client: revoking any of its refresh tokens cuts off all of
// them. Drive connections and calendar syncs (also of other clubs) share that client, so a token is only
// revoked when nothing else uses the account.

import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { CalendarSyncCollection, ProviderConnectionCollection } from '@okr/shared-models';

/** An active Drive connection or a calendar sync that is not revoked, other than `ownPath`, of this account. */
export async function otherGrantInUse(email: string, ownPath: string): Promise<boolean> {
  if (!email) return false;
  const db = getFirestore();
  const [connections, syncs] = await Promise.all([
    db.collection(ProviderConnectionCollection).where('accountEmail', '==', email).get(),
    db.collection(CalendarSyncCollection).where('accountEmail', '==', email).get(),
  ]);
  return connections.docs.some(d => d.ref.path !== ownPath && d.data()['status'] === 'active')
    || syncs.docs.some(d => d.ref.path !== ownPath && d.data()['state'] !== 'revoked');
}

export interface RevokeDeps {
  otherGrantInUse(email: string, ownPath: string): Promise<boolean>;
  revokeToken(token: string): Promise<void>;
}

/**
 * Best effort, never throws. Without a known account, or when its use cannot be told, the grant stays:
 * a leftover grant is harmless, a cut-off connection is not.
 */
export async function revokeUnlessShared(token: string, email: string, ownPath: string, deps: RevokeDeps): Promise<void> {
  try {
    if (!email || await deps.otherGrantInUse(email, ownPath)) return;
    await deps.revokeToken(token);
  } catch (err) {
    logger.warn('google grant not revoked', { path: ownPath, error: err instanceof Error ? err.name : 'unknown' });
  }
}
