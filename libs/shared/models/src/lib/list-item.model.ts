import { DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_TENANTS } from '@okr/shared-constants';
import { AvatarInfo } from './avatar-info';
import { OkrModel, NamedModel, PersistedModel } from './base.model';

/**
 * One entry of a shared, live checklist (List section, spec 1.195). The list's identity is the
 * section's okey (`listKey`). Legacy/partial docs lack newer fields — coalesce on read.
 */
export class ListItemModel implements OkrModel, PersistedModel, NamedModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;          // unused in v1 (hard delete), kept for the base contract
  public name = DEFAULT_NAME;         // the entry text, max 200 chars
  public index = DEFAULT_INDEX;       // sort order among open entries (fractional rank allowed)

  public listKey = DEFAULT_KEY;       // FK -> sections/{okey}: the list this entry belongs to
  public groupKey = '';               // denormalised from ListConfig.groupKey, for the rules

  public completedAt = '';            // ISO timestamp; '' = open
  public completedBy: AvatarInfo | undefined; // who ticked it
  public createdBy: AvatarInfo | undefined;   // who added it

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const ListItemCollection = 'listItems';
export const ListItemModelName = 'listItem';
