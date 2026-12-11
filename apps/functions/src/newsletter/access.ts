import type { Firestore } from 'firebase-admin/firestore';
import { AppConfigCollection } from '@okr/shared-models';

/** The feature block that owns the newsletter (spec 1.213). */
export const NEWSLETTER_BLOCK = 'newsletter';

/**
 * Is the newsletter block switched on for this tenant? Reads `app-config/{tenantId}.enabledFeatures`,
 * the same doc and field as `contacts-dav/dav-auth.ts`. A missing doc or field means off.
 */
export async function newsletterBlockEnabled(db: Firestore, tenantId: string): Promise<boolean> {
  const snap = await db.collection(AppConfigCollection).doc(tenantId).get();
  if (!snap.exists) return false;
  const enabled = snap.get('enabledFeatures') as string[] | undefined;
  return Array.isArray(enabled) && enabled.includes(NEWSLETTER_BLOCK);
}
