import { activeFirebaseApp, activeFirebaseUsesEmulators } from './firebase-app';
import { InjectionToken } from "@angular/core";
import { getAuth } from "firebase/auth";
// Type-only: `firebase/storage` registers itself on import (a module side effect), so ANY value
// import of it on the boot path keeps the whole SDK (~11 KB gzip) in the dashboard closure. The SDK
// is loaded on first use instead, through getBkStorage() / uploadToFirebaseStorage() below.
import type { FirebaseStorage, UploadMetadata, UploadTask } from "firebase/storage";

export const STORAGE_EMULATOR_PORT = 9199;

/** Resolves the FirebaseStorage instance of a bucket, loading the Storage SDK on first use. */
export type StorageLoader = (bucket?: StorageBucket) => Promise<FirebaseStorage>;

/**
 * Lazy Firebase Storage: inject it and call it — `ref(await this.storage(), path)`.
 * The value functions (ref, getDownloadURL, …) come from `await import('firebase/storage')` in
 * modules that load at boot; a module that is lazy-loaded itself may import them statically.
 */
export const STORAGE = new InjectionToken<StorageLoader>('Firebase storage', {
  providedIn: 'root',
  factory: () => getBkStorage,
});

export type StorageBucket = 'default' | 'private';
const BUCKET_URLS: Record<StorageBucket, string> = {
  default: 'gs://bkaiser-org.appspot.com',
  // spec 1.82: album videos are write-only for clients (delivery is signed). Few prefixes are readable by a client
  // at all, see storage-private.rules.
  private: 'gs://bkaiser-org-private',
};
export const PRIVATE_BUCKET_URL = BUCKET_URLS.private;

/**
 * Start an upload. Returns the task wrapped in an object: an UploadTask is a thenable, so an async
 * function returning it bare would make `await` wait for the whole upload instead of handing out the
 * task (progress, cancel). `const { task } = await uploadToFirebaseStorage(…)`; `await task` for the snapshot.
 * @param metadata a content type to use instead of `file.type`, and custom metadata kept beside `uploadedBy`
 */
export async function uploadToFirebaseStorage(path: string, file: File, bucket: StorageBucket = 'default',
  metadata: Pick<UploadMetadata, 'contentType' | 'customMetadata'> = {}): Promise<{ task: UploadTask }> {
  const { ref, uploadBytesResumable } = await import('firebase/storage');
  const _storage = await getBkStorage(bucket);
  const _ref = ref(_storage, path);
  const uploadedBy = currentAuthUid();
  // who uploaded the file (Firebase Auth uid = users/{uid}), shown in the image detail view;
  // the content type is still taken from the file when the metadata does not name one
  const customMetadata = { ...metadata.customMetadata, ...(uploadedBy ? { [UPLOADED_BY_METADATA_KEY]: uploadedBy } : {}) };
  const _metadata: UploadMetadata = {
    ...(metadata.contentType ? { contentType: metadata.contentType } : {}),
    ...(Object.keys(customMetadata).length > 0 ? { customMetadata } : {}),
  };
  return { task: uploadBytesResumable(_ref, file, Object.keys(_metadata).length > 0 ? _metadata : undefined) };
}

/** Storage custom metadata key holding the Firebase Auth uid of the uploader (set since 2026-11-27). */
export const UPLOADED_BY_METADATA_KEY = 'uploadedBy';

function currentAuthUid(): string | undefined {
  try {
    return getAuth(activeFirebaseApp()).currentUser?.uid;
  } catch {
    return undefined;
  }
}

// all apps are using the same storage bucket from bkaiser-org.appspot.com
// you need to grant access to the bucket for the app you are using with gsutil tool
// gsutil -m acl ch -r -u service-<project number>@gcp-sa-firebasestorage.iam.gserviceaccount.com gs://bkaiser-org.appspot.com
// see: https://firebase.google.com/docs/storage/web/start?_gl=1*1mibu5l*_up*MQ..*_ga*OTYxNzQxOTMxLjE3MjU1MjMzNTQ.*_ga_CW55HF8NVT*MTcyNTUyMzM1NC4xLjAuMTcyNTUyMzM1NC4wLjAuMA..
/** Storage instances already pointed at the emulator: connect each only once (one per app and bucket). */
const emulatorConnected = new WeakSet<FirebaseStorage>();

export async function getBkStorage(bucket: StorageBucket = 'default'): Promise<FirebaseStorage> {
  try {
    const { connectStorageEmulator, getStorage } = await import('firebase/storage');
    const _firebaseApp = activeFirebaseApp();
    const _storage = getStorage(_firebaseApp, BUCKET_URLS[bucket]);
    // not inject(ENV): getBkStorage also runs outside an injection context (services, after an await)
    if (activeFirebaseUsesEmulators() && !emulatorConnected.has(_storage)) {
      connectStorageEmulator(_storage, 'localhost', STORAGE_EMULATOR_PORT);
      emulatorConnected.add(_storage);
    }
    return _storage;
  }
  catch(ex) {
    console.error(`shared/util/storage.getBkStorage(): ERROR: ${JSON.stringify(ex)}`);
    throw new Error('shared/util/storage.getBkStorage(): ERROR: ' + JSON.stringify(ex));
  }
}

/**
 * see explanation of multi-bucket setup here:
 * https://stackoverflow.com/questions/68340724/how-do-i-create-additional-buckets-in-firebase-cloud-storage-emulator/77936073#77936073
 * This URL has more details on the configuration:

https://firebase.google.com/docs/cli/targets#set-up-deploy-target-storage-database

This documentation page also has information on how to handle multiple buckets with the sdk:

https://firebase.google.com/docs/storage/web/start#use_multiple_storage_buckets

*/