import { Photo } from '@capacitor/camera';
import { Filesystem } from '@capacitor/filesystem';
import { Platform } from '@ionic/angular/lazy';

import { AvatarDirectory, AvatarModel, OrgModelName, PersonModelName } from '@okr/shared-models';
import { blobToFile, die, getPartsOfTupel, isImage, OPERATOR_TENANT_ID } from '@okr/shared-util-core';

export type AvatarSubjectType = 'person' | 'org' | 'location' | 'group' | 'responsibility' | 'resource';
export type SharedExists = boolean | 'unknown';

export interface AvatarWriteContext {
  /** the app tenant */
  tenantId: string;
  /** '' when unknown */
  callerPersonKey: string;
  /** privileged or admin */
  isPrivileged: boolean;
  isMemberAdmin: boolean;
  /** admin whose users.tenants is [OPERATOR_TENANT_ID] */
  isOperator: boolean;
  /** persons/<okey>.tenants, only for modelType 'person' */
  personTenants?: string[];
  /** does the bare `<modelType>.<okey>` doc exist? */
  sharedExists: SharedExists;
}

/** An update of the shared doc writes only `storagePath`; `tenants` is maintained by the server mirror. */
export type AvatarWriteTarget =
  | { okey: string; mode: 'updateShared' }
  | { okey: string; tenants: string[]; mode: 'createShared' | 'override' };

const AVATAR_MODEL_TYPES = ['person', 'org', 'group', 'location', 'responsibility', 'resource'];

/**
 * A tenant id is usable in an avatar doc id only if `<tid>.<type>.<okey>` stays parsable:
 * no `.` and not equal to a model type name.
 */
export function isValidAvatarTenantId(tenantId: string): boolean {
  return tenantId.length > 0 && !tenantId.includes('.') && !AVATAR_MODEL_TYPES.includes(tenantId);
}

/**
 * Builds the tenant-scoped avatar doc id (override), e.g. `p13.person.kaiser`. The shared doc
 * (`person.kaiser`, see sharedAvatarDocId) is the portrait every tenant shows unless it has an
 * override: AvatarService.getAvatarUrl looks up the tenant-scoped id first and falls back to the bare one.
 * Group, responsibility and resource avatars exist only as tenant-scoped docs.
 * @param tenantId the tenant the avatar belongs to; must satisfy isValidAvatarTenantId
 * @param key the subject key in the form `<modelType>.<okey>`, e.g. person.kaiser
 */
export function avatarDocId(tenantId: string, key: string): string {
  if (!isValidAvatarTenantId(tenantId)) die(`avatarDocId: invalid tenant id '${tenantId}'.`);
  return `${tenantId}.${key}`;
}

/** The shared (bare) avatar doc id: `<modelType>.<okey>`. */
export function sharedAvatarDocId(modelType: string, okey: string): string {
  return `${modelType}.${okey}`;
}

/**
 * Decides which avatar doc an upload/selection writes (spec 2026-12-11-avatar-tenancy §4.1).
 * A person's portrait is shared across tenants; another tenant's admin must not replace it,
 * so that case writes a tenant override. The operator tenant does not count as "another tenant".
 */
export function avatarWriteTarget(modelType: AvatarSubjectType, okey: string, ctx: AvatarWriteContext): AvatarWriteTarget {
  const override: AvatarWriteTarget = {
    okey: avatarDocId(ctx.tenantId, `${modelType}.${okey}`),
    tenants: [ctx.tenantId],
    mode: 'override',
  };
  const shared = sharedAvatarDocId(modelType, okey);
  switch (modelType) {
    case 'person': {
      if (ctx.sharedExists === 'unknown') return override;
      if (!ctx.sharedExists) return { okey: shared, tenants: [ctx.tenantId], mode: 'createShared' };
      const isSelf = ctx.callerPersonKey !== '' && ctx.callerPersonKey === okey;
      const others = (ctx.personTenants ?? []).filter(t => t !== OPERATOR_TENANT_ID);
      // in the operator's own app the operator is the app tenant, so `others` may be empty
      const onlyThisTenant = others.every(t => t === ctx.tenantId) && (others.length > 0 || ctx.tenantId === OPERATOR_TENANT_ID);
      if (isSelf || onlyThisTenant) return { okey: shared, mode: 'updateShared' };
      return override;
    }
    case 'org':
    case 'location':
      if (ctx.sharedExists === 'unknown') return override;
      if (!ctx.sharedExists) {
        return ctx.isPrivileged || ctx.isOperator ? { okey: shared, tenants: ['system'], mode: 'createShared' } : override;
      }
      return ctx.isOperator ? { okey: shared, mode: 'updateShared' } : override;
    default:
      return override;
  }
}

/**
 * The Storage directory that holds every avatar picture this tenant has uploaded for a subject.
 * @param key the subject key in the form `<modelType>.<okey>`, e.g. person.kaiser
 */
export function avatarStorageDir(tenantId: string, key: string): string {
  return `tenant/${tenantId}/${key.replace('.', '/')}/${AvatarDirectory}`;
}

/**
 * The pictures a subject can choose its avatar from: images only, the newest first (the file name is
 * the upload time in ms). The current picture is always part of it, also when it lives elsewhere
 * (the shared default may have been uploaded by another tenant).
 */
export function getAvatarChoices(paths: string[], currentPath = ''): string[] {
  const fileName = (path: string) => path.split('/').pop() ?? '';
  return [...new Set([...paths, currentPath])]
    .filter(path => path.length > 0 && isImage(path))
    .sort((a, b) => fileName(b).localeCompare(fileName(a), undefined, { numeric: true }));
}

export function newAvatarModel(tenantIds: string[], modelType: string, key: string, fileName: string): AvatarModel {
  const [fn, ext] = getPartsOfTupel(fileName);
  return {
    okey: avatarDocId(tenantIds[0], `${modelType}.${key}`),
    tenants: tenantIds,
    storagePath: `${avatarStorageDir(tenantIds[0], `${modelType}.${key}`)}/${fn}.${ext}`,
    isArchived: false,
  };
}

// https://ionicframework.com/docs/angular/your-first-app/3-saving-photos
/** A `File` (from the file-source picker) is already what is wanted; a Capacitor `Photo` is read from its path or web path. */
export async function readAsFile(photo: Photo | File, platform: Platform): Promise<File> {
  if (photo instanceof File) return photo;
  if (platform.is('hybrid') && photo.path) {
    const _file = await Filesystem.readFile({
      path: photo.path,
    });
    const _fileContent = _file.data;
    if (typeof _fileContent !== 'string') die('ProfilePage.readAsFile: _fileContent is not a string.');
    // Convert base64 string to Uint8Array using browser-compatible atob
    const binaryString = atob(_fileContent);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return blobToFile(new Blob([bytes], { type: 'image/' + photo.format }), new Date().getTime() + '.' + photo.format);
  } else {
    // Fetch the photo, read as a blob, then convert to base64 format
    if (!photo.webPath) die('ProfilePage.readAsBase64: webPath is mandatory.');
    const response = await fetch(photo.webPath);
    return blobToFile(await response.blob(), new Date().getTime() + '.' + photo.format);
  }
}

export function getDefaultIcon(modelType: string): string {
  switch (modelType) {
    case 'person':
      return PersonModelName;
    case 'org':
      return OrgModelName;
    case 'account':
      return 'bank';
    case 'resource': 
      return 'resource';
    default:
      return 'other';
  }
}