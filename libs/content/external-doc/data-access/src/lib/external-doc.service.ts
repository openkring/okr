import { inject, Injectable } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { Observable, of } from 'rxjs';

import { activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import {
  DbQuery, ExternalDocCollection, ExternalDocModel, ProviderConnectionCollection, ProviderConnectionModel,
} from '@okr/shared-models';

/** Region of the `externalDoc` router callable (apps/functions/src/external-doc/external-doc-callable.ts). */
export const EXTERNAL_DOC_CALLABLE_REGION = 'europe-west6';

/** What `importNow` reports (apps/functions import-snapshot.ts `ImportResult`). */
export type ExternalDocImportResult = 'imported' | 'unchanged' | 'deduplicated';

/**
 * Google Drive links (plan 1.7): the person's own connections and linked documents (read-only Firestore
 * streams), and the `externalDoc` callable for every change. Both collections are written by the server only.
 *
 * The rules let a member list only their own docs, so every query filters on the tenant AND the owner field;
 * a query without the owner filter is refused as a whole. No orderBy (no composite index): the store sorts.
 * Never log a token, grant or file id.
 */
@Injectable({ providedIn: 'root' })
export class ExternalDocService {
  private readonly firestoreService = inject(FirestoreService);

  /** The caller's provider connections (by `ownerUid`). */
  public listConnections(tenantId: string, uid: string): Observable<ProviderConnectionModel[]> {
    if (!tenantId || !uid) return of([]);
    return this.firestoreService.searchData<ProviderConnectionModel>(
      ProviderConnectionCollection, ownerQuery(tenantId, 'ownerUid', uid), 'none');
  }

  /** The caller's linked documents (by `ownerPersonKey`), unarchived only. */
  public listDocs(tenantId: string, personKey: string): Observable<ExternalDocModel[]> {
    if (!tenantId || !personKey) return of([]);
    return this.firestoreService.searchData<ExternalDocModel>(
      ExternalDocCollection, ownerQuery(tenantId, 'ownerPersonKey', personKey), 'none');
  }

  /*-------------------------- callable ops --------------------------------*/
  /** The Google consent url; the browser leaves the app for it. */
  public connectStart(returnOrigin: string): Promise<{ url: string }> {
    return this.call('connectStart', { returnOrigin });
  }

  /** Activates the grant the OAuth callback parked (one-time code from the url fragment). */
  public connectFinish(grant: string): Promise<{ connectionKey: string }> {
    return this.call('connectFinish', { grant });
  }

  /** A short-lived access token (drive.file) for the Google Picker. Kept in memory only. */
  public pickerToken(connectionKey: string): Promise<{ accessToken: string; expiresInSec: number }> {
    return this.call('pickerToken', { connectionKey });
  }

  public link(connectionKey: string, fileId: string, folderKey: string): Promise<{ externalDocKey: string }> {
    return this.call('link', { connectionKey, fileId, folderKey });
  }

  public importNow(externalDocKey: string): Promise<{ result: ExternalDocImportResult }> {
    return this.call('importNow', { externalDocKey });
  }

  public setAutoImport(externalDocKey: string, autoImport: boolean): Promise<{ autoImport: boolean }> {
    return this.call('setAutoImport', { externalDocKey, autoImport });
  }

  public unlink(externalDocKey: string): Promise<{ ok: true }> {
    return this.call('unlink', { externalDocKey });
  }

  public disconnect(connectionKey: string): Promise<{ ok: true }> {
    return this.call('disconnect', { connectionKey });
  }

  /** One op of the `externalDoc` router. Errors stay HttpsErrors whose message is an i18n key. */
  private async call<R>(op: string, data: Record<string, unknown>): Promise<R> {
    const fn = httpsCallable<Record<string, unknown>, R>(
      getFunctions(activeFirebaseApp(), EXTERNAL_DOC_CALLABLE_REGION), 'externalDoc');
    return (await fn({ op, ...data })).data;
  }
}

/** Tenant + owner + live: the exact shape the read rules can prove for a list query. */
function ownerQuery(tenantId: string, ownerField: string, owner: string): DbQuery[] {
  return [
    { key: 'tenants', operator: 'array-contains', value: tenantId },
    { key: ownerField, operator: '==', value: owner },
    { key: 'isArchived', operator: '==', value: false },
  ];
}
