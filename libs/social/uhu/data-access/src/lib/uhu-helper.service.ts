import { inject, Injectable } from '@angular/core';
import { combineLatest, map, Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuHelperCollection, UhuHelperModel, UserModel } from '@okr/shared-models';
import { UHU_TENANT, zurichStoreDateTime } from '@okr/shared-util-core';
import { applyClubVisibility, helperDocId, normalizeHelper } from '@okr/social-uhu-util';

/** Helper profiles (`uhu-helpers`): 1LS in the marker tenant `uhu`, 2LS in the club tenant. */
@Injectable({ providedIn: 'root' })
export class UhuHelperService {
  private readonly firestoreService = inject(FirestoreService);

  /** Visible first-level helpers: not paused, not archived. */
  public list1ls(): Observable<UhuHelperModel[]> {
    return this.firestoreService.searchData<UhuHelperModel>(
      UhuHelperCollection,
      [
        { key: 'tenants', operator: 'array-contains', value: UHU_TENANT },
        { key: 'level', operator: '==', value: '1ls' },
        { key: 'isPaused', operator: '==', value: false },
        { key: 'isArchived', operator: '==', value: false },
      ],
      'none',
    );
  }

  /**
   * All non-archived first-level helpers, paused ones included — the operator's moderator picker and partner marks
   * (a paused helper may be a moderator, and its partner mark must stay clearable). Filters on `tenants` only, so no
   * composite index is needed (every `uhu`-tenant profile is 1LS); level and archive are filtered here.
   */
  public list1lsAll(): Observable<UhuHelperModel[]> {
    return this.firestoreService
      .searchData<UhuHelperModel>(UhuHelperCollection, [{ key: 'tenants', operator: 'array-contains', value: UHU_TENANT }], 'none')
      .pipe(map((helpers) => helpers.filter((h) => h.level === '1ls' && !h.isArchived)));
  }

  /** Visible second-level helpers of one club. */
  public list2ls(tenantId: string): Observable<UhuHelperModel[]> {
    return this.firestoreService.searchData<UhuHelperModel>(
      UhuHelperCollection,
      [
        { key: 'tenants', operator: 'array-contains', value: tenantId },
        { key: 'level', operator: '==', value: '2ls' },
        { key: 'isPaused', operator: '==', value: false },
        { key: 'isArchived', operator: '==', value: false },
      ],
      'none',
    );
  }

  /** The person's own profiles (paused ones included), read by document id. */
  public readMine(personKey: string, tenantId: string): Observable<{ ls1?: UhuHelperModel; ls2?: UhuHelperModel }> {
    return combineLatest([
      this.firestoreService.readModel<UhuHelperModel>(UhuHelperCollection, helperDocId('1ls', personKey, tenantId)),
      this.firestoreService.readModel<UhuHelperModel>(UhuHelperCollection, helperDocId('2ls', personKey, tenantId)),
    ]).pipe(map(([ls1, ls2]) => ({ ls1, ls2 })));
  }

  /**
   * Create or update a profile under its deterministic document id. The tenants are set here (the
   * model defaults to `[]`): 1LS `['uhu']`, 2LS `[tenantId]`. The counters are trigger-maintained and
   * never written by the client; an existing profile is updated, so its counters survive.
   * A 1LS profile is readable by every UHU club: it names the helper's club (`clubName`, the default org's name)
   * only with the opt-in `showClub`, else `homeTenant`/`homeTenantName` are '' (applyClubVisibility; the rules
   * deny anything else). `clubTenant` is the app tenant the profile is edited in (the club `clubName` belongs
   * to); without it the user's first tenant is taken, which differs from the app tenant for a multi-club person.
   */
  public async save(helper: UhuHelperModel, currentUser: UserModel | undefined, clubName = '', clubTenant?: string): Promise<string | undefined> {
    const tenantId = helper.level === '2ls' ? (helper.tenants[0] ?? currentUser?.tenants?.[0] ?? '') : UHU_TENANT;
    const docId = helperDocId(helper.level, helper.personKey, tenantId);
    const club = helper.level === '2ls' ? tenantId : (clubTenant || currentUser?.tenants?.[0] || '');
    const normalized = applyClubVisibility(
      normalizeHelper({ ...helper, tenants: [helper.level === '2ls' ? tenantId : UHU_TENANT] }), club, clubName);
    // the partner mark is the operator's (setUhuHelperPartner): never sent, so a mark set meanwhile is neither
    // overwritten nor makes the save denied (the rules' uhuPartnerUnchanged / uhuPartnerUnset read absent as '')
    const { okey: _okey, thanksCount: _t, ratingCount: _c, ratingSum: _s, partnerKey: _pk, partnerName: _pn, ...data } = normalized;
    void _okey; void _t; void _c; void _s; void _pk; void _pn;
    // Strict server read: null = confirmed missing; a failed read rejects and nothing is written
    // (a setDoc on an unreadable-but-existing profile would wipe the trigger-maintained counters).
    const existing = await this.firestoreService.readObjectStrict<UhuHelperModel>(`${UhuHelperCollection}/${docId}`);
    if (existing) return this.firestoreService.updateObject(UhuHelperCollection, docId, data, false, undefined, currentUser);
    return this.firestoreService.createObject(UhuHelperCollection, docId, { ...data, createdAt: data.createdAt || zurichStoreDateTime() });
  }

  public pause(helper: UhuHelperModel, paused: boolean): Promise<string | undefined> {
    return this.firestoreService.updateFields(UhuHelperCollection, helper.okey, { isPaused: paused });
  }
}
