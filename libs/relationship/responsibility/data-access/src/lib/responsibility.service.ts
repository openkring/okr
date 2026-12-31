import { inject, Injectable } from '@angular/core';
import { map, Observable, of } from 'rxjs';

import { activeFirebaseApp, ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { MailAliasCollection, MailAliasModel, mailAliasDocId, ResponsibilityCollection, ResponsibilityModel, UserModel } from '@okr/shared-models';
import { getFullName, getSystemQuery } from '@okr/shared-util-core';

import { getResponsibilityIndex } from '@okr/relationship-responsibility-util';
import { ActivityService } from '@okr/activity-data-access';
import { PFX } from './scope';

@Injectable({ providedIn: 'root' })
export class ResponsibilityService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly env = inject(ENV);
  private readonly activityService = inject(ActivityService);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    create_conf:  PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf:  PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf:  PFX + 'delete.conf',
    delete_error: PFX + 'delete.error',
  });

  /**
   * Live sync state of the managed mail alias of a responsibility (`mailAliases/responsibility_<okey>`, spec 1.186).
   * Readable by privileged users of the tenant only; missing fields of older rows are coalesced.
   */
  public readMailAlias(okey: string): Observable<MailAliasModel | undefined> {
    if (!okey) return of(undefined);
    return this.firestoreService.readModel<MailAliasModel>(MailAliasCollection, mailAliasDocId(`responsibility.${okey}`)).pipe(
      map(row => row ? ({ ...new MailAliasModel(row.tenants?.[0] ?? ''), ...row, errorDetail: row.errorDetail ?? '', unconfirmedCount: row.unconfirmedCount ?? 0 }) : undefined)
    );
  }

  /** Asks the provider to send the confirmation mails of the alias again; resolves to the number of mails resent. */
  public async resendMailAliasConfirmation(okey: string): Promise<number> {
    const { getFunctions, httpsCallable } = await import('firebase/functions');
    const fn = httpsCallable<{ aliasKey: string }, { resent: number }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'resendMailAliasConfirmation');
    const result = await fn({ aliasKey: mailAliasDocId(`responsibility.${okey}`) });
    return result.data.resent;
  }

  public async create(responsibility: ResponsibilityModel, currentUser?: UserModel): Promise<string | undefined> {
    responsibility.index = getResponsibilityIndex(responsibility);
    const key = await this.firestoreService.createModel<ResponsibilityModel>(
      ResponsibilityCollection, responsibility, this.i18n.create_conf(), this.i18n.create_error(), currentUser
    );
    const payload = `${key}: ${getFullName(responsibility.responsibleAvatar?.name1, responsibility.responsibleAvatar?.name2)} = ${responsibility.name}`;
    if (key) void this.activityService.log('responsibility', 'create', currentUser, payload);
    return key;
  }

  public read(key: string): Observable<ResponsibilityModel | undefined> {
    return this.firestoreService.readTenantModel<ResponsibilityModel>(ResponsibilityCollection, key, this.env.tenantId);
  }

  public async update(responsibility: ResponsibilityModel, currentUser?: UserModel): Promise<string | undefined> {
    responsibility.index = getResponsibilityIndex(responsibility);
    const key = await this.firestoreService.updateModel<ResponsibilityModel>(
      ResponsibilityCollection, responsibility, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser
    );
    const payload = `${key}: ${getFullName(responsibility.responsibleAvatar?.name1, responsibility.responsibleAvatar?.name2)} = ${responsibility.name}`;
    if (key) void this.activityService.log('responsibility', 'update', currentUser, payload);
    return key;
  }

  public async delete(responsibility: ResponsibilityModel, currentUser?: UserModel): Promise<void> {
    const payload = `${responsibility.okey}: ${getFullName(responsibility.responsibleAvatar?.name1, responsibility.responsibleAvatar?.name2)} = ${responsibility.name}`;
    const key = await this.firestoreService.deleteModel<ResponsibilityModel>(ResponsibilityCollection, responsibility, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    if (key) void this.activityService.log('responsibility', 'delete', currentUser, payload);
  }

  public list(orderBy = 'validFrom', sortOrder = 'asc'): Observable<ResponsibilityModel[]> {
    return this.firestoreService.searchData<ResponsibilityModel>(
      ResponsibilityCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder
    );
  }

  /** One-shot, consistent read (no cache-first race). Promise counterpart to {@link list}. */
  public listOnce(orderBy = 'validFrom', sortOrder = 'asc'): Promise<ResponsibilityModel[]> {
    return this.firestoreService.getDataOnce<ResponsibilityModel>(
      ResponsibilityCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder
    );
  }

  public listForParent(parentKey: string): Observable<ResponsibilityModel[]> {
    if (!parentKey) return of([]);
    return this.list().pipe(
      map(items => items.filter(r => r.parentKey === parentKey))
    );
  }

  public listForResponsible(responsibleKey: string): Observable<ResponsibilityModel[]> {
    if (!responsibleKey) return of([]);
    return this.list().pipe(
      map(items => items.filter(r =>
        r.responsibleAvatar?.key === responsibleKey ||
        r.delegateAvatar?.key === responsibleKey
      ))
    );
  }
}
