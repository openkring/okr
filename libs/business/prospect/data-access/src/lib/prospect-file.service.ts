import { inject, Injectable } from '@angular/core';
import { getAuth } from 'firebase/auth';
import { collection, deleteDoc, doc, getDocs, setDoc } from 'firebase/firestore';
import { deleteObject, getDownloadURL, ref } from 'firebase/storage';

import { activeFirebaseApp, getBkStorage, uploadToFirebaseStorage } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { ProspectCollection, ProspectFileModel, ProspectFilesSubcollection, ProspectModel } from '@okr/shared-models';
import { downloadFile } from '@okr/shared-util-angular';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';

import { prospectFilePath } from '@okr/business-prospect-util';

/**
 * The private files of a prospect (spec 1.209 §4.6): metadata in `prospects/{okey}/files/{id}`, bytes in the
 * private bucket. Both are for the admins of the prospect's tenants only (firestore.rules,
 * storage-private.rules). Throws on failure: the caller shows the message.
 */
@Injectable({ providedIn: 'root' })
export class ProspectFileService {
  private readonly firestoreService = inject(FirestoreService);

  private filesPath(prospectKey: string): string {
    return `${ProspectCollection}/${prospectKey}/${ProspectFilesSubcollection}`;
  }

  /** The files of a prospect, newest first. */
  public async list(prospectKey: string): Promise<ProspectFileModel[]> {
    const snap = await getDocs(collection(this.firestoreService.firestore, this.filesPath(prospectKey)));
    return snap.docs
      .map((d) => ({ ...(d.data() as ProspectFileModel), okey: d.id }))
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  }

  /** Uploads the bytes to the private bucket, then writes the metadata. A failed metadata write removes the bytes again. */
  public async upload(prospect: ProspectModel, file: File, tag = ''): Promise<ProspectFileModel> {
    const key = crypto.randomUUID();
    const tenantId = prospect.tenants[0];
    const storagePath = prospectFilePath(tenantId, prospect.okey, key, file.name);
    await uploadToFirebaseStorage(storagePath, file, 'private');

    const model = new ProspectFileModel(tenantId);
    model.tenants = [...prospect.tenants];
    model.name = file.name;
    model.mimeType = file.type;
    model.size = file.size;
    model.storagePath = storagePath;
    model.tag = tag;
    model.uploadedBy = getAuth(activeFirebaseApp()).currentUser?.uid ?? '';
    model.uploadedAt = getTodayStr(DateFormat.StoreDateTime);

    const { okey: _unused, ...data } = model;
    try {
      await setDoc(doc(this.firestoreService.firestore, this.filesPath(prospect.okey), key), data);
    } catch (e) {
      await deleteObject(ref(getBkStorage('private'), storagePath)).catch(() => undefined);
      throw e;
    }
    return { ...model, okey: key };
  }

  /** Downloads one file through a short-lived download URL of the private bucket. */
  public async download(file: ProspectFileModel): Promise<void> {
    const url = await getDownloadURL(ref(getBkStorage('private'), file.storagePath));
    await downloadFile(url, file.name);
  }

  /** Removes the bytes and the metadata. A missing object is not an error (the metadata still goes). */
  public async delete(prospectKey: string, file: ProspectFileModel): Promise<void> {
    await deleteObject(ref(getBkStorage('private'), file.storagePath)).catch((e: { code?: string }) => {
      if (e?.code !== 'storage/object-not-found') throw e;
    });
    await deleteDoc(doc(this.firestoreService.firestore, this.filesPath(prospectKey), file.okey));
  }
}
