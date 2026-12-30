import { randomUUID } from 'node:crypto';
import { HttpsError } from 'firebase-functions/v2/https';
import { FieldValue } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';

import { CONGRATS_VARIANTS, CongratsTemplateCollection, CongratsTemplateFile, CongratsTemplateModel, CongratsVariant, PersonCollection } from '@okr/shared-models';
import { zurichStoreDate } from '@okr/shared-util-core';

import { privateBucket } from '../_storage/private-bucket';
import { CongratsCaller, parseCongratsUpload } from './access';
import { storeTemplateCard } from './birthdays';

export type CongratsTemplateOp =
  | { op: 'templateRead' | 'templateRemoveFile' | 'templateTest'; key: string; variant: CongratsVariant }
  | { op: 'templateUpload'; key: string; variant: CongratsVariant; fileName: string; fileType: string; data: string };

export interface CongratsFileResponse {
  fileType: string;
  /** base64; only for op 'read' and 'templateRead' */
  data: string;
}

export function congratsTemplateFolder(tenantId: string, templateKey: string): string {
  return `tenant/${tenantId}/congrats-templates/${templateKey}/`;
}

/** The drawings of a birthday template and the test card (spec 1.251 §9). The caller's role is checked before. */
export async function handleTemplateOp(input: CongratsTemplateOp, caller: CongratsCaller, db: Firestore): Promise<CongratsFileResponse> {
  const none: CongratsFileResponse = { fileType: '', data: '' };
  if (!CONGRATS_VARIANTS.includes(input.variant)) throw new HttpsError('invalid-argument', 'unknown variant.');
  const ref = db.collection(CongratsTemplateCollection).doc(input.key);
  const stored = (await ref.get()).data() as CongratsTemplateModel | undefined;
  if (!stored || !caller.tenants.includes(stored.tenants[0])) throw new HttpsError('not-found', 'No such template.');
  const template = { ...stored, okey: input.key };

  /** @returns the file that was there before */
  const replace = (file: CongratsTemplateFile | undefined) => db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() as CongratsTemplateModel | undefined;
    tx.update(ref, { [`files.${input.variant}`]: file ?? FieldValue.delete() });
    return current?.files?.[input.variant]?.filePath;
  });

  switch (input.op) {
    case 'templateRead': {
      const file = template.files?.[input.variant];
      if (!file) return none;
      const [bytes] = await privateBucket().file(file.filePath).download();
      return { fileType: file.fileType, data: bytes.toString('base64') };
    }
    case 'templateUpload': {
      const upload = parseCongratsUpload(input.fileType, input.data);
      if (typeof upload === 'string') throw new HttpsError('invalid-argument', upload);
      const filePath = `${congratsTemplateFolder(template.tenants[0], input.key)}${randomUUID()}.${upload.extension}`;
      await privateBucket().file(filePath).save(upload.bytes, { contentType: upload.fileType, resumable: false });
      const previous = await replace({ filePath, fileName: String(input.fileName ?? '').slice(0, 100), fileType: upload.fileType });
      if (previous) await privateBucket().file(previous).delete({ ignoreNotFound: true });
      return none;
    }
    case 'templateRemoveFile': {
      const previous = await replace(undefined);
      if (previous) await privateBucket().file(previous).delete({ ignoreNotFound: true });
      return none;
    }
    case 'templateTest': {
      const person = caller.personKey ? await db.collection(PersonCollection).doc(caller.personKey).get() : undefined;
      if (!person?.exists) throw new HttpsError('failed-precondition', 'The caller has no person.');
      await storeTemplateCard(db, template, {
        key: caller.personKey, firstName: person.get('firstName') ?? '', lastName: person.get('lastName') ?? '',
        gender: input.variant, // 'default' is no gender: the card for everybody else
      }, zurichStoreDate(), randomUUID(), '');
      return none;
    }
    default:
      throw new HttpsError('invalid-argument', 'unknown op.');
  }
}
