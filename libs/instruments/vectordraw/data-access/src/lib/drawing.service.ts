import { Injectable, inject } from '@angular/core';
import { map, Observable } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { DrawingCollection, DrawingModel, UserModel } from '@okr/shared-models';

import { drawingListQuery, getDrawingIndex, isDrawingContentManager } from '@okr/instruments-vectordraw-util';
import { PFX } from './scope';

/**
 * Firestore gateway for the `drawings` collection (spec 1.239 §4.1): metadata and rights of a drawing.
 * The content lives in version documents, written by `DrawingFileService.saveVersion` — never here.
 */
@Injectable({
  providedIn: 'root',
})
export class DrawingService {
  private readonly env = inject(ENV);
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
  public async create(drawing: DrawingModel, currentUser?: UserModel): Promise<string | undefined> {
    drawing.index = getDrawingIndex(drawing);
    return await this.firestoreService.createModel<DrawingModel>(DrawingCollection, drawing, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
  }

  public read(key: string): Observable<DrawingModel | undefined> {
    return this.firestoreService.readModel<DrawingModel>(DrawingCollection, key);
  }

  /**
   * Updates metadata and rights. `updateModel` MERGES: the version pointer (`documentKey`, `versionCount`,
   * `updatedAt`, `updatedBy`) is owned by `DrawingFileService.saveVersion`, so a stale copy of the drawing
   * in an open form must not send it back — it would rewind the pointer past a newer save.
   */
  public async update(drawing: DrawingModel, currentUser?: UserModel): Promise<string | undefined> {
    drawing.index = getDrawingIndex(drawing);
    const toWrite = { ...drawing, documentKey: undefined, versionCount: undefined, updatedAt: undefined, updatedBy: undefined } as unknown as DrawingModel;
    return await this.firestoreService.updateModel<DrawingModel>(DrawingCollection, toWrite, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
  }

  /** Archive (or detach, for a drawing shared across tenants) — `deleteModel` applies `getDeletePatch`. */
  public async archive(drawing: DrawingModel, currentUser?: UserModel): Promise<void> {
    await this.firestoreService.deleteModel<DrawingModel>(DrawingCollection, drawing, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
  }

  /*-------------------------- LIST / QUERY --------------------------------*/
  /**
   * The drawings of the tenant the user may read, by name. Rules are not filters: a member's tenant query would be
   * denied as a whole (and `searchData` would answer []), so he asks for `roleNeeded in` the values he passes
   * (`drawingListQuery`), sorted here; a content manager keeps the ordered tenant query.
   */
  public list(currentUser: UserModel | undefined): Observable<DrawingModel[]> {
    const query = drawingListQuery(this.tenantId, currentUser);
    if (isDrawingContentManager(currentUser)) {
      return this.firestoreService.searchData<DrawingModel>(DrawingCollection, query, 'name', 'asc');
    }
    return this.firestoreService.searchData<DrawingModel>(DrawingCollection, query, 'none').pipe(
      map((drawings) => [...drawings].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))),
    );
  }
}
