import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuLibraryCollection, UhuLibraryEntryModel } from '@okr/shared-models';
import { generateRandomString, UHU_TENANT, zurichStoreDateTime } from '@okr/shared-util-core';
import { kringMinor } from '@okr/social-uhu-util';

/** Help library (`uhu-library`): guides and videos by 1LS helpers, in the marker tenant `uhu`. */
@Injectable({ providedIn: 'root' })
export class UhuLibraryService {
  private readonly firestoreService = inject(FirestoreService);

  /** Published, non-archived entries, newest publication first. */
  public listPublished(): Observable<UhuLibraryEntryModel[]> {
    return this.firestoreService.searchData<UhuLibraryEntryModel>(
      UhuLibraryCollection,
      [
        { key: 'tenants', operator: 'array-contains', value: UHU_TENANT },
        { key: 'state', operator: '==', value: 'published' },
        { key: 'isArchived', operator: '==', value: false },
      ],
      'publishedAt',
      'desc',
    );
  }

  /** The author's own entries (drafts and archived ones included), last edited first. */
  public listMine(personKey: string): Observable<UhuLibraryEntryModel[]> {
    return this.firestoreService.searchData<UhuLibraryEntryModel>(
      UhuLibraryCollection,
      [
        { key: 'tenants', operator: 'array-contains', value: UHU_TENANT },
        { key: 'authorPersonKey', operator: '==', value: personKey },
      ],
      'updatedAt',
      'desc',
    );
  }

  public read(key: string): Observable<UhuLibraryEntryModel | undefined> {
    return this.firestoreService.readModel<UhuLibraryEntryModel>(UhuLibraryCollection, key);
  }

  /**
   * Create or update an entry. Writes exactly the 24 stored fields (the rules' `keys().hasOnly`): never `okey`,
   * `tenants` always `['uhu']`, `price` 0. `FirestoreService.createModel` is not used, as it overwrites `tenants`
   * with the app tenant. A new entry gets a random document id.
   *
   * `author.name` MUST be the author's 1LS helper profile `displayName` (the rules compare it on every full
   * edit); the caller passes it from that profile. The counters are 0 on create and never sent on update.
   * `kringVersion` (major.minor of `currentVersion`) is set on create and when title, body, summary or video
   * changed. `publishedAt` is stamped at the first publish only and kept afterwards ('' for a never-published
   * draft). A failed strict read rejects and nothing is written.
   */
  public async save(entry: UhuLibraryEntryModel, author: { personKey: string; name: string }, currentVersion: string): Promise<string | undefined> {
    const now = zurichStoreDateTime();
    const key = entry.okey && entry.okey !== '-' ? entry.okey : '';
    const existing = key
      ? await this.firestoreService.readObjectStrict<UhuLibraryEntryModel>(`${UhuLibraryCollection}/${key}`)
      : null;
    const { okey: _okey, thanksCount: _t, ratingCount: _c, ratingSum: _s, ...data } = entry;
    void _okey; void _t; void _c; void _s;
    const common = {
      ...data,
      tenants: [UHU_TENANT],
      authorPersonKey: author.personKey,
      authorName: author.name,
      price: 0,
      updatedAt: now,
    };
    if (existing) {
      const contentChanged = existing.title !== entry.title || existing.body !== entry.body
        || existing.summary !== entry.summary || existing.videoUrl !== entry.videoUrl
        || existing.videoDocumentKey !== entry.videoDocumentKey;
      const publishedAt = existing.publishedAt || (entry.state === 'published' ? now : '');
      return this.firestoreService.updateObject(UhuLibraryCollection, key, {
        ...common,
        createdAt: existing.createdAt,
        publishedAt,
        kringVersion: contentChanged ? kringMinor(currentVersion) : existing.kringVersion,
      });
    }
    return this.firestoreService.createObject(UhuLibraryCollection, key || generateRandomString(20), {
      ...common,
      thanksCount: 0,
      ratingCount: 0,
      ratingSum: 0,
      createdAt: now,
      publishedAt: entry.state === 'published' ? now : '',
      kringVersion: kringMinor(currentVersion),
    });
  }

  /**
   * Withdraw (take down). `updateFields` is a plain `updateDoc` of exactly the given fields, so only
   * `isArchived` and `updatedAt` are sent, which the rules' withdraw branch allows. `updateFields` swallows a
   * denial (showing `errorMessage` as its toast) and returns undefined; that is thrown here, so the caller knows
   * the entry is still there and stays on the page.
   * @param errorMessage an already resolved, friendly message for the failure toast
   */
  public async archive(entry: UhuLibraryEntryModel, errorMessage?: string): Promise<void> {
    const key = await this.firestoreService.updateFields(UhuLibraryCollection, entry.okey,
      { isArchived: true, updatedAt: zurichStoreDateTime() }, errorMessage);
    if (key === undefined) throw new Error(`UhuLibraryService.archive: ${entry.okey} was not removed`);
  }
}
