import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions/v2';
import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { onDocumentDeleted } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';

import { CongratsCollection, CongratsModel, UserCollection } from '@okr/shared-models';
import { checkAppCheckToken, checkAuthentication, checkRoles } from '@okr/shared-util-functions';
import { zurichStoreDateTime } from '@okr/shared-util-core';

import { isImpersonated } from '../_shared/impersonation';
import { onSecureCall } from '../_shared/secure-call';
import { privateBucket } from '../_storage/private-bucket';
import { CongratsCaller, congratsFolder, isCongratsOwner, mayReadCongrats, mayUploadCongrats, parseCongratsUpload } from './access';
import { CongratsFileResponse, CongratsTemplateOp, handleTemplateOp } from './template-ops';

const CF_NAME = 'congratsFile';
const REGION = 'europe-west6';

type CongratsFileRequest =
  | { op: 'read' | 'seen' | 'removeFile'; key: string }
  | { op: 'upload'; key: string; fileName: string; fileType: string; data: string }
  | CongratsTemplateOp;

function isTemplateOp(input: CongratsFileRequest): input is CongratsTemplateOp {
  return typeof input.op === 'string' && input.op.startsWith('template');
}

/**
 * The files of the celebration cards (spec 1.251 §7), in the private bucket that no client can reach:
 * `upload` and `removeFile` by the author before delivery, `read` by whoever may read the card, `seen` by the
 * recipient once the card was on screen, `template…` by content admins (template-ops.ts). A card the caller may not read answers like one that does not exist.
 */
export const congratsFile = onSecureCall(CF_NAME,
  { region: REGION, enforceAppCheck: true, cors: true, memory: '512MiB' },
  async (request: CallableRequest<CongratsFileRequest>): Promise<CongratsFileResponse> => {
    checkAppCheckToken(request as never, CF_NAME);
    checkAuthentication(request as never, CF_NAME);
    if (!request.auth || isImpersonated(request.auth.token as { impersonatedBy?: unknown })) throw new HttpsError('permission-denied', 'Not available in this session.');
    const input = request.data;
    if (typeof input?.key !== 'string' || !/^[\w-]{1,128}$/.test(input.key)) throw new HttpsError('invalid-argument', 'key is missing.');

    const db = getFirestore();
    const user = (await db.collection(UserCollection).doc(request.auth.uid).get()).data();
    const caller: CongratsCaller = {
      uid: request.auth.uid,
      personKey: typeof user?.['personKey'] === 'string' ? user['personKey'] : '',
      tenants: Array.isArray(user?.['tenants']) ? user['tenants'] : [],
    };
    if (isTemplateOp(input)) {
      await checkRoles(request as never, CF_NAME, ['contentAdmin']);
      return handleTemplateOp(input, caller, db);
    }
    const ref = db.collection(CongratsCollection).doc(input.key);
    const card = (await ref.get()).data() as CongratsModel | undefined;
    const none: CongratsFileResponse = { fileType: '', data: '' };
    if (!card || !mayReadCongrats(card, caller)) throw new HttpsError('not-found', 'No such card.');

    switch (input.op) {
      case 'read': {
        if (!card.filePath) return none;
        const [bytes] = await privateBucket().file(card.filePath).download();
        return { fileType: card.fileType, data: bytes.toString('base64') };
      }
      case 'seen':
        if (isCongratsOwner(card, caller) && !card.shownAt) await ref.update({ shownAt: zurichStoreDateTime() });
        return none;
      case 'upload':
      case 'removeFile': {
        if (!mayUploadCongrats(card, caller)) throw new HttpsError('failed-precondition', 'The card is already delivered.');
        await checkRoles(request as never, CF_NAME, ['contentAdmin']);
        let next = { filePath: '', fileName: '', fileType: '' };
        if (input.op === 'upload') {
          const upload = parseCongratsUpload(input.fileType, input.data);
          if (typeof upload === 'string') throw new HttpsError('invalid-argument', upload);
          const filePath = `${congratsFolder(card.tenants[0], input.key)}${randomUUID()}.${upload.extension}`;
          await privateBucket().file(filePath).save(upload.bytes, { contentType: upload.fileType, resumable: false });
          next = { filePath, fileName: String(input.fileName ?? '').slice(0, 100), fileType: upload.fileType };
        }
        // checked again together with the write: the card may have been delivered while the file was stored
        const replaced = await db.runTransaction(async (tx) => {
          const current = (await tx.get(ref)).data() as CongratsModel | undefined;
          if (!current || !mayUploadCongrats(current, caller)) return undefined;
          tx.update(ref, next);
          return current.filePath ?? '';
        });
        const obsolete = replaced ?? next.filePath;
        if (obsolete) await privateBucket().file(obsolete).delete({ ignoreNotFound: true });
        if (replaced === undefined) throw new HttpsError('failed-precondition', 'The card is already delivered.');
        return none;
      }
      default:
        throw new HttpsError('invalid-argument', 'unknown op.');
    }
  },
);

/** Removes the files of a deleted card, whoever deleted it (author, recipient, erasure, tenant exit). */
export const onCongratsDeleted = onDocumentDeleted({ region: REGION, document: `${CongratsCollection}/{id}`, retry: true }, async (event) => {
  const tenantId: unknown = event.data?.data()?.['tenants']?.[0];
  if (typeof tenantId !== 'string' || tenantId === '') return;
  await privateBucket().deleteFiles({ prefix: congratsFolder(tenantId, event.params['id']) });
  logger.info(`onCongratsDeleted: removed the files of ${event.params['id']}`);
});
