import type { Firestore } from 'firebase-admin/firestore';
import { tenantFeatures } from '../contacts-dav/dav-auth';

/** The feature block that owns the newsletter (spec 1.213). */
export const NEWSLETTER_BLOCK = 'newsletter';

/**
 * Is the newsletter block effectively on for this tenant? Uses the same effective set as the UI
 * (catalogue ∩ rollout ∩ enablement, via `tenantFeatures`), so a rolled-back block is off here too.
 * A missing app-config doc means off.
 */
export async function newsletterBlockEnabled(db: Firestore, tenantId: string): Promise<boolean> {
  return (await tenantFeatures(db, tenantId)).has(NEWSLETTER_BLOCK);
}
