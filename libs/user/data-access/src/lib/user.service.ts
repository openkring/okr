import { inject, Injectable } from '@angular/core';
import { FieldPath } from 'firebase/firestore';
import { Observable } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { NotificationSettings, UserCollection, UserModel, withoutServerFields } from '@okr/shared-models';
import { findAllByField, findByField, getFullName, getSystemQuery, notificationDiff } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';

import { getUserIndex, getUserIndexInfo } from '@okr/user-util';
import { ActivityService } from '@okr/activity-data-access';
import { PFX } from './scope';

@Injectable({
    providedIn: 'root'
})
export class UserService  {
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

  /* ---------------------- Standard CRUD operations -------------------------------*/
  /**
   * Save a new document into the database and return its uid.
   * The document ID should be assigned to the value of the firebase user id (for both okey and document id).
   * @param user the new document to save
   * @param currentUser the current user who performs the operation
   * @returns a Promise of the key of the newly stored model or undefined if the operation
   */
  public async create(user: UserModel, currentUser?: UserModel): Promise<string | undefined> {
    user.index = this.getIndex(user);
    const key = await this.firestoreService.createModel<UserModel>(UserCollection, user, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
    const payload = `${key}: ${user.loginEmail}: ${getFullName(user.firstName, user.lastName)}`;
    if (key) void this.activityService.log('user', 'create', currentUser, payload);
    return key;
  }

  /**
   * Lookup an object by its primary key in the database and return an Observable of the document.
   * The document id of the user collection is the same as the firebase user id.
   * @param key the document id of the object in the database
   * @return an Observable of the UserModel or undefined if not found
   */
  public read(key: string | undefined | null): Observable<UserModel | undefined> {
    return this.firestoreService.readTenantModel<UserModel>(UserCollection, key, this.env.tenantId);
  }

  /**
   * Lookup users by their loginEmail. LoginEmail should be unique, therefore there should be one or none element in the result.
   * @param loginEmail the email address that the user is registered with
   * @returns the user with the given email address or undefined if there was an error.
   */
  public readByLoginEmail(loginEmail: string | undefined | null): Observable<UserModel | undefined> {
    return findByField<UserModel>(this.list(), 'loginEmail', loginEmail);
  }

  /**
   * Lookup users by their person key. Normally, a single person should only have one single user account.
   * But there are situations where a person has multiple user accounts (e.g. for testing purposes).
   * @param personKey the document id of the PersonModel that relates to this user
   * @returns the user that has the given personKey registered.
   */
  public readByPersonKey(personKey: string): Observable<UserModel[] | undefined> {
    return findAllByField<UserModel>(this.list(), 'personKey', personKey);
  }

  /**
   * Update a document with the values of the given document.
   * Update is for non-destructive updates, ie. it updates the current value
   * within the database with the new value specified as the parameter.s
   * Dest
   * @param user the new user values
   * @param currentUser the current user who performs the operation
   * @param confirmMessage an optional confirmation message to show in the UI
   * @returns a Promise of the key of the updated model or undefined if the operation failed
   */
  public async update(user: UserModel, currentUser?: UserModel): Promise<string | undefined> {
    user.index = this.getIndex(user);
    const key = await this.firestoreService.updateModel<UserModel>(UserCollection, withoutServerFields(user), false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    const payload = `${key}: ${user.loginEmail}: ${getFullName(user.firstName, user.lastName)}`;
    if (key) void this.activityService.log('user', 'update', currentUser, payload);
    return key;
  }

  /**
   * Save the notification settings of a user (spec 1.241). Writes only the changed `notifications.<source>` paths, so a
   * change someone else makes to another source at the same time is kept.
   * @param userKey the document id of the user
   * @param before the settings the form was seeded with, or those of the last successful save
   * @param after the edited settings
   * @param currentUser the current user who performs the operation
   * @returns true also when nothing changed; false when the write failed (the error toast was shown)
   */
  public async saveNotifications(userKey: string, before: NotificationSettings, after: NotificationSettings, currentUser?: UserModel): Promise<boolean> {
    const changes = Object.entries(notificationDiff(before, after));
    if (changes.length === 0) return true;
    const pairs = changes.map(([source, channels]) => [new FieldPath('notifications', source), channels] as const);
    const key = await this.firestoreService.updateFieldPaths(UserCollection, userKey, pairs, this.i18n.update_error());
    if (!key) return false;
    void this.activityService.log('user', 'update', currentUser, `${key}: notifications: ${changes.map(([source]) => source).join(', ')}`);
    return true;
  }

  /**
   * Delete the user. We are not actually deleting the user. We are just archiving it.
   * @param user: the user to delete
   * @param currentUser the current user who performs the operation
   * @returns a Promise that resolves when the operation is complete
   */
  public async delete(user: UserModel, currentUser?: UserModel): Promise<void> {
    const payload = `${user.okey}: ${user.loginEmail}: ${getFullName(user.firstName, user.lastName)}`;
    const key = await this.firestoreService.deleteModel<UserModel>(UserCollection, withoutServerFields(user), this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    if (key) void this.activityService.log('user', 'delete', currentUser, payload);
  }

  /**
   * Return all documents in the collection as an Observable.
   */
  public list(orderBy = 'loginEmail', sortOrder = 'asc'): Observable<UserModel[]> {
    return this.firestoreService.searchData<UserModel>(UserCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder);
  }

  /*-------------------------- search index  --------------------------------*/
  public getIndex(user: UserModel): string {
    return getUserIndex(user);
  }

  public getIndexInfo(): string {
    return getUserIndexInfo();
    }
}
