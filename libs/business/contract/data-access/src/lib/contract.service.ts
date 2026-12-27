import { inject, Injectable } from '@angular/core';
import { deleteField } from 'firebase/firestore';
import { map, Observable, of, scan } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { ContractCollection, ContractModel, DbQuery, UserModel } from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';
import { getTodayStr } from '@okr/shared-util-core';

import { applyDerivedFields, contractChanges, toContractCreatePayload } from '@okr/business-contract-util';
import { PFX } from './scope';

/** A contract list plus whether its listener failed (denied, missing index) — `[]` alone cannot tell. */
export type ContractListResult = { items: ContractModel[]; failed: boolean };

/**
 * A failed listener stays failed until the SERVER answers again. Every slow re-attach of a denied
 * listener first replays the local cache (`fromCache`, `failed: false`) before it is denied again,
 * so passing each emission through made the list flip between the cached contracts and «können
 * gerade nicht geladen werden» on every retry (2026-12-18, bkg-app).
 */
function stickyFailure(pick: (items: ContractModel[]) => ContractModel[]) {
  return (source: Observable<{ items: ContractModel[]; fromCache: boolean; failed: boolean }>): Observable<ContractListResult> =>
    source.pipe(
      scan<{ items: ContractModel[]; fromCache: boolean; failed: boolean }, ContractListResult>(
        (prev, r) => ({ items: pick(r.items), failed: r.failed || (prev.failed && r.fromCache) }),
        { items: [], failed: false },
      ),
    );
}

@Injectable({ providedIn: 'root' })
export class ContractService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly alertService = inject(AlertService);
  private readonly i18n = inject(I18nService).translateAll({
    create_conf: PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf: PFX + 'update.conf',
    update_error: PFX + 'update.error',
  });

  public async create(c: ContractModel, currentUser?: UserModel): Promise<string | undefined> {
    return await this.firestoreService.createModel<ContractModel>(
      ContractCollection,
      toContractCreatePayload(applyDerivedFields(c, getTodayStr())),
      this.i18n.create_conf(),
      this.i18n.create_error(),
      currentUser
    );
  }

  /**
   * Writes only what differs from `opened`, the copy the user started from: a signature can activate the contract
   * meanwhile. Needs a connection, as the deadline is computed from the contract that is stored now. documents[] and
   * remindersSent are server-owned (register callable, scanner) and never sent. updateModel drops undefined fields, so a
   * cleared optional field (responsible, notice, value, loan) is deleted in a second, merge-safe write.
   */
  public async update(c: ContractModel, opened: ContractModel, currentUser?: UserModel): Promise<string | undefined> {
    const stored = await this.readStored(c.okey);
    if (!stored) return this.alertService.error(this.i18n.update_error());
    const { fields, cleared } = contractChanges(opened, c, stored, getTodayStr());
    const key = await this.firestoreService.updateModel<ContractModel>(
      ContractCollection,
      { ...fields, okey: c.okey, tenants: stored.tenants } as ContractModel,
      false,
      this.i18n.update_conf(),
      this.i18n.update_error(),
      currentUser
    );
    if (!key || cleared.length === 0) return key;
    // updateObject (not updateModel): the deleteField() sentinel must reach updateDoc un-cloned.
    const deletes = Object.fromEntries(cleared.map((f) => [f, deleteField()]));
    return await this.firestoreService.updateObject(ContractCollection, key, deletes);
  }

  /** Archive only — contracts are never deleted (GeBüV, spec §3.4). */
  public async archive(c: ContractModel, currentUser?: UserModel): Promise<string | undefined> {
    return await this.update({ ...c, isArchived: true }, c, currentUser);
  }

  private async readStored(key: string): Promise<ContractModel | null> {
    try {
      return await this.firestoreService.readObjectStrict<ContractModel>(`${ContractCollection}/${key}`);
    } catch (error) {
      console.error('ContractService.readStored: could not read the contract', error);
      return null;
    }
  }

  /**
   * admin/treasurer: includeStrict = true; privileged/auditor: false (rules-provable filter, spec §5.1).
   * tenants array-contains the OWN tenant only: the staff rule leg is canWriteTenant (no 'system'), so
   * getSystemQuery's array-contains-any [tenant, 'system'] is unprovable and the whole list is denied.
   */
  public listStaff(includeStrict: boolean): Observable<ContractModel[]> {
    return this.firestoreService.searchData<ContractModel>(ContractCollection, this.staffQuery(includeStrict), 'name', 'asc');
  }

  /**
   * {@link listStaff} that also says when the listener FAILED. searchData turns a denied listener into
   * `[]`, which the list rendered as «Noch keine Verträge erfasst» while a stale multi-tab stream
   * refused it for minutes (2026-12-13, bkg-app); the list must say «could not load» instead.
   */
  public listStaffChecked(includeStrict: boolean): Observable<ContractListResult> {
    return this.firestoreService
      .searchDataWithMeta<ContractModel>(ContractCollection, this.staffQuery(includeStrict), 'name', 'asc')
      .pipe(stickyFailure((items) => items));
  }

  /** {@link listMine} that also says when the listener failed (see {@link listStaffChecked}). */
  public listMineChecked(personKey: string): Observable<ContractListResult> {
    if (!personKey) return of({ items: [], failed: false });
    return this.firestoreService
      .searchDataWithMeta<ContractModel>(ContractCollection, this.mineQuery(personKey), 'name', 'asc')
      .pipe(stickyFailure((items) => this.ownTenant(items)));
  }

  /** Own-party list: ONE array filter (partyPersonKeys); tenant filtered client-side. */
  public listMine(personKey: string): Observable<ContractModel[]> {
    if (!personKey) return of([]);
    return this.firestoreService
      .searchData<ContractModel>(ContractCollection, this.mineQuery(personKey), 'name', 'asc')
      .pipe(map((list) => this.ownTenant(list)));
  }

  private staffQuery(includeStrict: boolean): DbQuery[] {
    const q: DbQuery[] = [
      { key: 'isArchived', operator: '==', value: false },
      { key: 'tenants', operator: 'array-contains', value: this.env.tenantId },
    ];
    if (!includeStrict) q.push({ key: 'isStrictlyConfidential', operator: '==', value: false });
    return q;
  }

  private mineQuery(personKey: string): DbQuery[] {
    return [
      { key: 'partyPersonKeys', operator: 'array-contains', value: personKey },
      { key: 'isArchived', operator: '==', value: false },
    ];
  }

  private ownTenant(list: ContractModel[]): ContractModel[] {
    return list.filter((c) => (c.tenants ?? []).includes(this.env.tenantId));
  }
}
