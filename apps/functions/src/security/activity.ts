// The raw, append-only activity log of the security event detection (spec 1.228 §3.4): every
// captured sign-in, session, export, print, role/credential change, admin action and denial
// roll-up, whether or not a rule fired. Functions write it; no client access.
import { getFirestore } from 'firebase-admin/firestore';
import { SecurityActivityCollection, SecurityActivityModel } from '@okr/shared-models';

/**
 * A model instance as a Firestore document: `okey` is the document id and never stored, and
 * `undefined` values are dropped (Firestore rejects them; a Partial input may carry them).
 */
export function toSecurityDoc(model: object): Record<string, unknown> {
  const doc: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(model)) {
    if (k !== 'okey' && v !== undefined) doc[k] = v;
  }
  return doc;
}

/** Appends one activity and returns its key. `at` defaults to now (ISO 8601 UTC with ms). */
export async function recordActivity(a: Partial<SecurityActivityModel> & { type: string; tenants: string[] }): Promise<string> {
  const model: SecurityActivityModel = Object.assign(new SecurityActivityModel(a.tenants[0] ?? 'system'), toSecurityDoc(a));
  if (!model.at) model.at = new Date().toISOString();
  const ref = getFirestore().collection(SecurityActivityCollection).doc();
  await ref.set(toSecurityDoc(model));
  return ref.id;
}
