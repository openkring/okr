import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuFollowCollection, UhuFollowModel } from '@okr/shared-models';
import { UHU_TENANT, zurichStoreDateTime } from '@okr/shared-util-core';

/** The reader's follow list for the Monday digest (`uhu-follows`, doc id = personKey; the rules allow only the owner). */
@Injectable({ providedIn: 'root' })
export class UhuFollowService {
  private readonly firestoreService = inject(FirestoreService);

  public read(personKey: string): Observable<UhuFollowModel | undefined> {
    return this.firestoreService.readObject<UhuFollowModel>(UhuFollowCollection, personKey);
  }

  /** Store the followed topics; an empty list deletes the doc. `exists` says whether the doc is already there. */
  public async save(personKey: string, topicKeys: string[], exists: boolean): Promise<void> {
    if (topicKeys.length === 0) {
      await this.firestoreService.deleteObject(UhuFollowCollection, personKey);
      return;
    }
    const data = { tenants: [UHU_TENANT], topicKeys, updatedAt: zurichStoreDateTime() };
    if (exists) await this.firestoreService.updateObject(UhuFollowCollection, personKey, data);
    else await this.firestoreService.createObject(UhuFollowCollection, personKey, data);
  }
}
