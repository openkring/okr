import { inject, Injectable } from '@angular/core';
import { map, Observable, of } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { OrgCollection, OrgModel, UserModel } from '@okr/shared-models';
import { getSystemQuery } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';

import { getOrgIndex } from '@okr/subject-org-util';
import { ActivityService } from '@okr/activity-data-access';
import { PFX } from './scope';

@Injectable({
  providedIn: 'root'
})
export class OrgService  {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly activityService = inject(ActivityService);
  private i18nService = inject(I18nService);

  // i18n
  protected readonly i18n = this.i18nService.translateAll({
    create_conf: PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf: PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf: PFX + 'delete.conf',
    delete_error: PFX + 'delete.error'
  });

  /*-------------------------- CRUD operations --------------------------------*/
  /**
   * Create a new organization in the database.
   * @param org the OrgModel to store in the database. It must contain a valid okey.
   * @param currentUser the current user who performs the operation
   * @returns the unique key of the created organization or undefined if the operation failed
   */
  public async create(org: OrgModel, currentUser?: UserModel): Promise<string | undefined> {
    org.index = getOrgIndex(org);
    const key = await this.firestoreService.createModel<OrgModel>(OrgCollection, org, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
    const payload = `${key}: ${org.name}/${org.type}`;
    if (key) void this.activityService.log('org', 'create', currentUser, payload);
    return key;
  }
  
  /**
   * Returns the org with the given unique key.
   * @param key the unique key of the org in the database
   * @returns an Observable of the org or undefined if not found
   */
  public read(key: string): Observable<OrgModel | undefined> {
    return this.firestoreService.readTenantModel<OrgModel>(OrgCollection, key, this.env.tenantId);
  }

 /**
   * Finds the first org that matches a given bexioId.
   * To avoid caching issues, we query on the locally cached list (from list()) and do not query the server.
   * @param bexioId the id of the org within Bexio
   * @returns an Observable of the matching org or undefined
   */
  public readOrgByBexioId(bexioId: string): Observable<OrgModel | undefined> {
    if (!bexioId || bexioId.length === 0) return of(undefined);
    return this.list().pipe(
      map((orgs: OrgModel[]) => {
        return orgs.find((org: OrgModel) => org.bexioId === bexioId);
      }));
  }

  /**
   * Updates an existing organization in the database.
   * @param org the OrgModel to update
   * @param currentUser the current user who performs the operation
   * @returns the unique key of the updated organization or undefined if the operation failed
   */
  public async update(org: OrgModel, currentUser?: UserModel): Promise<string | undefined> {
    org.index = getOrgIndex(org);
    const key = await this.firestoreService.updateModel<OrgModel>(OrgCollection, org, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    const payload = `${key}: ${org.name}/${org.type}`;
    if (key) void this.activityService.log('org', 'update', currentUser, payload);
    return key;
  }

  /**
   * Deletes an organization from the database.
   * @param org the OrgModel to delete
   * @param currentUser the current user who performs the operation
   * @returns a Promise that resolves when the operation is complete
   */
  public async delete(org: OrgModel, currentUser?: UserModel): Promise<void> {
    const payload = `${org.okey}: ${org.name}/${org.type}`;
    const key = await this.firestoreService.deleteModel<OrgModel>(OrgCollection, org, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    if (key) void this.activityService.log('org', 'delete', currentUser, payload);
  }

  /*-------------------------- LIST / QUERY  --------------------------------*/
  /**
   * Lists all organizations in the database.
   * @param orderBy the name of the field to order by
   * @param sortOrder the order direction (asc or desc)
   * @returns an Observable of the list of organizations
   */
  public list(orderBy = 'name', sortOrder = 'asc'): Observable<OrgModel[]> {
    return this.firestoreService.searchData<OrgModel>(OrgCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder);
  }
}
