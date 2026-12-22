import { DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { NamedModel, OkrModel, SearchableModel, TaggedModel } from './base.model';
import { RoleName } from './menu-item.model';

export const DEFAULT_EDIT_ROLE: RoleName = 'contentAdmin';

/**
 * A simple vector drawing (spec 1.239). The drawing content lives in a document (native
 * `.okrdraw.json`); this model holds the metadata and the rights.
 */
export class DrawingModel implements OkrModel, NamedModel, SearchableModel, TaggedModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;
  public name = DEFAULT_NAME;
  public index = DEFAULT_INDEX;
  public tags = DEFAULT_TAGS;
  public notes = DEFAULT_NOTES;

  public width = 1600;                    // logical canvas size in px (aspect ratio of the drawing)
  public height = 900;
  public documentKey = DEFAULT_KEY;       // FK -> documents: the CURRENT version (native JSON file)
  public versionCount = 0;                // number of saves, display only
  public updatedAt = '';                  // ISO timestamp of the last save
  public updatedBy = DEFAULT_KEY;         // personKey of the last editor

  public roleNeeded: RoleName = 'registered';       // who may SEE the drawing
  public editRoleNeeded: RoleName = DEFAULT_EDIT_ROLE; // who may CREATE/EDIT it

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const DrawingCollection = 'drawings';
export const DrawingModelName = 'drawing';

/** Absent `editRoleNeeded` (legacy docs, sections, boards) means `contentAdmin`. */
export function effectiveEditRole(x: { editRoleNeeded?: RoleName }): RoleName {
  return x.editRoleNeeded ?? DEFAULT_EDIT_ROLE;
}
