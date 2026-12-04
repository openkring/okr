import { inject, Injectable } from '@angular/core';
import { Observable, of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import {
  UhuHelperCollection, UhuLibraryCollection, UhuRatingCollection, UhuReportCollection, UhuReportModel, UhuReportTarget, UhuRequestCollection,
} from '@okr/shared-models';
import type { UhuReportTargetDoc } from '@okr/social-uhu-util';
import { generateRandomString, UHU_TENANT, zurichStoreDateTime } from '@okr/shared-util-core';

const TARGET_COLLECTION: Record<UhuReportTarget, string> = {
  helper: UhuHelperCollection,
  request: UhuRequestCollection,
  rating: UhuRatingCollection,
  entry: UhuLibraryCollection,
};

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

  /**
   * The reported profile, request or rating, for the moderator (final review item 5). The rules let the operator
   * read every `uhu-helpers`, `uhu-requests` and `uhu-ratings` doc; anybody else gets `undefined`.
   */
  public readTarget(target: UhuReportTarget, targetKey: string): Observable<UhuReportTargetDoc | undefined> {
    if (!targetKey || targetKey.includes('/')) return of(undefined);
    return this.firestoreService.readObjectQuiet<UhuReportTargetDoc>(`${TARGET_COLLECTION[target]}/${targetKey}`);
  }
}
