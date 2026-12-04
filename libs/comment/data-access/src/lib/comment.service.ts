import { Injectable, inject } from "@angular/core";
import { Observable, of } from "rxjs";

import { ENV } from "@okr/shared-config";
import { FirestoreService } from "@okr/shared-data-access";
import { CommentCollection, CommentModel, UserModel } from "@okr/shared-models";
import { error } from "@okr/shared-util-angular";
import { getFullName, getSystemQuery } from "@okr/shared-util-core";

import { createComment } from "@okr/comment-util";

@Injectable({
    providedIn: 'root'
})
export class CommentService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly env = inject(ENV);

  private readonly tenantId = this.env.tenantId;

  /* ---------------------- CRUD operations -------------------------------*/

  /**
   * Comments can not be deleted nor edited. They can only be created.
   * The only way to change or delete a comment is directly in the database.
   * Comment entries in the description property can be written in i18n notation (starting with @, e.g. @comment.operation.initial.conf).
   * Such a comment is translated in the template view.
   */
  /**
   * Save a new comment into the database to a given model.
   * @param parentCollection the  name of the parent collection
   * @param parentKey the key of the parent object (format: modelType.key)
   * @param message the new comment to save
   * @param currentUser the current user (used as the author of the initial comment)
   * @param attachmentKeys okeys of the documents that were uploaded together with this comment
   * @param tags optional tag of the comment (e.g. the CRM activity type of a prospect comment)
   * @returns the document id of the newly created comment or undefined if the operation failed
   */
  public async create(parentKey: string, message: string, currentUser?: UserModel, attachmentKeys: string[] = [], tags = ''): Promise<string | undefined> {
    if (!currentUser) {
      return error(undefined, 'CommentService.create: inconsistent app state: there is no current user.');
    }
    const comment = createComment(currentUser.personKey, getFullName(currentUser.firstName, currentUser.lastName), message, parentKey, this.tenantId, attachmentKeys);
    comment.tags = tags;
    // Save the comment to the database, but do neither set the confirmMessage nor the currentUser to avoid adding a comment to the comment.
    return await this.firestoreService.createModel<CommentModel>(`${CommentCollection}`, comment);
  }
  
  /**
   * Return all comments for a given model as an Observable.
   * @param parentKey the key of the parent object (modelType.key)
   */
  public list(parentKey: string): Observable<CommentModel[]> {
    if (parentKey?.length === 0) {
      return of([]);
    }
    const query = getSystemQuery(this.tenantId);
    query.push({ key: 'parentKey', operator: '==', value: parentKey });
    return this.firestoreService.searchData<CommentModel>(`${CommentCollection}`, query, 'creationDateTime', 'asc');
  }
}