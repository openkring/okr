import { DEFAULT_KEY, DEFAULT_TENANTS, DEFAULT_TITLE, DEFAULT_URL } from '@okr/shared-constants';
import { OkrModel } from './base.model';

/**
 * External office integration (Google Drive). A person connects a provider account
 * (ProviderConnectionModel), links external files (ExternalDocModel) and the server imports
 * snapshots of them as ordinary DocumentModels («docs») into a folder.
 */

/** 'docspace' | 'msgraph' | 'apple-manual' follow later. */
export type ExternalProvider = 'gdrive';

export type ProviderConnectionStatus = 'active' | 'expired' | 'revoked';

/** A person's connection to an external provider account. Client-readable, never holds a secret. */
export class ProviderConnectionModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;

  public provider: ExternalProvider = 'gdrive';
  public ownerPersonKey = DEFAULT_KEY; // the PersonModel okey who connected the account
  public ownerUid = ''; // Firebase uid of the connecting user
  public accountEmail = ''; // the provider account (Google account), shown in the UI
  public scopes: string[] = []; // OAuth scopes granted
  public status: ProviderConnectionStatus = 'active';
  public connectedAt = ''; // StoreDateTime
  public lastError = ''; // last connection error, '' = none

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const ProviderConnectionCollection = 'provider-connections';
export const ProviderConnectionModelName = 'providerConnection';

/** Server-only collection (doc id = ProviderConnectionModel okey): the sealed refresh token. Never client-readable. */
export const ProviderTokenCollection = 'provider-tokens';
export interface ProviderTokenDoc {
  sealed: string;
}

/** An external file linked into the app; its snapshots are imported as DocumentModels. */
export class ExternalDocModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;

  public provider: ExternalProvider = 'gdrive';
  public connectionKey = DEFAULT_KEY; // → ProviderConnectionModel
  public ownerPersonKey = DEFAULT_KEY; // → PersonModel who linked the file
  public fileId = ''; // provider file id (Drive file id)
  public title = DEFAULT_TITLE;
  public mimeType = ''; // provider mime type
  public webViewLink = DEFAULT_URL; // link that opens the file in the provider's editor
  public folderKey = DEFAULT_KEY; // → FolderModel where the snapshots go (sharing = folder permissions)
  public autoImport = true; // import a new snapshot automatically when the file changes
  public upstreamVersion = ''; // provider `version` of the latest known change
  public importedVersion = ''; // provider `version` of the latest imported snapshot
  public latestDocumentKey = DEFAULT_KEY; // → DocumentModel okey of the newest snapshot
  public pendingChangeAt = ''; // StoreDateTime of the last unimported change, '' = none
  public lastImportAt = ''; // StoreDateTime
  public lastError = ''; // last import error, '' = none
  public upstreamGone = false; // trashed or deleted at the provider
  public watchChannelId = ''; // provider change-notification channel
  public watchResourceId = '';
  public watchExpiresAt = 0; // ms since epoch

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const ExternalDocCollection = 'external-docs';
export const ExternalDocModelName = 'externalDoc';
