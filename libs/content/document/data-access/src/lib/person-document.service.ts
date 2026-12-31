import { inject, Injectable } from '@angular/core';

import { ENV, getBkStorage, uploadToFirebaseStorage } from '@okr/shared-config';
import { downloadFile } from '@okr/shared-util-angular';
import { resolveMimeType } from '@okr/shared-util-core';

import { PERSON_DOCUMENT_NAME_KEY, PersonDocument, personDocumentPath, personDocumentsDir, sortPersonDocuments, toPersonDocument } from '@okr/content-document-util';

/**
 * The personal documents of a person: files in the private bucket, without a Firestore document (see
 * person-document.util.ts). storage-private.rules let the person, privileged, memberAdmin and admin in, always in
 * the app tenant. Throws on failure: the caller shows the message.
 */
@Injectable({ providedIn: 'root' })
export class PersonDocumentService {
  private readonly env = inject(ENV);

  /** The documents of a person, newest first. */
  public async list(personKey: string): Promise<PersonDocument[]> {
    const { getMetadata, listAll, ref } = await import('firebase/storage');
    const { items } = await listAll(ref(await getBkStorage('private'), personDocumentsDir(this.env.tenantId, personKey)));
    return sortPersonDocuments((await Promise.all(items.map((item) => getMetadata(item)))).map(toPersonDocument));
  }

  public async upload(personKey: string, file: File): Promise<void> {
    const path = personDocumentPath(this.env.tenantId, personKey, crypto.randomUUID());
    const { task } = await uploadToFirebaseStorage(path, file, 'private', {
      contentType: resolveMimeType(file.name, file.type),
      customMetadata: { [PERSON_DOCUMENT_NAME_KEY]: file.name },
    });
    await task;
  }

  /** `getBlob`, not a download URL: that carries a token which bypasses the storage rules for good. */
  public async download(personKey: string, document: PersonDocument): Promise<void> {
    const { getBlob, ref } = await import('firebase/storage');
    const blob = await getBlob(ref(await getBkStorage('private'), personDocumentPath(this.env.tenantId, personKey, document.key)));
    const url = URL.createObjectURL(blob);
    try {
      await downloadFile(url, document.name);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** A document that is already gone is not an error. */
  public async delete(personKey: string, document: PersonDocument): Promise<void> {
    const { deleteObject, ref } = await import('firebase/storage');
    await deleteObject(ref(await getBkStorage('private'), personDocumentPath(this.env.tenantId, personKey, document.key)))
      .catch((e: { code?: string }) => {
        if (e?.code !== 'storage/object-not-found') throw e;
      });
  }
}
