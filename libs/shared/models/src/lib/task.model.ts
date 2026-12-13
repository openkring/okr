import { DEFAULT_DATE, DEFAULT_IMPORTANCE, DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_PRIORITY, DEFAULT_TAGS, DEFAULT_TASK_STATE, DEFAULT_TENANTS } from '@okr/shared-constants';
import { AvatarInfo } from './avatar-info';
import { OkrModel, NamedModel, PersistedModel, SearchableModel, TaggedModel } from './base.model';

/** One extra link of a task (spec 1.94): `key` = '<modelType>.<okey>'; `label` is stored because the
 *  assignee may not be allowed to read the record (an approver cannot read bills). A key without a
 *  route (e.g. 'heading.0') renders as plain text. */
export interface TaskLink { key: string; label: string; }

/** The last hand-over of a task to a new assignee («Aufgabe delegieren»). `at` (StoreDateTime) makes
 *  every delegation a distinct write, so the task trigger can tell it from an ordinary reassignment
 *  and push the note to the new assignee. */
export interface TaskDelegation { by: AvatarInfo; note: string; at: string; }

export class TaskModel implements OkrModel, PersistedModel, NamedModel, SearchableModel, TaggedModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;
  public name = DEFAULT_NAME;
  public index = DEFAULT_INDEX;
  public tags = DEFAULT_TAGS; // topics used to categorize the tasks (input with tag::name)
  public notes = DEFAULT_NOTES;

  public author: AvatarInfo | undefined; // person.okey: the person who created the task
  public assignee: AvatarInfo | undefined; // person.okey: the person responsible for execution
  // the last delegation (who handed the task over, with which note); legacy docs lack it — coalesce
  public delegation: TaskDelegation | undefined;

  public state = DEFAULT_TASK_STATE;
  public dueDate = DEFAULT_DATE; // date when the task should be completed
  public completionDate = DEFAULT_DATE; // date when the task was completed; if set, the task is considered completed
  public priority = DEFAULT_PRIORITY; // Priority: 0: low, 1: medium, 2: high
  public importance = DEFAULT_IMPORTANCE; // Importance: 0: low, 1: medium, 2: high

  // Who may read a task (spec 4.106, enforced in firestore.rules): the author, the assignee and staff;
  // the whole tenant too when `shareKey` names an open group or a meeting. `calendars` plays no part.

  // a task can be shown on its due date in calendars — reserved for that unbuilt feature; it no longer
  // carries group ids (spec 3.14 Phase 2)
  public calendars: string[] = [];

  // denormalised reader scope (spec 1.72 §4): '' = private; a group key or 'meeting.<okey>' =
  // readable by the whole tenant. Written by the client (the list's group on create, the group picker
  // on edit); getTaskShareKey forces 'meeting.<okey>' for meeting action items. Legacy docs lack it.
  public shareKey = '';

  // fractional Kanban rank within its (state) partition; '' = not yet ranked (sorts by dueDate)
  public rank = '';

  // the container this task belongs to, as '<modelType>.<okey>' (e.g. 'project.abc'); '' = backlog.
  // At most one (spec 3.14 D2); generic so later parents (retro, risk, …) need no new field.
  public parentKey = DEFAULT_KEY;

  // What this task is about — set by the workflow engine (spec 1.35), used for the
  // back-link in the task UI and to deduplicate re-triggered tasks. Legacy documents
  // read these as undefined (Firestore reads do not apply model defaults), so every
  // consumer must coalesce.
  public relatedModelType = '';  // 'membership' | 'person' | …
  public relatedKey = '';        // '<modelType>.<okey>', prefixed per the addresses parentKey convention

  // Where the task LINKS to — the record a user wants to open from it. Separate from relatedKey
  // on purpose: relatedKey is the engine's deduplication key and is deliberately unique per
  // occurrence for some events (a damage report is 'report.<uuid>', so that two reports never
  // collapse into one task), which makes it useless as a destination. linkKey carries the real
  // subject ('trip.<okey>') for those. Empty = fall back to relatedKey.
  public linkModelType = '';     // 'trip' | 'meeting' | …
  public linkKey = '';           // '<modelType>.<okey>'
  // Further links (spec 1.94), e.g. a daily digest's bills under their paying-account headings. Written by
  // Cloud Functions only; the task form shows them read-only. Legacy documents lack the field — coalesce `?? []`.
  public links: TaskLink[] = [];

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const TaskCollection = 'tasks';
export const TaskModelName = 'task';
