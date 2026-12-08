import { DEFAULT_KEY, DEFAULT_NAME } from '@okr/shared-constants';

/**
 * A private file attached to a prospect (spec 1.209 §4.6), stored in the subcollection
 * `prospects/{okey}/files/{id}`. Visible to the admins of the prospect's tenants only — it is not a
 * `DocumentModel` on purpose: `docs` is readable by every tenant member.
 *
 * The bytes live in the private bucket under `tenant/<tid>/prospect/<prospectKey>/files/<id>-<name>`
 * (`storagePath`); there is no imgix URL, a download uses `getBlob` (never a download URL).
 */
export class ProspectFileModel {
  public okey = DEFAULT_KEY;
  public name = DEFAULT_NAME;
  public mimeType = '';
  /** bytes */
  public size = 0;
  /** path in the private bucket */
  public storagePath = '';
  /** '' = a general file, `milestone:<kind>` = attached to one milestone (spec 1.209 §4.7) */
  public tag = '';
  /** Firebase Auth uid of the uploader (same convention as the storage upload metadata) */
  public uploadedBy = '';
  /** StoreDateTime */
  public uploadedAt = '';
  public tenants: string[] = [];

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

/** subcollection `prospects/{okey}/files` */
export const ProspectFilesSubcollection = 'files';
