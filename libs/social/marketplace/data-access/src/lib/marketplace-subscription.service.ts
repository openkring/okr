import { inject, Injectable } from '@angular/core';
import { map, Observable, of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { MarketplaceSubscriptionCollection, MarketplaceSubscriptionModel, UserModel } from '@okr/shared-models';

/**
 * A member's «neue Inserate» on one board (`marketplace-subscriptions`, spec 1.183 phase B). Only the subscriber
 * reads and writes it (rules); onListingWritten reads it server-side.
 */
@Injectable({ providedIn: 'root' })
export class MarketplaceSubscriptionService {
  private readonly firestoreService = inject(FirestoreService);

  /** The caller's subscription on the board, if any; the personKey filter keeps the query provable under the rules. */
  public readMine(tenantId: string, boardKey: string, personKey: string): Observable<MarketplaceSubscriptionModel | undefined> {
    if (!tenantId || !boardKey || !personKey) return of(undefined);
    return this.firestoreService
      .searchData<MarketplaceSubscriptionModel>(
        MarketplaceSubscriptionCollection,
        [
          { key: 'tenants', operator: 'array-contains', value: tenantId },
          { key: 'personKey', operator: '==', value: personKey },
          { key: 'boardKey', operator: '==', value: boardKey },
        ],
        'none'
      )
      .pipe(map((subs) => subs.find((sub) => !sub.isArchived)));
  }

  /** Creates the subscription, or updates the existing one. */
  public save(sub: MarketplaceSubscriptionModel, currentUser?: UserModel): Promise<string | undefined> {
    if (!sub.okey) return this.firestoreService.createModel<MarketplaceSubscriptionModel>(MarketplaceSubscriptionCollection, sub, undefined, undefined, currentUser);
    return this.firestoreService.updateModel<MarketplaceSubscriptionModel>(MarketplaceSubscriptionCollection, sub, false, undefined, undefined, currentUser);
  }

  /** A subscription has no history: unsubscribing deletes the document. */
  public async remove(sub: MarketplaceSubscriptionModel): Promise<void> {
    if (sub.okey) await this.firestoreService.deleteObject(MarketplaceSubscriptionCollection, sub.okey);
  }
}
