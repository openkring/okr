import { inject, Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';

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

  /**
   * The review queue (moderators only; the rules deny anyone else): entries a helper submitted, last edit first.
   * Needs the composite index tenants (array-contains) + state + updatedAt desc. An entry its author removed
   * (archived) while in review is dropped here, not in the query, so the index stays as it is.
   */
  public listInReview(): Observable<UhuLibraryEntryModel[]> {
    return this.firestoreService.searchData<UhuLibraryEntryModel>(
      UhuLibraryCollection,
      [
        { key: 'tenants', operator: 'array-contains', value: UHU_TENANT },
        { key: 'state', operator: '==', value: 'review' },
      ],
      'updatedAt',
      'desc',
    ).pipe(map((entries) => entries.filter((e) => e.isArchived !== true)));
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
   * changed. A failed strict read rejects and nothing is written.
   *
   * Review (spec 1.188 Q4): the client never publishes. The state written is `draft` or `review`; a `published`
   * (or any non-draft) state goes out as `review`, and any full edit of an already published entry is saved as
   * `review` (the rules demand it; the entry leaves the lists until a moderator approves). `publishedAt` is never
   * stamped here (only `reviewUhuEntry` does) and the stored value is sent back unchanged, so a rejected entry
   * keeps its old stamp. `reviewNote` is never sent (the rules keep the stored one).
   */
  public async save(entry: UhuLibraryEntryModel, author: { personKey: string; name: string }, currentVersion: string): Promise<string | undefined> {
    const now = zurichStoreDateTime();
    const key = entry.okey && entry.okey !== '-' ? entry.okey : '';
    const existing = key
      ? await this.firestoreService.readObjectStrict<UhuLibraryEntryModel>(`${UhuLibraryCollection}/${key}`)
      : null;
    const { okey: _okey, thanksCount: _t, ratingCount: _c, ratingSum: _s, reviewNote: _r, ...data } = entry;
    void _okey; void _t; void _c; void _s; void _r;
    const common = {
      ...data,
      tenants: [UHU_TENANT],
      authorPersonKey: author.personKey,
      authorName: author.name,
      price: 0,
      updatedAt: now,
    };
    const requestedState = entry.state === 'draft' ? 'draft' : 'review';
    if (existing) {
      const contentChanged = existing.title !== entry.title || existing.body !== entry.body
        || existing.summary !== entry.summary || existing.videoUrl !== entry.videoUrl
        || existing.videoDocumentKey !== entry.videoDocumentKey;
      return this.firestoreService.updateObject(UhuLibraryCollection, key, {
        ...common,
        state: existing.state === 'published' ? 'review' : requestedState,
        createdAt: existing.createdAt,
        publishedAt: existing.publishedAt ?? '',
        kringVersion: contentChanged ? kringMinor(currentVersion) : existing.kringVersion,
      });
    }
    return this.firestoreService.createObject(UhuLibraryCollection, key || generateRandomString(20), {
      ...common,
      state: requestedState,
      thanksCount: 0,
      ratingCount: 0,
      ratingSum: 0,
      createdAt: now,
      publishedAt: '',
      kringVersion: kringMinor(currentVersion),
    });
  }

  /**
   * Withdraw (take down). `updateFields` is a plain `updateDoc` of exactly the given fields: `isArchived` and
   * `updatedAt`, plus `state: 'draft'` for an entry in review (so it cannot stay in the moderators' queue); all of
   * them are allowed by the rules' withdraw branch (`uhuLibraryWithdrawOk`: review → draft). `updateFields` swallows a
   * denial (showing `errorMessage` as its toast) and returns undefined; that is thrown here, so the caller knows
   * the entry is still there and stays on the page.
   * @param errorMessage an already resolved, friendly message for the failure toast
   */
  public async archive(entry: UhuLibraryEntryModel, errorMessage?: string): Promise<void> {
    const key = await this.firestoreService.updateFields(UhuLibraryCollection, entry.okey,
      { isArchived: true, updatedAt: zurichStoreDateTime(), ...(entry.state === 'review' ? { state: 'draft' } : {}) }, errorMessage);
    if (key === undefined) throw new Error(`UhuLibraryService.archive: ${entry.okey} was not removed`);
  }
}
