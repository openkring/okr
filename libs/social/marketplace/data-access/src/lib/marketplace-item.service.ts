import { inject, Injectable } from '@angular/core';
import { Observable, of } from 'rxjs';

import { getResourceIndex } from '@okr/resource-util';
import { FirestoreService } from '@okr/shared-data-access';
import { ListingModel, ResourceCollection, ResourceModel, UserModel } from '@okr/shared-models';
import { generateRandomString } from '@okr/shared-util-core';
import { syncItemWithListing } from '@okr/social-marketplace-util';

/** A fresh listing okey, chosen before the first write so the listing and its item share it (D11). */
export function newListingKey(): string {
  return generateRandomString(20);
}

/**
 * The item of a listing (spec 1.183 §6.9, D11): `resources/<listing okey>`, type `marketplace`. Uses FirestoreService
 * directly — ResourceService's toasts are typed per resource type.
 */
@Injectable({ providedIn: 'root' })
export class MarketplaceItemService {
  private readonly firestoreService = inject(FirestoreService);

  public read(key: string | undefined): Observable<ResourceModel | undefined> {
    if (!key) return of(undefined);
    return this.firestoreService.readModel<ResourceModel>(ResourceCollection, key);
  }

  /** Saves the listing's own item; a linked club resource (`resourceKey !== okey`) is never written from here. */
  public async save(item: ResourceModel, listing: ListingModel, currentUser?: UserModel): Promise<string | undefined> {
    if (!listing.okey || listing.resourceKey !== listing.okey) return undefined;
    const synced = syncItemWithListing({ ...item, okey: listing.okey }, listing);
    synced.index = getResourceIndex(synced);
    const existing = await this.firestoreService.readModelOnce<ResourceModel>(ResourceCollection, listing.okey);
    return existing
      ? this.firestoreService.updateModel<ResourceModel>(ResourceCollection, synced, false, undefined, undefined, currentUser)
      : this.firestoreService.createModel<ResourceModel>(ResourceCollection, synced, undefined, undefined, currentUser);
  }
}
