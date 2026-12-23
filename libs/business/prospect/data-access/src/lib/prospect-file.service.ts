import { inject, Injectable } from '@angular/core';
import { getAuth } from 'firebase/auth';
import { collection, deleteDoc, doc, getDocs, setDoc } from 'firebase/firestore';

import { activeFirebaseApp, ENV, getBkStorage, uploadToFirebaseStorage } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { ProspectCollection, ProspectFileModel, ProspectFilesSubcollection, ProspectModel } from '@okr/shared-models';
import { downloadFile } from '@okr/shared-util-angular';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';

import { isProspectFilePath, prospectFilePath } from '@okr/business-prospect-util';

/**
 * The private files of a prospect (spec 1.209 §4.6): metadata in `prospects/{okey}/files/{id}`, bytes in the
 * private bucket. Both are for the admins of the prospect's tenants only (firestore.rules,
 * storage-private.rules). Throws on failure: the caller shows the message.
 */
@Injectable({ providedIn: 'root' })
export class ProspectFileService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly env = inject(ENV);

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
    const { deleteObject, ref } = await import('firebase/storage');
    const key = crypto.randomUUID();
    // the app tenant, not tenants[0]: the storage rules check the caller as an admin of THIS tenant
    const tenantId = this.env.tenantId;
    if (!prospect.okey || !prospect.tenants.includes(tenantId)) {
      throw new Error(`ProspectFileService.upload: tenant ${tenantId} is not a tenant of prospect ${prospect.okey}`);
    }
    const storagePath = prospectFilePath(tenantId, prospect.okey, key, file.name);
    await (await uploadToFirebaseStorage(storagePath, file, 'private')).task;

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
      await deleteObject(ref(await getBkStorage('private'), storagePath)).catch(() => undefined);
      throw e;
    }
    return { ...model, okey: key };
  }

  /**
   * The object of a file — only when `storagePath` is where this file must be (the document is not trusted:
   * a forged path would make a delete or read hit another object).
   */
  private async objectRef(prospect: ProspectModel, file: ProspectFileModel) {
    if (!isProspectFilePath(file.storagePath, prospect.tenants, prospect.okey, file.okey)) {
      throw new Error(`ProspectFileService: storagePath of file ${file.okey} is not under prospect ${prospect.okey}`);
    }
    const { ref } = await import('firebase/storage');
    return ref(await getBkStorage('private'), file.storagePath);
  }

  /**
   * Downloads one file. `getBlob`, not a download URL: a download URL carries a token that bypasses the
   * storage rules for good, a blob read is checked by the rules every time.
   */
  public async download(prospect: ProspectModel, file: ProspectFileModel): Promise<void> {
    const { getBlob } = await import('firebase/storage');
    const blob = await getBlob(await this.objectRef(prospect, file));
    const url = URL.createObjectURL(blob);
    try {
      await downloadFile(url, file.name);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** Removes the bytes and the metadata. A missing object is not an error (the metadata still goes). */
  public async delete(prospect: ProspectModel, file: ProspectFileModel): Promise<void> {
    const { deleteObject } = await import('firebase/storage');
    await deleteObject(await this.objectRef(prospect, file)).catch((e: { code?: string }) => {
      if (e?.code !== 'storage/object-not-found') throw e;
    });
    await deleteDoc(doc(this.firestoreService.firestore, this.filesPath(prospect.okey), file.okey));
  }
}
