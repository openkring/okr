import { inject, Injectable } from '@angular/core';

import { FirestoreService } from '@okr/shared-data-access';
import { MarketplaceSubscriptionCollection, MarketplaceSubscriptionModel, UserModel } from '@okr/shared-models';
import { subscriptionKey } from '@okr/social-marketplace-util';

/**
 * A member's «neue Inserate» on one board (`marketplace-subscriptions`, spec 1.183 phase B). One document per board
 * and person with the fixed id `subscriptionKey(boardKey, personKey)` (the rules enforce it), so a member never holds
 * two. Only the subscriber reads and writes it (rules); onListingWritten reads it server-side.
 */
@Injectable({ providedIn: 'root' })
export class MarketplaceSubscriptionService {
  private readonly firestoreService = inject(FirestoreService);

  /** The caller's subscription on the board, if any (a single document read). */
  public async readMine(boardKey: string, personKey: string): Promise<MarketplaceSubscriptionModel | undefined> {
    if (!boardKey || !personKey) return undefined;
    const sub = await this.firestoreService.readModelOnce<MarketplaceSubscriptionModel>(MarketplaceSubscriptionCollection, subscriptionKey(boardKey, personKey));
    return sub && !sub.isArchived ? sub : undefined;
  }

  /** Creates the subscription under its fixed id, or updates the existing one. */
  public save(sub: MarketplaceSubscriptionModel, isNew: boolean, currentUser?: UserModel): Promise<string | undefined> {
    if (isNew) {
      const created = { ...sub, okey: subscriptionKey(sub.boardKey, sub.personKey) };
      return this.firestoreService.createModel<MarketplaceSubscriptionModel>(MarketplaceSubscriptionCollection, created, undefined, undefined, currentUser);
    }
    return this.firestoreService.updateModel<MarketplaceSubscriptionModel>(MarketplaceSubscriptionCollection, sub, false, undefined, undefined, currentUser);
  }

  /** A subscription has no history: unsubscribing deletes the document. */
  public async remove(sub: MarketplaceSubscriptionModel): Promise<void> {
    if (sub.okey) await this.firestoreService.deleteObject(MarketplaceSubscriptionCollection, sub.okey);
  }
}
