// apps/functions/src/esign/esign-get-document-details.ts
import { HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import axios from 'axios';
import {
  ALL_ESIGN_SECRETS, REGION,
  getDeepSignAccessToken, getEsignApiBase, assertEsignAccess,
} from './shared';
import { EsignCollection } from '@okr/shared-models';

import { onSecureCall } from '../_shared/secure-call';
export const esignGetDocumentDetails = onSecureCall<{ esignId: string }>('esignGetDocumentDetails',
  { region: REGION, enforceAppCheck: true, secrets: ALL_ESIGN_SECRETS },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication required');

    const { esignId } = request.data;
    if (!esignId) throw new HttpsError('invalid-argument', 'esignId required');

    const db = getFirestore();
    const snap = await db.collection(EsignCollection).doc(esignId).get();
    if (!snap.exists) throw new HttpsError('not-found', 'Signing process not found');

    const record = snap.data() as { deepsignDocumentId: string; tenantId?: string; ownerUserId?: string; sourceRef?: string };
    await assertEsignAccess(request.auth.uid, record);

    const token = await getDeepSignAccessToken();

    const response = await axios.get(
      `${getEsignApiBase()}/documents/${record.deepsignDocumentId}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );

    return { ...response.data, previewUrl: response.data.documentUrl };
  },
);
