import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuReportCollection, UhuReportModel } from '@okr/shared-models';
import { generateRandomString, UHU_TENANT, zurichStoreDateTime } from '@okr/shared-util-core';

@Injectable({ providedIn: 'root' })
export class UhuReportService {
  private readonly firestoreService = inject(FirestoreService);

  /**
   * Writes a new report in the marker tenant. `createModel` would force the app tenant, which the rules
   * deny (`tenants == ['uhu']`), so the report goes through `createObject`. The argument is not changed.
   */
  public create(report: UhuReportModel): Promise<string | undefined> {
    const { okey: _okey, ...data } = report;
    void _okey;
    return this.firestoreService.createObject(UhuReportCollection, generateRandomString(20), {
      ...data,
      tenants: [UHU_TENANT],
      state: 'open',
      createdAt: report.createdAt || zurichStoreDateTime(),
    });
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
