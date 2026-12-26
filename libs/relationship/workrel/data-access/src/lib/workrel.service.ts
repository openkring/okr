import { inject, Injectable } from '@angular/core';
import { map, Observable, of } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { UserModel, WorkrelCollection, WorkrelModel } from '@okr/shared-models';
import { getFullName, getSystemQuery } from '@okr/shared-util-core';

import { getWorkrelIndex } from '@okr/relationship-workrel-util';
import { ActivityService } from '@okr/activity-data-access';
import { PFX } from './scope';

@Injectable({
    providedIn: 'root'
})
export class WorkrelService {
  private readonly env = inject(ENV);
  private readonly activityService = inject(ActivityService);
  private readonly firestoreService = inject(FirestoreService);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    create_conf:  PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf:  PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf:  PFX + 'delete.conf',
    delete_error: PFX + 'delete.error',
    end_conf:     PFX + 'end.conf',
    end_error:    PFX + 'end.error',
  });

  /*-------------------------- CRUD operations on workrel --------------------------------*/
  /**
   * Create a new workrel and save it to the database.
   * @param workrel the new workrel to save
   * @param currentUser the user who is creating the workrel
   * @returns the document id of the stored workrel in the database or undefined if the operation failed
   */
  public async create(workrel: WorkrelModel, currentUser?: UserModel): Promise<string | undefined> {
    workrel.index = getWorkrelIndex(workrel);
    const key = await this.firestoreService.createModel<WorkrelModel>(WorkrelCollection, workrel, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
    const payload = `${key}: ${getFullName(workrel.subjectName1, workrel.subjectName2)}/${workrel.name} in ${workrel.objectName}`;
    if (key) void this.activityService.log('workrel', 'create', currentUser, payload);
    return key;
  }

  /**
   * Retrieve an existing workrel from the cached list of all workrels.
   * @param key the key of the workrel to retrieve
   * @returns the workrel as an Observable or undefined if not found
   */
  public read(key: string): Observable<WorkrelModel | undefined> {
    return this.firestoreService.readTenantModel<WorkrelModel>(WorkrelCollection, key, this.env.tenantId);
  }
    
  /**
   * Update an existing workrel with new values.
   * @param workrel the workrel to update
   * @param currentUser the user who is updating the workrel
   * @returns the document id of the updated workrel or undefined if the operation failed  
   */
  public async update(workrel: WorkrelModel, currentUser?: UserModel): Promise<string | undefined> {
    workrel.index = getWorkrelIndex(workrel);
    const key = await this.firestoreService.updateModel<WorkrelModel>(WorkrelCollection, workrel, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    const payload = `${key}: ${getFullName(workrel.subjectName1, workrel.subjectName2)}/${workrel.name} in ${workrel.objectName}`;
    if (key) void this.activityService.log('workrel', 'update', currentUser, payload);
    return key;
  }

  /**
   * Delete an existing workrel.
   * @param workrel the workrel to delete
   * @param currentUser the user who is deleting the workrel
   * @returns a promise that resolves when the deletion is complete
   */
  public async delete(workrel: WorkrelModel, currentUser?: UserModel): Promise<void> {
    const payload = `${workrel.okey}: ${getFullName(workrel.subjectName1, workrel.subjectName2)}/${workrel.name} in ${workrel.objectName}`;
    const key = await this.firestoreService.deleteModel<WorkrelModel>(WorkrelCollection, workrel, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    if (key) void this.activityService.log('workrel', 'delete', currentUser, payload);
  }

  /**
   * End an existing workrel relationship by setting its validTo date.
   * @param workrel the workrel to end
   * @param validTo the end date of the workrel
   * @param currentUser the user who is ending the workrel
   * @returns a Promise that resolves to the document id of the updated workrel or undefined if the operation failed
   */
  public async endWorkrelByDate(workrel: WorkrelModel, validTo: string, currentUser?: UserModel): Promise<string | undefined> {
    if (workrel.validTo.startsWith('9999') && validTo && validTo.length === 8) {
      workrel.validTo = validTo;
      return await this.firestoreService.updateModel<WorkrelModel>(WorkrelCollection, workrel, false, this.i18n.end_conf(), this.i18n.end_error(), currentUser);
    }
    return undefined;
  }

  /*-------------------------- list --------------------------------*/
  /**
   * List all work relationships.
   * @param orderBy the field to order the list by, default is 'name'
   * @param sortOrder the order to sort the list, default is 'asc'
   * @returns an Observable array of all work relationships
   */
  public list(orderBy = 'name', sortOrder = 'asc'): Observable<WorkrelModel[]> {
    return this.firestoreService.searchData<WorkrelModel>(WorkrelCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder);
  }

  /**
   * List the work relationships of a person
   * @param personKey the document id of the person to look its relationships up
   * @returns an Observable array of the selected work relationships
   */
  public listWorkrelsOfPerson(personKey: string): Observable<WorkrelModel[]> {
    if (!personKey || personKey.length === 0) return of([]);
    return this.list().pipe(
      map((workrels: WorkrelModel[]) => {
        return workrels.filter((workrel: WorkrelModel) =>
          (workrel.subjectKey === personKey));
      })
    );
  }

  /**
   * List the workers of an organization
   * @param orgKey the document id of the org to look its relationships up
   * @returns an Observable array of the selected work relationships
   */
  public listWorkersOfOrg(orgKey?: string): Observable<WorkrelModel[]> {
    if (!orgKey || orgKey.length === 0) return of([]);
    return this.list().pipe(
      map((workrels: WorkrelModel[]) => {
        return workrels.filter((workrel: WorkrelModel) =>
          (workrel.objectKey === orgKey));
      })
    );
  }

  /*-------------------------- export --------------------------------*/
  public export(): void {
    console.log('workrelService.export: not yet implemented.');
  }
}
