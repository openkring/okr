import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuReportCollection, UhuReportModel } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';

@Injectable({ providedIn: 'root' })
export class UhuReportService {
  private readonly firestoreService = inject(FirestoreService);

  public create(report: UhuReportModel): Promise<string | undefined> {
    report.createdAt = report.createdAt || zurichStoreDateTime();
    return this.firestoreService.createModel(UhuReportCollection, report);
  }

  /** Moderators only (the rules deny everyone else). */
  public listOpen(): Observable<UhuReportModel[]> {
    return this.firestoreService.searchData<UhuReportModel>(
      UhuReportCollection,
      [{ key: 'state', operator: '==', value: 'open' }],
      'createdAt',
      'desc',
    );
  }
}
