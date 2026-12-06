import { inject, Injectable } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { Observable } from 'rxjs';

import { activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { CostEntryCollection, CostEntryModel } from '@okr/shared-models';

/** What `syncGcpCostNow` returns (`apps/functions/src/subscription-cost/index.ts`). */
export interface SyncGcpCostResponse {
  contracts: number;
  written: number;
}

/**
 * Read side of `cost-entries` (spec 1.198 §5.2). Entries are written by Cloud Functions only;
 * the client can merely trigger the GCP sync. Read = admin of the tenant (§8).
 */
@Injectable({ providedIn: 'root' })
export class CostEntryService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly functions = getFunctions(activeFirebaseApp(), 'europe-west6');

  /** One query for the whole window (index: tenants array-contains + month asc). */
  public list(tenantId: string, fromMonth: string): Observable<CostEntryModel[]> {
    return this.firestoreService.searchData<CostEntryModel>(
      CostEntryCollection,
      [
        { key: 'tenants', operator: 'array-contains', value: tenantId },
        { key: 'month', operator: '>=', value: fromMonth },
      ],
      'month',
      'asc',
    );
  }

  /** Errors are not caught here: the store decides how to tell the user. */
  public async syncGcpNow(): Promise<SyncGcpCostResponse> {
    const fn = httpsCallable<void, SyncGcpCostResponse>(this.functions, 'syncGcpCostNow');
    const result = await fn();
    return result.data;
  }
}
