import { HttpsError, CallableRequest } from 'firebase-functions/v2/https';
import { Firestore, getFirestore } from 'firebase-admin/firestore';

import { ICEBERG_RESOURCE_TYPE, icebergSnapshotOf, IcebergsRes, USNIC_ICEBERGS_ATTRIBUTION } from '@okr/travel-journal-util';

import { onSecureCall } from '../_shared/secure-call';

/**
 * The iceberg resources of a tenant (type `iceberg`, imported from USNIC by scripts/import-icebergs.ts) as the
 * «Eisberge» layer of the journal map (spec 2.122). Also used by the guest action `icebergs` of `journalGuest`.
 */
export async function icebergsOfTenant(db: Firestore, tenantId: string): Promise<IcebergsRes> {
  if (!tenantId) return { revisedAt: '', icebergs: [], attribution: USNIC_ICEBERGS_ATTRIBUTION };
  const snap = await db.collection('resources')
    .where('type', '==', ICEBERG_RESOURCE_TYPE).where('tenants', 'array-contains', tenantId).get();
  const snapshot = icebergSnapshotOf(snap.docs.map((d) => ({ key: d.id, data: d.data() })));
  return { ...snapshot, attribution: USNIC_ICEBERGS_ATTRIBUTION };
}

/**
 * The icebergs of the caller's tenant for the journal map. The client names the app tenant; the caller must belong
 * to it (users/{uid}.tenants). No schedule: called when a user switches the layer on.
 */
export const getIcebergs = onSecureCall('getIcebergs',
  { region: 'europe-west6', enforceAppCheck: true },
  async (request: CallableRequest<unknown>): Promise<IcebergsRes> => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'User must be authenticated');
    const data = (typeof request.data === 'object' && request.data !== null ? request.data : {}) as Record<string, unknown>;
    const tenantId = data['tenantId'];
    if (typeof tenantId !== 'string' || !/^[a-z0-9_-]{1,40}$/i.test(tenantId)) throw new HttpsError('invalid-argument', 'tenantId');
    const db = getFirestore();
    const user = (await db.collection('users').doc(request.auth.uid).get()).data();
    const tenants = Array.isArray(user?.['tenants']) ? (user['tenants'] as string[]) : [];
    if (!tenants.includes(tenantId)) throw new HttpsError('permission-denied', 'tenant');
    return icebergsOfTenant(db, tenantId);
  },
);
