import { DEFAULT_DATE, DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { AvatarInfo } from './avatar-info';
import { OkrModel, PersistedModel } from './base.model';

export const DEFAULT_ABSENCE_REASON = 'Abwesend';
export const ABSENCE_REASON_LENGTH = 100;

/**
 * Abwesenheit: whole days a person is away. Readable by every member of the one tenant it belongs to
 * (`tenants` = `[tenantId]`), so `reason` must never carry anything confidential. Deleting archives.
 *
 * ACHTUNG beim Lesen: Firestore liefert rohe Dokumente — spaetere Felder beim Lesen coalescen.
 */
export class AbsenceModel implements OkrModel, PersistedModel {
  public okey = DEFAULT_KEY; // unique key of the model in the database
  public tenants: string[] = DEFAULT_TENANTS; // exactly [tenantId]
  public isArchived = false;
  public index = DEFAULT_INDEX; // for search; never contains the reason
  public tags = DEFAULT_TAGS;
  public notes = DEFAULT_NOTES;

  public personKey = ''; // who is away
  public person: AvatarInfo | undefined; // display avatar of that person
  public fromDate = DEFAULT_DATE; // StoreDate, inclusive
  public toDate = DEFAULT_DATE; // StoreDate, inclusive; mandatory
  public reason = DEFAULT_ABSENCE_REASON; // max ABSENCE_REASON_LENGTH characters
  public createdByKey = ''; // personKey of who entered it (the person or a member admin)

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const AbsenceCollection = 'absences'; // collection name for AbsenceModel
export const AbsenceModelName = 'absence';
