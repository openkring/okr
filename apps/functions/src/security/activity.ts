// The raw activity log of the security event detection (spec 1.228 §3.4): every
// captured sign-in, session, export, print, role/credential change, admin action and denial
// roll-up, whether or not a rule fired. Functions write it; no client access. An entry is changed
// only to add the country and network of a sign-in (sign-in-check.ts) and by the retention job.
import { getFirestore } from 'firebase-admin/firestore';
import { SecurityActivityCollection, SecurityActivityModel } from '@okr/shared-models';

const isPlainMap = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/**
 * A model instance as a Firestore document: `okey` is the document id and never stored, and
 * `undefined` values are dropped at the top level and one level deep in map fields (details,
 * before, after). Firestore rejects them, and a security write must never fail on them.
 */
export function toSecurityDoc(model: object): Record<string, unknown> {
  const doc: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(model)) {
    if (k === 'okey' || v === undefined) continue;
    doc[k] = isPlainMap(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) : v;
  }
  return doc;
}

/** Spec 1.228 §3.1: a record without a tenant is filed under `system`. */
export const securityTenants = (tenants: string[] | undefined): string[] => (tenants?.length ? tenants : ['system']);

export type ActivityInput = Partial<SecurityActivityModel> & { type: string; tenants: string[] };

/** gRPC code of a Firestore `create` on an existing document */
const ALREADY_EXISTS = 6;

/**
 * Adds one activity and returns its key. `at` defaults to now (ISO 8601 UTC with ms).
 * With `id` the doc is created under that id; an existing one stays as it is and gives ''.
 */
export async function recordActivity(a: ActivityInput, id?: string): Promise<string> {
  const tenants = securityTenants(a.tenants);
  const model: SecurityActivityModel = Object.assign(new SecurityActivityModel(tenants[0]), toSecurityDoc(a), { tenants });
  if (!model.at) model.at = new Date().toISOString();
  const activities = getFirestore().collection(SecurityActivityCollection);
  if (!id) {
    const ref = activities.doc();
    await ref.set(toSecurityDoc(model));
    return ref.id;
  }
  try {
    await activities.doc(id).create(toSecurityDoc(model));
    return id;
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code === ALREADY_EXISTS) return '';
    throw error;
  }
}
