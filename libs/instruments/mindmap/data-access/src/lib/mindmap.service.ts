import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { ActivityService } from '@okr/activity-data-access';
import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { MindmapCollection, MindmapModel, UserModel } from '@okr/shared-models';

import { getMindmapIndex } from '@okr/instruments-mindmap-util';

import { PFX } from './scope';

/**
 * The single Firestore gateway for the `mindmaps` collection (spec 1.250). The activity log gets the key only, never the
 * name: every member of the tenant can read the log, also of maps they may not see.
 */
@Injectable({ providedIn: 'root' })
export class MindmapService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly env = inject(ENV);
  private readonly activityService = inject(ActivityService);
  private readonly i18n = inject(I18nService).translateAll({
    create_conf: PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf: PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf: PFX + 'delete.conf',
    delete_error: PFX + 'delete.error',
  });

  public async create(mindmap: MindmapModel, currentUser?: UserModel): Promise<string | undefined> {
    mindmap.index = getMindmapIndex(mindmap);
    const key = await this.firestoreService.createModel<MindmapModel>(MindmapCollection, mindmap, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
    if (key) void this.activityService.log('mindmap', 'create', currentUser, key);
    return key;
  }

  public read(key: string | undefined): Observable<MindmapModel | undefined> {
    return this.firestoreService.readTenantModel<MindmapModel>(MindmapCollection, key, this.env.tenantId);
  }

  /**
   * Save the details (name, description, sharing). The topics are left out: somebody may have changed them while the
   * dialog was open, and the update merges, so they stay as they are.
   */
  public async updateDetails(mindmap: MindmapModel, currentUser?: UserModel): Promise<string | undefined> {
    const details: Partial<MindmapModel> = { ...mindmap, index: getMindmapIndex(mindmap) };
    delete details.nodes;
    const key = await this.firestoreService.updateModel<MindmapModel>(MindmapCollection, details as MindmapModel, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    if (key) void this.activityService.log('mindmap', 'update', currentUser, key);
    return key;
  }

  /**
   * Save the topics after a change on the map: silently, and always the whole list, because Firestore cannot patch one
   * element of an array. Without an activity entry, there would be one per second while somebody works on the map.
   * Rejects when the database refuses it; the caller tells the user and tries again.
   */
  public async saveNodes(mindmap: MindmapModel): Promise<void> {
    await this.firestoreService.updateObjectStrict(MindmapCollection, mindmap.okey, {
      nodes: mindmap.nodes,
      index: getMindmapIndex(mindmap),
    });
  }

  public async delete(mindmap: MindmapModel, currentUser?: UserModel): Promise<void> {
    const key = await this.firestoreService.deleteModel<MindmapModel>(MindmapCollection, mindmap, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    if (key) void this.activityService.log('mindmap', 'delete', currentUser, key);
  }
}
