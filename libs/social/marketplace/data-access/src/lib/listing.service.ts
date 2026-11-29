import { inject, Injectable } from '@angular/core';
import { Observable, of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { DbQuery, DocumentCollection, DocumentModel, ListingCollection, ListingModel, MarketplaceBoardModel, UserModel } from '@okr/shared-models';
import { die, zurichStoreDateTime } from '@okr/shared-util-core';
import { getListingIndex, normalizeListing } from '@okr/social-marketplace-util';


/** Listings (`marketplace-listings`, spec 1.183). */
@Injectable({ providedIn: 'root' })
export class ListingService {
  private readonly firestoreService = inject(FirestoreService);

  private scope(tenantId: string): DbQuery[] {
    return [
      { key: 'isArchived', operator: '==', value: false },
      { key: 'tenants', operator: 'array-contains', value: tenantId },
    ];
  }

  /**
   * Listings of a board, newest opening first: `open` and `reserved`. `includeClosed: true` adds `closed` and is
   * only ever called for board admins (the read rule hides closed listings from everybody else); drafts and
   * submitted listings never show here (they have their own lists: «Meine Inserate», the review queue).
   */
  public listOpen(tenantId: string, boardKey: string, includeClosed: boolean): Observable<ListingModel[]> {
    const states = includeClosed ? ['open', 'reserved', 'closed'] : ['open', 'reserved'];
    const query = [...this.scope(tenantId), { key: 'boardKey', operator: '==', value: boardKey }, { key: 'state', operator: 'in', value: states }];
    return this.firestoreService.searchData<ListingModel>(ListingCollection, query, 'openedAt', 'desc');
  }

  public listMine(tenantId: string, authorKey: string): Observable<ListingModel[]> {
    if (!authorKey) return of([]);
    return this.firestoreService.searchData<ListingModel>(
      ListingCollection,
      [...this.scope(tenantId), { key: 'authorKey', operator: '==', value: authorKey }],
      'createdAt',
      'desc'
    );
  }

  public listSubmitted(tenantId: string, boardKey: string): Observable<ListingModel[]> {
    return this.firestoreService.searchData<ListingModel>(
      ListingCollection,
      [...this.scope(tenantId), { key: 'boardKey', operator: '==', value: boardKey }, { key: 'state', operator: '==', value: 'submitted' }],
      'createdAt',
      'asc'
    );
  }

  public read(key: string | undefined): Observable<ListingModel | undefined> {
    if (!key) return of(undefined);
    return this.firestoreService.readModel<ListingModel>(ListingCollection, key);
  }

  public create(listing: ListingModel, board: MarketplaceBoardModel, currentUser?: UserModel): Promise<string | undefined> {
    const normalized = normalizeListing(listing, board);
    normalized.index = getListingIndex(normalized);
    if (!normalized.createdAt) normalized.createdAt = zurichStoreDateTime();
    return this.firestoreService.createModel<ListingModel>(ListingCollection, normalized, undefined, undefined, currentUser);
  }

  public update(listing: ListingModel, board: MarketplaceBoardModel, currentUser?: UserModel): Promise<string | undefined> {
    const normalized = normalizeListing(listing, board);
    normalized.index = getListingIndex(normalized);
    return this.firestoreService.updateModel<ListingModel>(ListingCollection, withoutCommentCount(normalized), false, undefined, undefined, currentUser);
  }

  /**
   * A draft without comments is deleted with its image docs; everything else is archived (deleting-models
   * skill). A draft never has an inquiry: the rules accept inquiries only on open listings, and a draft is
   * reached only from submitted (ruling F8). A listing has exactly one tenant, so the plain archive flag is right.
   */
  public async remove(listing: ListingModel, currentUser?: UserModel): Promise<'deleted' | 'archived'> {
    if (!listing.okey) die('ListingService.remove: listing.okey is mandatory.');
    if (listing.state === 'draft' && (listing.commentCount ?? 0) === 0) {
      for (const key of listing.imageKeys ?? []) {
        const image = await this.firestoreService.readModelOnce<DocumentModel>(DocumentCollection, key);
        if (image) await this.firestoreService.deleteModel<DocumentModel>(DocumentCollection, image, undefined, undefined, currentUser);
      }
      await this.firestoreService.deleteModel<ListingModel>(ListingCollection, withoutCommentCount(listing), undefined, undefined, currentUser);
      return 'deleted';
    }
    await this.firestoreService.updateModel<ListingModel>(
      ListingCollection,
      withoutCommentCount({ ...listing, isArchived: true }),
      false,
      undefined,
      undefined,
      currentUser
    );
    return 'archived';
  }
}

/** `commentCount` is maintained by a trigger; the rules refuse a client write of it. */
function withoutCommentCount(listing: ListingModel): ListingModel {
  const copy = { ...listing } as Partial<ListingModel>;
  delete copy.commentCount;
  return copy as ListingModel;
}
