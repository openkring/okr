import { inject, Injectable } from '@angular/core';
import { Observable, of } from 'rxjs';
import { collection, getDocs, query } from 'firebase/firestore';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { MemberFeeCollection, MemberFeeModel, UserModel } from '@okr/shared-models';
import { getQuery, getSystemQuery, getTodayStr, DateFormat } from '@okr/shared-util-core';
import { ActivityService } from '@okr/activity-data-access';
import { BEXIO_INVOICE_TEMPLATES } from '@okr/relationship-membership-util';

const PFX = '@relationship/membership/data-access.';

@Injectable({
  providedIn: 'root'
})
export class MemberFeeService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly activityService = inject(ActivityService);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    fee_create_conf:  PFX + 'fee.create.conf',
    fee_create_error: PFX + 'fee.create.error',
    fee_update_conf:  PFX + 'fee.update.conf',
    fee_update_error: PFX + 'fee.update.error',
    fee_delete_conf:  PFX + 'fee.delete.conf',
    fee_delete_error: PFX + 'fee.delete.error',
  });

  /**
   * The fee rows of one set of books in this tenant (spec 1.108, D3). Without books there is no
   * fee run, so nothing is read — never the rows of every books of the tenant.
   */
  public list(accountingTenantId: string): Observable<MemberFeeModel[]> {
    if (!accountingTenantId) return of([]);
    return this.firestoreService.searchData<MemberFeeModel>(
      MemberFeeCollection,
      [
        ...getSystemQuery(this.env.tenantId),
        { key: 'accountingTenantId', operator: '==', value: accountingTenantId },
      ],
      'index',
      'asc'
    );
  }

  /**
   * Every live fee row of the tenant, read once. Unlike `list()` (searchData swallows stream errors
   * into []), this REJECTS on failure — a reload must never mistake a failed read (missing index,
   * denied query) for "nobody has a row yet" and create duplicates. Uses the tenants + isArchived +
   * index composite index.
   */
  public async listAllOnce(): Promise<MemberFeeModel[]> {
    const ref = query(
      collection(this.firestoreService.firestore, MemberFeeCollection),
      ...getQuery(getSystemQuery(this.env.tenantId), 'index', 'asc')
    );
    const snapshot = await getDocs(ref);
    return snapshot.docs.map(d => ({ ...d.data(), okey: d.id }) as MemberFeeModel);
  }

  public async save(fee: MemberFeeModel, currentUser?: UserModel, addActivity = true): Promise<string | undefined> {
    // A new row without books would belong to no fee run (spec 1.108, D11) — refuse it.
    if (!fee.okey && !fee.accountingTenantId) {
      console.warn('MemberFeeService.save: refused a new fee row without accountingTenantId', fee.index);
      return undefined;
    }

    if (fee.okey && fee.okey.length > 0) {
      const key = await this.firestoreService.updateModel<MemberFeeModel>(MemberFeeCollection, fee, false, this.i18n.fee_update_conf(), this.i18n.fee_update_error(), currentUser);
      if (key) void this.activityService.log('member-fee', 'update', currentUser, fee.index);
      return key;
    } else {
      const key = await this.firestoreService.createModel<MemberFeeModel>(MemberFeeCollection, fee, this.i18n.fee_create_conf(), this.i18n.fee_create_error(), currentUser);
      if (key && addActivity) void this.activityService.log('member-fee', 'create', currentUser, fee.index);
      return key;
    }
  }

  public async delete(fee: MemberFeeModel, currentUser?: UserModel): Promise<void> {
    const key = await this.firestoreService.deleteModel<MemberFeeModel>(MemberFeeCollection, fee, this.i18n.fee_delete_conf(), this.i18n.fee_delete_error(), currentUser);
    if (key) void this.activityService.log('member-fee', 'delete', currentUser, fee.index);
  }
}

// tbd: this is a hardcoded interim workaround. It should be replaced with a user selection and dynamic template download from Bexio
export function getTemplateId(mcat: string): string {
  if (mcat === 'passive') {
    return BEXIO_INVOICE_TEMPLATES[3].id;
  } else {
    return BEXIO_INVOICE_TEMPLATES[1].id;
  }
}

export function getFeeIndex(fee: MemberFeeModel): string {
  return fee.member
    ? `n:${fee.member.name2} n:${fee.member.name1}`
    : getTodayStr(DateFormat.StoreDate);
}
