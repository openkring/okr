import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuHelperModel, UhuRatingCollection, UhuRatingModel } from '@okr/shared-models';
import { UHU_TENANT } from '@okr/shared-util-core';

@Injectable({ providedIn: 'root' })
export class UhuRatingService {
  private readonly firestoreService = inject(FirestoreService);

  /**
   * The published ratings of a helper. A 1LS rating carries `['uhu']`, a 2LS rating its club (spec 1.188 §13):
   * the read rule checks the tenants on the doc, so the query must carry the same scope to be provable.
   */
  public listForHelper(helper: UhuHelperModel): Observable<UhuRatingModel[]> {
    const scope = helper.level === '2ls' ? (helper.tenants?.[0] ?? '') : UHU_TENANT;
    return this.firestoreService.searchData<UhuRatingModel>(
      UhuRatingCollection,
      [
        { key: 'tenants', operator: 'array-contains', value: scope },
        { key: 'helperKey', operator: '==', value: helper.okey },
        { key: 'isArchived', operator: '==', value: false },
      ],
      'month',
      'desc',
    );
  }

  /**
   * The published ratings of a library entry (spec 1.188 §10). Entries are 1LS only, so their ratings carry `['uhu']`
   * and the read rule's `tenants.hasAny(['uhu'])` is provable from the query. Equality filters only and no order, so
   * Firestore merges the automatic single-field indexes and no composite index is needed; the caller sorts by month.
   */
  public listForEntry(entryKey: string): Observable<UhuRatingModel[]> {
    return this.firestoreService.searchData<UhuRatingModel>(
      UhuRatingCollection,
      [
        { key: 'tenants', operator: 'array-contains', value: UHU_TENANT },
        { key: 'entryKey', operator: '==', value: entryKey },
        { key: 'isArchived', operator: '==', value: false },
      ],
      'none',
    );
  }
}
