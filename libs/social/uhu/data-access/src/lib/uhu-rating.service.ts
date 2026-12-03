import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuRatingCollection, UhuRatingModel } from '@okr/shared-models';

@Injectable({ providedIn: 'root' })
export class UhuRatingService {
  private readonly firestoreService = inject(FirestoreService);

  public listForHelper(helperKey: string): Observable<UhuRatingModel[]> {
    return this.firestoreService.searchData<UhuRatingModel>(
      UhuRatingCollection,
      [
        { key: 'helperKey', operator: '==', value: helperKey },
        { key: 'isArchived', operator: '==', value: false },
      ],
      'month',
      'desc',
    );
  }
}
