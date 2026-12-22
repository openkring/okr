import { computed, effect, inject, Injectable, Injector, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { map, Observable, of, switchMap, take } from 'rxjs';
import { Platform } from '@ionic/angular';
import { Photo } from '@capacitor/camera';
import { listAll, ref } from 'firebase/storage';

import { ENV, STORAGE } from '@okr/shared-config';
import { THUMBNAIL_SIZE } from '@okr/shared-constants';
import { APP_STORE_MIN, FirestoreService } from '@okr/shared-data-access';
import { AvatarCollection, AvatarModel } from '@okr/shared-models';
import { addImgixParams, getImgixUrl, hasRole, isImage, isOperator, warn } from '@okr/shared-util-core';

import {
  AvatarSubjectType, AvatarWriteContext, avatarDocId, avatarStorageDir, avatarWriteTarget, getAvatarChoices,
  newAvatarModel, readAsFile, sharedAvatarDocId,
} from '@okr/avatar-util';
import { UploadService } from './upload.service';

const AVATAR_SUBJECT_TYPES = ['person', 'org', 'location', 'group', 'responsibility', 'resource'];

export interface UserPhoto {
  filepath: string;
  webviewPath?: string;
}

@Injectable({
  providedIn: 'root',
})
export class AvatarService {
  // Cache for avatar storagePaths to avoid repeated Firestore reads.
  // Key format: the avatar doc id — either tenant-scoped ("p13.person.abc123", this
  // tenant's own picture) or bare ("person.abc123", the shared default). Lookups go
  // through resolveStoragePath(), which prefers the tenant-scoped entry.
  // Using signal to ensure reactivity and real-time updates from Firestore
  private storagePathCache = signal(new Map<string, string | null>());
  // false until the avatars stream emitted once: an empty cache before that does not mean "no shared doc"
  private readonly streamEmitted = signal(false);

  private readonly platform = inject(Platform);
  private readonly firestoreService = inject(FirestoreService);
  private readonly uploadService = inject(UploadService);
  private readonly env = inject(ENV);
  private readonly storage = inject(STORAGE);
  private readonly appStore = inject(APP_STORE_MIN);
  // Kept explicit: toSignal/toObservable below are called from the constructor and are handed
  // this injector rather than relying on an ambient injection context.
  private readonly injector = inject(Injector);

  constructor() {
    // Convert avatar collection Observable to signal for reactive cache updates.
    // Gate the subscription on an authenticated user: the `avatars` collection is
    // protected (rule `allow read: if tenantRead()` → requires a signed-in user), so
    // querying it while logged out yields a permission-denied Listen error. Only open
    // the Firestore Listen once a user doc is present; re-runs on login/logout.
    const avatars = toSignal(
      toObservable(computed(() => !!this.appStore.currentUser()), { injector: this.injector }).pipe(
        switchMap((isAuthenticated) => isAuthenticated
          ? this.firestoreService.searchData<AvatarModel>(
              AvatarCollection,
              // 'system' avatars are the shared defaults (a picture every tenant may show);
              // they arrive in the same stream as this tenant's own avatars.
              [{ key: 'tenants', operator: 'array-contains-any', value: [this.env.tenantId, 'system'] }],
              'none'
            ).pipe(map(list => ({ list, live: true })))
          : of({ list: [] as AvatarModel[], live: false })
        )
      ),
      { initialValue: undefined, injector: this.injector }
    );

    // Use effect to reactively update cache when avatars change
    effect(() => {
      const snapshot = avatars();
      if (snapshot === undefined) return; // the stream has not emitted yet
      const avatarList = snapshot.list;
      const newCache = new Map<string, string | null>();
      for (const avatar of avatarList) {
        newCache.set(avatar.okey, avatar.storagePath || null);
        // Lowercased alias, so a caller holding only a lowercased subject key can look the
        // avatar up (Matrix localparts are the person okey lowercased — see MatrixChatService
        // .personAvatarUrl). The exact-case entry always wins.
        const lower = avatar.okey.toLowerCase();
        if (!newCache.has(lower)) newCache.set(lower, avatar.storagePath || null);
      }
      
      this.storagePathCache.set(newCache);
      // only a snapshot of the authenticated Listen counts; the logged-out placeholder resets it
      this.streamEmitted.set(snapshot.live);
    });
  }

  /**
   * Save a model as a new Firestore document into the database.
   * We use a combination of the modelType and mkey as the document ID.
   * @param model the avatar data to save
   * @returns a Promise of the key of the newly stored model or undefined if the operation failed
   */
  public async updateOrCreate(avatar: AvatarModel): Promise<string | undefined> {
    return await this.firestoreService.updateModel<AvatarModel>(AvatarCollection, avatar, true);
  }

  /**
   * Read an avatar model from Firestore by its key.
   * Reads this tenant's own avatar and falls back to the shared default (see avatarDocId).
   * @param key the key of the avatar in the format ModelType.ModelKey e.g. org.1123123asdf
   * @returns an Observable of the avatar model or undefined if not found
   */
  public read(key: string): Observable<AvatarModel | undefined> {
    if (!key || key.length === 0) return of(undefined);
    return this.firestoreService.readModel<AvatarModel>(AvatarCollection, avatarDocId(this.env.tenantId, key)).pipe(
      switchMap(avatar => avatar ? of(avatar) : this.firestoreService.readModel<AvatarModel>(AvatarCollection, key))
    );
  }

  public getRelStorageUrl(key: string): Observable<string> {
    return this.read(key).pipe(
      take(1), // Complete after first emission to prevent memory leaks
      map(avatar => {
        return avatar?.storagePath ?? '';
      })
    );
  }

  public async saveAvatarPhoto(photo: Photo | File, key: string, tenantId: string, modelName: string): Promise<string | undefined> {
    const file = await readAsFile(photo, this.platform);
    const avatar = newAvatarModel([tenantId], modelName, key, file.name);
    const downloadUrl = await this.uploadService.uploadFile(file, avatar.storagePath, '@avatar/data-access.document.upload.avatar.title')

    if (downloadUrl) {
      await this.writeAvatar(`${modelName}.${key}`, avatar.storagePath);
      // Cache automatically updates via searchData subscription
    }
    return downloadUrl;
  }

  /**
   * The facts avatarWriteTarget needs about the caller, the subject and the cached avatar docs.
   * @param modelType the subject's model type
   * @param okey the subject's key
   */
  private writeContext(modelType: AvatarSubjectType, okey: string): AvatarWriteContext {
    const user = this.appStore.currentUser();
    const person = modelType === 'person' ? this.appStore.allPersons().find(p => p.okey === okey) : undefined;
    return {
      tenantId: this.env.tenantId, // the tenant the avatars stream filters on
      callerPersonKey: this.appStore.currentPerson()?.okey ?? '',
      isPrivileged: hasRole('privileged', user),
      isMemberAdmin: hasRole('memberAdmin', user),
      isOperator: isOperator(user),
      personTenants: person?.tenants,
      sharedExists: this.streamEmitted() ? this.storagePathCache().has(sharedAvatarDocId(modelType, okey)) : 'unknown',
    };
  }

  /**
   * Stores a storagePath as the avatar of the subject `<modelType>.<okey>`: the shared portrait or this
   * tenant's override, as avatarWriteTarget decides. A key with an unknown model type keeps the tenant doc.
   * @returns the avatar doc id, or undefined when nothing was written
   */
  private async writeAvatar(key: string, storagePath: string): Promise<string | undefined> {
    const tenantId = this.env.tenantId;
    const dot = key.indexOf('.');
    const modelType = key.slice(0, dot);
    const okey = key.slice(dot + 1);
    if (dot < 0 || !AVATAR_SUBJECT_TYPES.includes(modelType)) {
      // not an avatar subject: tenant doc as before
      const docId = avatarDocId(tenantId, key);
      return this.storagePathCache().has(docId)
        ? await this.firestoreService.updateFields(AvatarCollection, docId, { storagePath })
        : await this.updateOrCreate({ okey: docId, tenants: [tenantId], storagePath, isArchived: false });
    }
    const subject = modelType as AvatarSubjectType;
    const target = avatarWriteTarget(subject, okey, this.writeContext(subject, okey));
    const overrideId = avatarDocId(tenantId, key);
    if (target.mode === 'override') {
      return await this.updateOrCreate({ okey: target.okey, tenants: target.tenants, storagePath, isArchived: false });
    }
    // updateShared carries only the path: tenants of the shared doc are maintained by the server mirror.
    // FirestoreService reports a denied write by returning undefined (it throws only in tests/mocks), so both
    // count. A refused shared write (e.g. an org the caller may not create, or a legacy bare person doc that
    // does not carry the caller's tenant yet) is kept as this tenant's override.
    let saved: string | undefined;
    try {
      saved = target.mode === 'updateShared'
        ? await this.firestoreService.updateFields(AvatarCollection, target.okey, { storagePath })
        : await this.firestoreService.updateModel<AvatarModel>(
            AvatarCollection, { okey: target.okey, tenants: target.tenants, storagePath, isArchived: false },
            true, undefined, undefined, undefined, true); // no error toast: the override below is the recovery
    } catch (ex) {
      if ((ex as { code?: string }).code !== 'permission-denied') throw ex;
    }
    if (saved === undefined) {
      return await this.updateOrCreate({ okey: overrideId, tenants: [tenantId], storagePath, isArchived: false });
    }
    // The shared portrait is written: this tenant's own override would still hide it from the uploader.
    // Only this tenant's override is removed, never another tenant's.
    if (this.storagePathCache().has(overrideId)) {
      await this.firestoreService.deleteObject(AvatarCollection, overrideId);
    }
    return saved;
  }

  /**
   * List the pictures a subject can choose its avatar from: everything this tenant uploaded for it,
   * the newest first. A failed listing (offline, no access) leaves only the current picture.
   * @param key the key of the avatar in the format ModelType.ModelKey e.g. person.1123123asdf
   */
  public async listAvatarChoices(key: string): Promise<string[]> {
    let paths: string[] = [];
    try {
      const result = await listAll(ref(this.storage, avatarStorageDir(this.env.tenantId, key)));
      paths = result.items.map(item => item.fullPath);
    } catch (ex) {
      warn(`AvatarService.listAvatarChoices -> cannot list the pictures of ${key}: ${ex}`);
    }
    return getAvatarChoices(paths, this.getCachedStoragePath(key) ?? '');
  }

  /**
   * Make an already uploaded picture this tenant's avatar of the subject.
   * Writes the shared portrait or this tenant's override, as avatarWriteTarget decides; an update of
   * the shared document carries only the new path, never tenants.
   * @param key the key of the avatar in the format ModelType.ModelKey e.g. person.1123123asdf
   * @param storagePath the storage path of the picture
   * @returns true if the avatar was changed
   */
  public async selectAvatar(key: string, storagePath: string): Promise<boolean> {
    const saved = await this.writeAvatar(key, storagePath);
    return saved !== undefined;
  }

  /**
   * Get the avatar URL synchronously using cached storagePath.
   * If the storagePath is not cached, returns the default icon URL.
   * The cache is filled by this service's own searchData subscription; until it has emitted,
   * every key resolves to the default icon.
   * 
   * @param key the key of the avatar in the format ModelType.ModelKey e.g. person.1123123asdf
   * @param defaultIcon the default icon to use if there is no avatar
   * @param size the optional size of the image to retrieve; default is THUMBNAIL_SIZE
   * @returns the imgix URL for the avatar or the default icon if no avatar is found
   */
  public getAvatarUrl(key: string, defaultIcon: string, size = THUMBNAIL_SIZE): string {
    const imgixBaseUrl = this.env.services.imgixBaseUrl;
    
    if (!key || key.length === 0) {
      return `${imgixBaseUrl}/logo/icons/${defaultIcon}.svg`;
    }

    const storagePath = this.resolveStoragePath(key);

    // If not in cache or null, return default icon
    if (!storagePath) {
      return `${imgixBaseUrl}/logo/icons/${defaultIcon}.svg`;
    }
    
    // Construct the URL with imgix parameters
    return `${imgixBaseUrl}/${addImgixParams(storagePath, size)}`;
  }

  /**
   * Like getAvatarUrl, but with the caller's own imgix query (e.g. the people section's
   * size, facearea crop and background removal). Non-image avatars (pdf) keep the default params.
   * @param key the key of the avatar in the format ModelType.ModelKey e.g. person.1123123asdf
   * @param defaultIcon the icon shown when the subject has no avatar
   * @param imgixParams the imgix query without '?'
   */
  public getAvatarUrlWithParams(key: string, defaultIcon: string, imgixParams: string): string {
    const storagePath = key ? this.resolveStoragePath(key) : null;
    if (!storagePath || !isImage(storagePath)) return this.getAvatarUrl(key, defaultIcon);
    return `${this.env.services.imgixBaseUrl}/${getImgixUrl(storagePath, imgixParams)}`;
  }

  /**
   * Get the cached storagePath synchronously without constructing a URL.
   * Returns null if not in cache or if the avatar doesn't exist.
   * 
   * @param key the key of the avatar in the format ModelType.ModelKey e.g. person.1123123asdf
   * @returns the storagePath or null if not found or not cached
   */
  public getCachedStoragePath(key: string): string | null {
    if (!key || key.length === 0) return null;
    return this.resolveStoragePath(key);
  }

  /**
   * Resolves a subject key to a cached storagePath: this tenant's own avatar wins,
   * the shared default (bare doc id, tenants: ['system']) is the fallback.
   * @param key the key of the avatar in the format ModelType.ModelKey e.g. person.1123123asdf
   * @returns the storagePath or null when neither is cached
   */
  private resolveStoragePath(key: string): string | null {
    const cache = this.storagePathCache();
    return cache.get(avatarDocId(this.env.tenantId, key)) ?? cache.get(key) ?? null;
  }
}
