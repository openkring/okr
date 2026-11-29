import { inject, Injectable } from '@angular/core';
import { map, Observable, of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { InquiryCollection, InquiryModel, UserModel } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';

/** Contact inquiries about a listing (`marketplace-inquiries`, spec 1.183). */
@Injectable({ providedIn: 'root' })
export class InquiryService {
  private readonly firestoreService = inject(FirestoreService);

  public create(inquiry: InquiryModel, currentUser?: UserModel): Promise<string | undefined> {
    if (!inquiry.createdAt) inquiry.createdAt = zurichStoreDateTime();
    return this.firestoreService.createModel<InquiryModel>(InquiryCollection, inquiry, undefined, undefined, currentUser);
  }

  /**
   * Newest first (sorted here: no composite index for the order). The `listingAuthorKey` filter makes the
   * query provable under the inquiry read rule (sender / listing author / board admin), so the caller is the
   * listing author or a tenant admin.
   */
  public listForListing(tenantId: string, listingKey: string, listingAuthorKey: string): Observable<InquiryModel[]> {
    if (!listingKey || !listingAuthorKey) return of([]);
    return this.firestoreService
      .searchData<InquiryModel>(
        InquiryCollection,
        [
          { key: 'isArchived', operator: '==', value: false },
          { key: 'tenants', operator: 'array-contains', value: tenantId },
          { key: 'listingKey', operator: '==', value: listingKey },
          { key: 'listingAuthorKey', operator: '==', value: listingAuthorKey },
        ],
        'none'
      )
      .pipe(map((inquiries) => [...inquiries].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))));
  }
}
