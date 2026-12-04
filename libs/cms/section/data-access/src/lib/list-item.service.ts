import { Injectable, inject } from '@angular/core';
import { deleteField, doc } from 'firebase/firestore';
import { Observable } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { AvatarInfo, DbQuery, ListItemCollection, ListItemModel } from '@okr/shared-models';
import { getSystemQuery } from '@okr/shared-util-core';

import { toggleListItemPatch } from '@okr/cms-section-util';

/** Firestore allows 500 writes per batch; stay below it. */
const BATCH_CHUNK = 450;

/**
 * Entries of a List section (spec 1.195). The Firestore rules only allow a list query that pins
 * `listKey`, `groupKey` and the tenant, and fix those fields (and the creator) after create — so
 * every change after `add` is a field-level update, never a whole-model write. Entries are really
 * deleted (no archiving): the list is a scratch pad and the section delete cascades to it.
 */
@Injectable({
  providedIn: 'root'
})
export class ListItemService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);

  private listQuery(listKey: string, groupKey: string, tenantId: string): DbQuery[] {
    return [
      { key: 'listKey', operator: '==', value: listKey },
      { key: 'groupKey', operator: '==', value: groupKey },
      ...getSystemQuery(tenantId),
    ];
  }

  /** Live entries of one list (unordered; sort with sortListItems). */
  public list(listKey: string, groupKey: string, tenantId: string): Observable<ListItemModel[]> {
    return this.firestoreService.searchData<ListItemModel>(ListItemCollection, this.listQuery(listKey, groupKey, tenantId), 'none');
  }

  /**
   * Every write below REJECTS on failure and shows no toast of its own: `ListStore.attempt` catches
   * the error and shows the friendly `list_error` (and `add` keeps the typed text). FirestoreService's
   * createModel / updateFields / deleteObject swallow errors (English toast, resolve undefined), so
   * create runs with the toast suppressed and a falsy result is turned into an error, and update /
   * delete go through `commitBatch`, which throws and retries a stale App Check token once.
   */
  public async add(listKey: string, groupKey: string, name: string, index: number, by: AvatarInfo): Promise<void> {
    const item = new ListItemModel(this.env.tenantId);
    item.listKey = listKey;
    item.groupKey = groupKey ?? '';
    item.name = name.trim();
    item.index = String(index);   // the model types index as string; sortListItems compares numerically
    item.createdBy = by;
    const key = await this.firestoreService.createModel<ListItemModel>(
      ListItemCollection, item, undefined, undefined, undefined, /* suppressErrorToast */ true);
    if (!key) throw new Error(`ListItemService.add(${listKey}): the entry could not be created.`);
  }

  /** Ticks or unticks an entry: writes only completedAt and completedBy (the field is removed on untick). */
  public async toggle(item: ListItemModel, by: AvatarInfo): Promise<void> {
    const patch = toggleListItemPatch(item, by, new Date().toISOString());
    await this.updateItem(item.okey, 'ListItemService.toggle', {
      completedAt: patch.completedAt,
      completedBy: patch.completedBy ?? deleteField(),
    });
  }

  public async rename(item: ListItemModel, name: string): Promise<void> {
    await this.updateItem(item.okey, 'ListItemService.rename', { name: name.trim() });
  }

  public async remove(item: ListItemModel): Promise<void> {
    await this.deleteAll([item.okey], 'ListItemService.remove');
  }

  /** Deletes the given (ticked) entries. */
  public async clearCompleted(items: ListItemModel[]): Promise<void> {
    await this.deleteAll(items.map(i => i.okey), 'ListItemService.clearCompleted');
  }

  /** Deletes every entry of a list (the section delete cascade). */
  public async removeAll(listKey: string, groupKey: string, tenantId: string): Promise<void> {
    const items = await this.firestoreService.getDataOnceStrict<ListItemModel>(
      ListItemCollection, this.listQuery(listKey, groupKey, tenantId), 'none');
    await this.deleteAll(items.map(i => i.okey), 'ListItemService.removeAll');
  }

  private async updateItem(key: string, context: string, fields: Record<string, unknown>): Promise<void> {
    if (!key) throw new Error(`${context}: the entry has no key.`);
    await this.firestoreService.commitBatch(context, batch => {
      batch.update(doc(this.firestoreService.firestore, `${ListItemCollection}/${key}`), fields);
    });
  }

  private async deleteAll(keys: string[], context: string): Promise<void> {
    for (let i = 0; i < keys.length; i += BATCH_CHUNK) {
      const chunk = keys.slice(i, i + BATCH_CHUNK);
      await this.firestoreService.commitBatch(context, batch => {
        for (const key of chunk) batch.delete(doc(this.firestoreService.firestore, `${ListItemCollection}/${key}`));
      });
    }
  }
}
