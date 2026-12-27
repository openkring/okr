// apps/functions/src/esign/esign-archive-signed.ts
import { onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import axios from 'axios';
import {
  ALL_ESIGN_SECRETS, REGION,
  getDeepSignAccessToken, getEsignApiBase, isContractRun,
} from './shared';
import { onContractRunChanged } from '../contract/contract-signing';
import { EsignCollection, MeetingCollection, MeetingModelName } from '@okr/shared-models';

/**
 * A fully signed minutes PDF approves its meeting (3.20). `sourceRef` is 'meeting.<okey>', set by
 * MeetingStore. The meeting must belong to the tenant of the run; otherwise it is left as it is.
 * Never throws: a failure is logged and must not stop the archiving.
 */
export async function approveSignedMeeting(
  esignId: string,
  record: { sourceRef?: string; tenantId?: string },
): Promise<void> {
  if (!record.sourceRef?.startsWith(`${MeetingModelName}.`)) return;
  const meetingKey = record.sourceRef.slice(MeetingModelName.length + 1);
  if (!meetingKey) return;
  try {
    const meetingRef = getFirestore().collection(MeetingCollection).doc(meetingKey);
    const tenants: unknown = (await meetingRef.get()).data()?.['tenants'];
    if (!record.tenantId || !Array.isArray(tenants) || !tenants.includes(record.tenantId)) {
      logger.warn('esignArchiveSigned: no such meeting in the tenant of the run', { esignId, meetingKey });
      return;
    }
    await meetingRef.update({ state: 'approved' });
    logger.info('esignArchiveSigned: meeting approved', { esignId, meetingKey });
  } catch (err) {
    logger.error('esignArchiveSigned: failed to approve meeting', { esignId, meetingKey, err });
  }
}

/** the ends of a contract run, which its contract has to know about */
const CONTRACT_RUN_ENDS = ['signed', 'rejected', 'withdrawn', 'error'];

export const esignArchiveSigned = onDocumentUpdated(
  // room for the largest file, and for the time limits of a contract run
  { document: `${EsignCollection}/{esignId}`, region: REGION, secrets: ALL_ESIGN_SECRETS, memory: '512MiB', timeoutSeconds: 120 },
  async (event) => {
    const before = event.data?.before?.data() as { documentStatus: string } | undefined;
    const after  = event.data?.after?.data()  as {
      documentStatus: string;
      deepsignDocumentId: string;
      tenantId: string;
      signedPdfPath?: string;
      sourceRef?: string;
    } | undefined;

    // A contract is filed in its dossier (spec 1.246): nothing below is for it.
    if (after && isContractRun(after)) {
      if (before?.documentStatus !== after.documentStatus && CONTRACT_RUN_ENDS.includes(after.documentStatus)) {
        await onContractRunChanged(event.params.esignId, after);
      }
      return;
    }

    // Only trigger on transition to 'signed'
    if (!after || after.documentStatus !== 'signed') return;
    if (before?.documentStatus === 'signed') return;

    const { esignId } = event.params;

    // Done before (and independently of) the archiving below: the state of the meeting must not
    // depend on DeepSign still serving the signed file.
    await approveSignedMeeting(esignId, after);

    if (after.signedPdfPath) return; // already archived

    try {
      const token = await getDeepSignAccessToken();

      const detailsResponse = await axios.get(
        `${getEsignApiBase()}/documents/${after.deepsignDocumentId}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );

      const documentUrl: string = detailsResponse.data.documentUrl;
      const pdfResponse = await axios.get<ArrayBuffer>(documentUrl, { responseType: 'arraybuffer' });
      const buffer = Buffer.from(pdfResponse.data);

      const signedPdfPath = `tenants/${after.tenantId}/esign/${esignId}/signed.pdf`;
      await getStorage().bucket().file(signedPdfPath).save(buffer, {
        metadata: { contentType: 'application/pdf' },
      });

      await getFirestore().collection(EsignCollection).doc(esignId).update({
        signedPdfPath,
        updatedAt: FieldValue.serverTimestamp(),
      });

      logger.info('esignArchiveSigned: archived', { esignId, signedPdfPath });
    } catch (err) {
      logger.error('esignArchiveSigned: failed to archive', { esignId, err });
    }
  },
);
