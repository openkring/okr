import { inject, Injectable } from '@angular/core';
import { map, Observable } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { DbQuery, GroupCollection, GroupModel, OrgCollection, OrgModel, UserModel } from '@okr/shared-models';
import { getSystemQuery, visibleGroups } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';

import { getGroupIndex, stripServerKeys } from '@okr/subject-group-util';
import { ActivityService } from '@okr/activity-data-access';
import { PFX } from './scope';

@Injectable({
  providedIn: 'root'
})
export class GroupService  {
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
  // Every write sends the group WITHOUT `adminKeys` and `memberKeys` (stripServerKeys): both are
  // server-maintained mirrors and firestore.rules refuse a client write that changes them.
  /**
   * Create a new Group in the database.
   * @param group the GroupModel to store in the database
   * @param currentUser the current user who performs the operation
   * @returns the document id of the newly created Group or undefined if the operation failed
   */ 
  public async create(group: GroupModel, currentUser?: UserModel): Promise<string | undefined> {
    group.index = getGroupIndex(group);
    const key = await this.firestoreService.createModel<GroupModel>(GroupCollection, stripServerKeys(group), this.i18n.create_conf(), this.i18n.create_error(), currentUser);
    const payload = `${key}: ${group.name}`;
    if (key) void this.activityService.log('group', 'create', currentUser, payload);
    return key;
  }
  
  /**
   * Returns the group with the given unique key.
   * @param key the unique key of the group in the database
   * @returns an Observable of the group or undefined if not found
   */
  public read(key?: string): Observable<GroupModel | undefined> {
    return this.firestoreService.readTenantModel<GroupModel>(GroupCollection, key, this.env.tenantId);
  }

  /**
   * Update an existing group.
   * @param group the GroupModel with the new values. Its key must be valid (in order to find it in the database)
   * @param currentUser the current user who performs the operation
   * @returns the key of the updated group or undefined if the operation failed
   */
  public async update(group: GroupModel, currentUser?: UserModel): Promise<string | undefined > {
    group.index = getGroupIndex(group);
    const key = await this.firestoreService.updateModel<GroupModel>(GroupCollection, stripServerKeys(group), false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    const payload = `${key}: ${group.name}`;
    if (key) void this.activityService.log('group', 'update', currentUser, payload);
    return key;
  }

  /**
   * Partial update of the chat settings of a hidden group (`postPolicy`, `notifyType`).
   * Writes only the fields given, so a concurrent change by a Cloud Function (members, room id) is not reverted by a stale copy.
   * @returns the key, or undefined if the write failed
   */
  public async updateChatSettings(
    key: string,
    fields: Partial<Pick<GroupModel, 'postPolicy' | 'notifyType'>>,
    currentUser?: UserModel,
  ): Promise<string | undefined> {
    const result = await this.firestoreService.updateFields(GroupCollection, key, fields, this.i18n.update_error());
    if (result) void this.activityService.log('group', 'update', currentUser, `${key}: chat settings`);
    return result;
  }

  /**
   * Delete an existing group (archive, or detach this tenant from a shared group — see getDeletePatch).
   * Unlike a bare `FirestoreService.deleteModel`, the caller's `group` object is NOT patched: the
   * archive/detach patch is applied to a copy without `adminKeys`/`memberKeys` (stripServerKeys). Reload the group
   * (or the list) to see `isArchived`/`tenants` change.
   * @param group the GroupModel to delete
   * @param currentUser the current user who performs the operation
   * @returns a Promise that resolves when the operation is complete
   */
  public async delete(group: GroupModel, currentUser?: UserModel): Promise<void> {
    const payload = `${group.okey}: ${group.name}`;
    const key = await this.firestoreService.deleteModel<GroupModel>(GroupCollection, stripServerKeys(group), this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    if (key) void this.activityService.log('group', 'delete', currentUser, payload);
  }

  /*-------------------------- LIST / QUERY  --------------------------------*/
  /**
   * Returns a list of groups, optionally ordered by a specific field.
   * @param orderBy the name of the field to order by
   * @param sortOrder the order direction (asc or desc)
   * @returns an Observable of the list of groups
   */
  public list(orderBy = 'name', sortOrder = 'asc'): Observable<GroupModel[]> {
    return this.firestoreService.searchData<GroupModel>(GroupCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder)
      .pipe(map(groups => visibleGroups(groups, this.env.tenantId)));
  }

  /**
   * Every document key already in use in the shared group/org key namespace of this tenant,
   * **archived documents included**. A new group key must avoid all of them: the key is the
   * Firestore document id (`createModel` writes with `setDoc`) AND the Matrix room alias
   * (`#group_<okey>`), so reusing an archived group's key silently overwrites its document
   * and hands the new group the archived group's chat room, with its message history and
   * members. `AppStore.allGroups()/allOrgs()` cannot answer this — `getSystemQuery` filters
   * `isArchived == false` out.
   *
   * Tenant-scoped is enough: keys are tenant-prefixed (see `getGroupKeyFromName`), so a key
   * of another tenant can never collide.
   */
  public async getTakenKeys(): Promise<Set<string>> {
    const dbQuery: DbQuery[] = [{ key: 'tenants', operator: 'array-contains', value: this.env.tenantId }];
    const [groups, orgs] = await Promise.all([
      this.firestoreService.getDataOnce<GroupModel>(GroupCollection, dbQuery, 'none'),
      this.firestoreService.getDataOnce<OrgModel>(OrgCollection, dbQuery, 'none'),
    ]);
    return new Set([...groups, ...orgs].map(m => m.okey));
  }
}
