import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuRatingCollection, UhuRatingModel } from '@okr/shared-models';
import { UHU_TENANT } from '@okr/shared-util-core';

@Injectable({ providedIn: 'root' })
export class UhuRatingService {
  private readonly firestoreService = inject(FirestoreService);

  public listForHelper(helperKey: string): Observable<UhuRatingModel[]> {
    return this.firestoreService.searchData<UhuRatingModel>(
      UhuRatingCollection,
      [
        // The read rule checks the marker on the doc; the query must carry it to be provable.
        { key: 'tenants', operator: 'array-contains', value: UHU_TENANT },
        { key: 'helperKey', operator: '==', value: helperKey },
        { key: 'isArchived', operator: '==', value: false },
      ],
      'month',
      'desc',
    );
  }
}
