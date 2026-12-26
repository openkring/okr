import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { PresentationCollection, PresentationModel, UserModel } from '@okr/shared-models';
import { getSystemQuery } from '@okr/shared-util-core';

import { getPresentationIndex } from '@okr/instruments-presentation-util';
import { ActivityService } from '@okr/activity-data-access';
import { PFX } from './scope';

/**
 * Firestore gateway for the `presentations` collection. CRUD + a tenant-scoped list, exactly like
 * `WhiteboardService`. The presentation — including its embedded `frames[]` and `path[]` — is one
 * document, so an edit is a single `update` of the whole model.
 */
@Injectable({
  providedIn: 'root',
})
export class PresentationService {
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
  });
  private readonly tenantId = this.env.tenantId;

  /*-------------------------- CRUD operations --------------------------------*/
  public async create(presentation: PresentationModel, currentUser?: UserModel): Promise<string | undefined> {
    presentation.index = getPresentationIndex(presentation);
    const key = await this.firestoreService.createModel<PresentationModel>(PresentationCollection, presentation, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
    if (key) void this.activityService.log('presentation', 'create', currentUser, key);
    return key;
  }

  public read(key: string): Observable<PresentationModel | undefined> {
    // an archived presentation is «not found» for every reader (the player shows «nicht verfügbar»)
    return this.firestoreService.readTenantModel<PresentationModel>(PresentationCollection, key, this.tenantId);
  }

  public async update(presentation: PresentationModel, currentUser?: UserModel): Promise<string | undefined> {
    presentation.index = getPresentationIndex(presentation);
    const key = await this.firestoreService.updateModel<PresentationModel>(PresentationCollection, presentation, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    if (key) void this.activityService.log('presentation', 'update', currentUser, key);
    return key;
  }

  /**
   * A canvas edit (move/resize/stop/item): the same write as `update`, but quiet — no confirm toast, no
   * `comments` doc, no `activities` row (neither a message nor a currentUser reaches `updateModel`), because a
   * drag would otherwise leave one of each per gesture. A failed write still shows the error toast.
   */
  public async updateCanvas(presentation: PresentationModel): Promise<string | undefined> {
    return this.firestoreService.updateModel<PresentationModel>(PresentationCollection, presentation, false, undefined, this.i18n.update_error());
  }

  public async delete(presentation: PresentationModel, currentUser?: UserModel): Promise<void> {
    const payload = presentation.okey;
    const key = await this.firestoreService.deleteModel<PresentationModel>(PresentationCollection, presentation, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    if (key) void this.activityService.log('presentation', 'delete', currentUser, payload);
  }

  /*-------------------------- LIST / QUERY --------------------------------*/
  /**
   * Editors (`canEdit`) see every presentation of the tenant; everybody else only the published
   * ones. The `isPublished == true` clause is part of the query (not a client-side filter) because
   * the Firestore rules only allow a list query that is provably limited to readable documents.
   */
  public list(canEdit: boolean): Observable<PresentationModel[]> {
    const query = getSystemQuery(this.tenantId);
    if (!canEdit) query.push({ key: 'isPublished', operator: '==', value: true });
    return this.firestoreService.searchData<PresentationModel>(PresentationCollection, query, 'name', 'asc');
  }
}
