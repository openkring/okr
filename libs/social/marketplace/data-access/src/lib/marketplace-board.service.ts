import { inject, Injectable } from '@angular/core';
import { Observable, of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { MarketplaceBoardCollection, MarketplaceBoardModel, UserModel } from '@okr/shared-models';
import { die, getSystemQuery } from '@okr/shared-util-core';

/** The boards of a tenant (`marketplace-boards`, spec 1.183). */
@Injectable({ providedIn: 'root' })
export class MarketplaceBoardService {
  private readonly firestoreService = inject(FirestoreService);

  public list(tenantId: string): Observable<MarketplaceBoardModel[]> {
    return this.firestoreService.searchData<MarketplaceBoardModel>(MarketplaceBoardCollection, getSystemQuery(tenantId), 'name', 'asc');
  }

  public read(key: string | undefined): Observable<MarketplaceBoardModel | undefined> {
    if (!key) return of(undefined);
    return this.firestoreService.readModel<MarketplaceBoardModel>(MarketplaceBoardCollection, key);
  }

  public create(board: MarketplaceBoardModel, currentUser?: UserModel): Promise<string | undefined> {
    return this.firestoreService.createModel<MarketplaceBoardModel>(MarketplaceBoardCollection, board, undefined, undefined, currentUser);
  }

  public update(board: MarketplaceBoardModel, currentUser?: UserModel): Promise<string | undefined> {
    return this.firestoreService.updateModel<MarketplaceBoardModel>(MarketplaceBoardCollection, board, false, undefined, undefined, currentUser);
  }

  /** A board is never deleted: it is archived (deleting-models skill). A board has exactly one tenant. */
  public archive(board: MarketplaceBoardModel, currentUser?: UserModel): Promise<string | undefined> {
    if (!board.okey) die('MarketplaceBoardService.archive: board.okey is mandatory.');
    return this.firestoreService.updateModel<MarketplaceBoardModel>(
      MarketplaceBoardCollection,
      { ...board, isArchived: true },
      false,
      undefined,
      undefined,
      currentUser
    );
  }
}
