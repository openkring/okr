import type { DocumentData, Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

import { GroupCollection, UserCollection, type GroupModel, type Roles } from '@okr/shared-models';
import { canManageNewsletter, type NewsletterViewer } from '@okr/shared-util-core';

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

/*-------------------- who is calling, which newsletter (spec 1.213 §5.2) --------------------*/

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v !== '') : [];
}

/**
 * `adminKeys ∪ admins[].key`: legacy documents may carry only `admins[]`, and `canManageNewsletter` reads
 * `adminKeys` only. Empty keys are dropped, so a caller without a person never matches.
 */
export function adminKeysOf(doc: DocumentData): string[] {
  const fromAdmins = Array.isArray(doc['admins'])
    ? (doc['admins'] as unknown[]).map((a) => (a && typeof a === 'object' ? (a as { key?: unknown }).key : undefined))
    : [];
  return [...new Set([...strings(doc['adminKeys']), ...strings(fromAdmins)])];
}

/** A group document as a model: `okey` from the id, admin keys normalised, `memberKeys` / `tenants` as string arrays. */
function asGroup(key: string, data: DocumentData): GroupModel {
  return { ...data, okey: key, adminKeys: adminKeysOf(data), memberKeys: strings(data['memberKeys']), tenants: strings(data['tenants']) } as GroupModel;
}

/**
 * The caller as a newsletter viewer: roles from `users/{uid}.roles` (role claims are never minted).
 * undefined when the user doc is missing or does not belong to `tenantId`. `personKey` may be '' (a user
 * without a person): then only the roles count.
 */
export async function loadViewer(db: Firestore, uid: string, tenantId: string): Promise<NewsletterViewer | undefined> {
  if (!uid || !tenantId) return undefined;
  const user = (await db.collection(UserCollection).doc(uid).get()).data();
  if (!user || !strings(user['tenants']).includes(tenantId)) return undefined;
  const roles = (user['roles'] && typeof user['roles'] === 'object' ? user['roles'] : {}) as Roles;
  const personKey = typeof user['personKey'] === 'string' ? user['personKey'] : '';
  return { personKey, roles, tenantId };
}

export interface LoadedNewsletter { nl: GroupModel; parent?: GroupModel }

/**
 * The newsletter `key` of `tenantId` with its parent group (when the owner is a group of the same tenant).
 * undefined for a missing document, a group that is not a newsletter, or a newsletter of another tenant —
 * all three alike, so a caller cannot probe other tenants. Archived newsletters are returned.
 */
export async function loadNewsletter(db: Firestore, tenantId: string, key: string): Promise<LoadedNewsletter | undefined> {
  if (!tenantId || !key) return undefined;
  const snap = await db.collection(GroupCollection).doc(key).get();
  const data = snap.data();
  if (!snap.exists || !data || data['kind'] !== 'newsletter') return undefined;
  const nl = asGroup(key, data);
  if (!nl.tenants.includes(tenantId)) return undefined;
  if (data['parentModelType'] !== 'group' || typeof data['parentKey'] !== 'string' || !data['parentKey']) return { nl };
  const parentData = (await db.collection(GroupCollection).doc(data['parentKey']).get()).data();
  if (!parentData) return { nl };
  const parent = asGroup(data['parentKey'], parentData);
  // a parent of another tenant grants nothing here
  return parent.tenants.includes(tenantId) ? { nl, parent } : { nl };
}

/** Whether the viewer manages this loaded newsletter: tenant-scoped first, then `canManageNewsletter`. */
export function canManageLoaded(loaded: LoadedNewsletter, viewer: NewsletterViewer): boolean {
  if (!loaded.nl.tenants.includes(viewer.tenantId)) return false;
  return canManageNewsletter(loaded.nl, viewer, loaded.parent);
}

/** Whether the viewer manages the newsletter `key` of the viewer's tenant (spec 1.213 §5.2). */
export async function canManage(db: Firestore, viewer: NewsletterViewer, key: string): Promise<boolean> {
  const loaded = await loadNewsletter(db, viewer.tenantId, key);
  return loaded ? canManageLoaded(loaded, viewer) : false;
}

/**
 * Throws `permission-denied` with `message` unless the caller manages the newsletter `key` of `tenantId`
 * (spec 1.213 §5.2: a manager role, an admin of the newsletter, or an admin of its parent group).
 */
export async function assertNewsletterManager(db: Firestore, uid: string, tenantId: string, key: string, message: string): Promise<void> {
  const viewer = await loadViewer(db, uid, tenantId);
  if (!viewer || !(await canManage(db, viewer, key))) throw new HttpsError('permission-denied', message);
}
