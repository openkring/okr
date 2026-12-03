// apps/functions/src/uhu/admin-helpers.ts
//
// ensureUhuAdminHelpers (spec 1.188 §6): every admin of a club that has UHU on gets a default 2LS helper
// profile `<tenantId>.<personKey>` (`isDefault2ls`, no topics, chat only), created only when missing, so an
// admin who changed or paused it keeps that choice. Removing the admin role pauses a default profile.
// Admins are read from `users` (`roles.admin`), never from custom claims, and `users` is never written.
//
// Idempotent and loop-free: the profile is created with `create()` (a second delivery finds it and does
// nothing) and the triggers write `uhu-helpers`, which neither of them listens to.
// `users/{uid}` fires on every user write, so the trigger exits unless roles.admin, tenants or personKey changed.

import { logger } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';

import { DateFormat, getTodayStr, UHU_TENANT } from '@okr/shared-util-core';
import { isOperatorUserData } from '@okr/shared-util-functions';
import { UhuHelperCollection, UhuHelperModel } from '@okr/shared-models';
import { defaultDisplayName, helperDocId, isUhuEnabled } from '@okr/social-uhu-util';

import { REGION } from './shared';

const FN = 'ensureUhuAdminHelpers';

type Doc = Record<string, unknown> | undefined;

/** The club an admin user belongs to and their person, or undefined when they are not a UHU club admin. */
export function adminSeat(user: Doc): { tenantId: string; personKey: string } | undefined {
  const roles = user?.['roles'];
  const isAdmin = typeof roles === 'object' && roles !== null && (roles as Record<string, unknown>)['admin'] === true;
  const tenants = Array.isArray(user?.['tenants']) ? (user?.['tenants'] as unknown[]).filter((t): t is string => typeof t === 'string') : [];
  const personKey = typeof user?.['personKey'] === 'string' ? (user['personKey'] as string) : '';
  const tenantId = tenants[0] ?? '';
  if (!isAdmin || !personKey || !tenantId || tenants.includes(UHU_TENANT) || isOperatorUserData(user)) return undefined;
  return { tenantId, personKey };
}

/** Did roles.admin, tenants or personKey change between the two versions? */
export function adminRelevantChange(before: Doc, after: Doc): boolean {
  const admin = (d: Doc) => (d?.['roles'] as Record<string, unknown> | undefined)?.['admin'] === true;
  const key = (d: Doc) => JSON.stringify([admin(d), d?.['tenants'] ?? null, d?.['personKey'] ?? null]);
  return key(before) !== key(after);
}

async function uhuEnabledFor(tenantId: string): Promise<boolean> {
  const config = (await getFirestore().collection('app-config').doc(tenantId).get()).data();
  const enabled = config?.['enabledFeatures'];
  return isUhuEnabled(Array.isArray(enabled) ? (enabled as string[]) : undefined);
}

/** Create the default profile unless one exists. Returns true when it was created. */
export async function ensureDefaultHelper(tenantId: string, personKey: string): Promise<boolean> {
  const db = getFirestore();
  const ref = db.collection(UhuHelperCollection).doc(helperDocId('2ls', personKey, tenantId));
  if ((await ref.get()).exists) return false;
  const person = (await db.collection('persons').doc(personKey).get()).data();
  if (!person) {
    logger.warn(`${FN}: person ${personKey} not found, no default profile for ${tenantId}`);
    return false;
  }
  const helper = Object.assign(new UhuHelperModel(), {
    tenants: [tenantId],
    level: '2ls',
    personKey,
    displayName: defaultDisplayName(String(person['firstName'] ?? ''), String(person['lastName'] ?? '')),
    homeTenant: tenantId,
    topicKeys: [],
    channels: ['chat'],
    isDefault2ls: true,
    createdAt: getTodayStr(DateFormat.StoreDateTime),
  }) as unknown as Record<string, unknown>;
  delete helper['okey']; // the document id is the key
  try {
    await ref.create(helper);
    return true;
  } catch (err) {
    if ((err as { code?: number }).code === 6) return false; // a concurrent delivery created it
    throw err;
  }
}

/** Pause a DEFAULT profile (an admin's own profile is left alone); true when it was paused. */
export async function pauseDefaultHelper(tenantId: string, personKey: string): Promise<boolean> {
  const ref = getFirestore().collection(UhuHelperCollection).doc(helperDocId('2ls', personKey, tenantId));
  const data = (await ref.get()).data();
  if (!data || data['isDefault2ls'] !== true || data['isPaused'] === true) return false;
  await ref.update({ isPaused: true });
  return true;
}

/** One user write: create the new seat's profile, pause the one the user no longer holds. */
export async function syncAdminHelpers(before: Doc, after: Doc): Promise<void> {
  if (!adminRelevantChange(before, after)) return;
  const was = adminSeat(before);
  const now = adminSeat(after);
  if (was && (!now || now.tenantId !== was.tenantId || now.personKey !== was.personKey)) {
    await pauseDefaultHelper(was.tenantId, was.personKey);
  }
  if (now && (await uhuEnabledFor(now.tenantId))) await ensureDefaultHelper(now.tenantId, now.personKey);
}

/** The tenant just got UHU (enabledFeatures changed): profiles for all its admins. */
export async function ensureTenantAdminHelpers(tenantId: string): Promise<number> {
  if (!(await uhuEnabledFor(tenantId))) return 0;
  const snap = await getFirestore().collection('users').where('roles.admin', '==', true).get();
  let created = 0;
  for (const doc of snap.docs) {
    const seat = adminSeat(doc.data());
    if (seat?.tenantId === tenantId && (await ensureDefaultHelper(seat.tenantId, seat.personKey))) created += 1;
  }
  return created;
}

export const ensureUhuAdminHelpers = onDocumentWritten({ document: 'users/{uid}', region: REGION }, async (event) => {
  await syncAdminHelpers(event.data?.before?.data(), event.data?.after?.data());
});

export const ensureUhuAdminHelpersOnConfig = onDocumentWritten({ document: 'app-config/{tenantId}', region: REGION }, async (event) => {
  const before = event.data?.before?.data()?.['enabledFeatures'];
  const after = event.data?.after?.data()?.['enabledFeatures'];
  if (!event.data?.after?.exists || JSON.stringify(before ?? null) === JSON.stringify(after ?? null)) return;
  const created = await ensureTenantAdminHelpers(event.params.tenantId);
  if (created > 0) logger.info(`${FN}: ${created} default profile(s) for ${event.params.tenantId}`);
});
