import { Injectable, inject } from '@angular/core';
import { Observable, catchError, combineLatest, from, map, of } from 'rxjs';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { FirestoreService } from '@okr/shared-data-access';
import { DbQuery, TaskCollection, TaskModel, UserModel } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { getArchiveInclusiveQuery } from '@okr/shared-util-core';

import { getRestorePatch, getTaskIndex, getTaskShareKey } from '@okr/project-task-util';
import { ActivityService } from '@okr/activity-data-access';
import { PFX } from './scope';
import { activeFirebaseApp } from '@okr/shared-config';

@Injectable({
  providedIn: 'root'
})
export class TaskService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly activityService = inject(ActivityService);
  private readonly functions = getFunctions(activeFirebaseApp(), 'europe-west6');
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

  /*-------------------------- CRUD operations --------------------------------*/
  /**
   * Create a new task in the database.
   * @param task the TaskModel to store in the database
   * @param currentUser the current user (used as the author of the initial comment)
   * @param options `silent`: no confirmation toast, no error toast and no initial comment — for bulk
   *   creation (duplicating a project), where the caller reports once from the returned keys
   * @returns the document id of the newly created task or undefined if the operation failed
   */
  public async create(task: TaskModel, currentUser: UserModel | undefined, options?: { silent?: boolean }): Promise<string | undefined> {
    task.index = getTaskIndex(task);
    task.shareKey = getTaskShareKey(task);
    const silent = options?.silent === true;
    const key = silent
      ? await this.firestoreService.createModel<TaskModel>(TaskCollection, task, undefined, this.i18n.create_error(), undefined, true)
      : await this.firestoreService.createModel<TaskModel>(TaskCollection, task, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
    const payload = `${key}: ${task.name}/${task.state}`;
    if (key) void this.activityService.log('task', 'create', currentUser, payload);
    return key;
  }

  /**
   * Lookup a task in the database by its document id and return it as an Observable.
   * @param key the document id of the task
   * @returns an Observable of the TaskModel or undefined if not found
   */
  public read(key: string | undefined): Observable<TaskModel | undefined> {
    if (!key) return of(undefined);
    return this.firestoreService.readModel<TaskModel>(TaskCollection, key);
  }

  /**
   * Update a task in the database with new values.
   * @param task the TaskModel with the new values. Its key must be valid (in order to find it in the database)
   * @param currentUser the current user who performs the operation
   * @returns the key of the updated task or undefined if the operation failed
   */
  public async update(task: TaskModel, currentUser?: UserModel): Promise<string | undefined> {
    task.index = getTaskIndex(task);
    task.shareKey = getTaskShareKey(task);
    const key = await this.firestoreService.updateModel<TaskModel>(TaskCollection, task, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    const payload = `${key}: ${task.name}/${task.state}`;
    if (key) void this.activityService.log('task', 'update', currentUser, payload);
    return key;
  }

  /**
   * Delete an existing task.
   * @param task the task to delete
   * @param currentUser the current user who performs the operation
   * @returns a promise that resolves when the task is deleted
   */
  public async delete(task: TaskModel, currentUser?: UserModel): Promise<void> {
    const payload = `${task.okey}: ${task.name}/${task.state}`;
    const key = await this.firestoreService.deleteModel<TaskModel>(TaskCollection, task, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    if (key) void this.activityService.log('task', 'delete', currentUser, payload);
  }

  /*-------------------------- board (Kanban) --------------------------------*/
  /**
   * Persist the Kanban position of a task after a drag-and-drop: its column (state), its
   * order within that column (rank) and the completionDate that must agree with the state.
   *
   * Deliberately does not go through update(): a drag is not a form save. We write only the
   * three fields that changed, with no confirmation toast and no audit comment (updateObject
   * only emits those when passed a confirmMessage / currentUser). The activity log still gets
   * one entry, so the move is traceable.
   */
  public async saveBoardPosition(task: TaskModel, currentUser?: UserModel): Promise<void> {
    const key = await this.firestoreService.updateObject(TaskCollection, task.okey, {
      state: task.state,
      rank: task.rank,
      completionDate: task.completionDate,
    }, false);
    if (key) void this.activityService.log('task', 'update', currentUser, `${task.okey}: ${task.name}/${task.state}`);
  }

  /**
   * Persist a completion toggle (checkbox or «Erledigt»): only state + completionDate, which
   * must agree (see getCompletionPatch). Like saveBoardPosition, a one-tap action is not a form
   * save — no toast, no audit comment, one activity entry.
   */
  public async saveCompletion(task: TaskModel, patch: Pick<TaskModel, 'state' | 'completionDate'>, currentUser?: UserModel): Promise<void> {
    const key = await this.firestoreService.updateObject(TaskCollection, task.okey, patch, false);
    if (key) void this.activityService.log('task', 'update', currentUser, `${task.okey}: ${task.name}/${patch.state}`);
  }

  /**
   * Hand a task over to a new assignee («Aufgabe delegieren»): writes only `assignee` and
   * `delegation` (see getDelegationPatch). The `notify` handler of `onTaskDocWritten` sees the new
   * `delegation.at` and pushes the note to the new assignee. Rejects on failure — the caller toasts.
   */
  public async delegate(task: TaskModel, patch: Pick<TaskModel, 'assignee' | 'delegation'>, currentUser?: UserModel): Promise<void> {
    await this.firestoreService.updateObjectStrict(TaskCollection, task.okey, patch);
    void this.activityService.log('task', 'update', currentUser, `${task.okey}: ${task.name}/delegate → ${patch.assignee?.key ?? ''}`);
  }

  /**
   * Restore an archived task (spec §10): `isArchived` flips back to false and a completed task
   * is reopened (getRestorePatch) — else the next taskDaily run archives it again. Same shape
   * as saveCompletion/saveBoardPosition — a one-tap action, not a form save, so no toast
   * and no audit comment, just one activity entry. The Firestore rules (Task 3) allow this
   * isArchived true→false transition through the ordinary-update branch; gating on
   * `canDeleteTask` is done by the caller (TaskStore.restore), not here.
   */
  public async restore(task: TaskModel, currentUser?: UserModel): Promise<void> {
    const key = await this.firestoreService.updateObject(TaskCollection, task.okey, getRestorePatch(task), false);
    if (key) void this.activityService.log('task', 'update', currentUser, `${task.okey}: ${task.name}/restore`);
  }

  /**
   * Persist backfilled ranks for a column whose tasks had none. Silent and unlogged: this is
   * bookkeeping triggered by someone else's drag, not an edit they made.
   */
  public async saveRanks(tasks: TaskModel[]): Promise<void> {
    await Promise.all(tasks.map(task =>
      this.firestoreService.updateObject(TaskCollection, task.okey, { rank: task.rank }, false)
    ));
  }

  /*-------------------------- LIST / QUERY / FILTER --------------------------------*/
  /**
   * Runs several queries and merges them by okey (spec 1.72 §3.2: 'my' = assignee ∪ author).
   * Each query in `queries` must be provable against the Firestore rules of spec 1.72 §3.1 —
   * see {@link buildTaskListQueries}. An empty `queries` array means there is nothing to query.
   * @param queries the query sets to run, as produced by buildTaskListQueries
   * @param orderBy the field to order the merged tasks by, e.g., 'dueDate'
   * @param sortOrder the order to sort the merged tasks, either 'asc' or 'desc'
   * @returns an Observable of the merged, de-duplicated list of tasks
   */
  public listByQueries(queries: DbQuery[][], orderBy = 'dueDate', sortOrder = 'asc'): Observable<TaskModel[]> {
    if (queries.length === 0) return of([]);
    return combineLatest(queries.map(q => this.firestoreService.searchData<TaskModel>(TaskCollection, q, orderBy, sortOrder))).pipe(
      map(lists => {
        const byKey = new Map<string, TaskModel>();
        for (const t of lists.flat()) byKey.set(t.okey, t);
        return [...byKey.values()].sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
      })
    );
  }

  /**
   * The tasks of a closed group (spec 1.75), fetched once through the membership-checked callable:
   * the read rule refuses the direct shareKey query for non-staff. Not realtime, not offline.
   * A refused caller (not a member) gets an empty list.
   */
  public listClosedGroupTasks(groupKey: string, tenantId: string, archived: boolean): Observable<TaskModel[]> {
    const fn = httpsCallable<{ groupKey: string; tenantId: string; archived: boolean }, { tasks: TaskModel[] }>(
      this.functions, 'listGroupTasks');
    return from(fn({ groupKey, tenantId, archived })).pipe(
      map(res => res.data.tasks),
      catchError(err => {
        console.error(`TaskService.listClosedGroupTasks(${groupKey}): ${err?.code ?? err}`);
        return of([] as TaskModel[]);
      }),
    );
  }

  /** Equality on tenants (array-contains-any) + parentKey, archived and not archived. */
  private parentQuery(parentKey: string, tenantId: string): DbQuery[] {
    return [...getArchiveInclusiveQuery(tenantId), { key: 'parentKey', operator: '==', value: parentKey }];
  }

  /**
   * The tasks of one parent (a project: 'project.<okey>'), archived and not archived, of the tenant.
   * Unordered at the database, sorted by dueDate on the client.
   */
  public listByParent(parentKey: string, tenantId: string): Observable<TaskModel[]> {
    if (!parentKey || !tenantId) return of([]);
    return this.firestoreService.searchData<TaskModel>(TaskCollection, this.parentQuery(parentKey, tenantId), 'none').pipe(
      map(tasks => [...tasks].sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''))));
  }

  /**
   * The tasks of one parent like `listByParent`, but one fresh server read (not the cache-first
   * listener) that REJECTS when the read fails — for callers that must not mistake a failed read
   * for an empty parent (e.g. duplicating a project).
   */
  public async listByParentStrict(parentKey: string, tenantId: string): Promise<TaskModel[]> {
    if (!parentKey || !tenantId) return [];
    const tasks = await this.firestoreService.getDataOnceStrict<TaskModel>(TaskCollection, this.parentQuery(parentKey, tenantId));
    return [...tasks].sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
  }

  /**
   * Moves every task of a parent back to the backlog (`parentKey = ''`), archived ones included
   * (invariant 3: no task may point at a project that is gone). Reads a fresh server snapshot (not
   * the cache-first listener) and writes silently; the caller reports the count.
   * REJECTS when the read fails or any single update fails — never returns a count that hides a failure.
   * @returns the number of tasks that were detached
   */
  public async detachParent(parentKey: string, tenantId: string): Promise<number> {
    if (!parentKey || !tenantId) return 0;
    const tasks = await this.firestoreService.getDataOnceStrict<TaskModel>(TaskCollection, this.parentQuery(parentKey, tenantId));
    const results = await Promise.allSettled(
      tasks.map(task => this.firestoreService.updateObjectStrict(TaskCollection, task.okey, { parentKey: '' })));
    const failed = results.filter(r => r.status === 'rejected').length;
    if (failed > 0) throw new Error(`TaskService.detachParent(${parentKey}): ${failed} of ${tasks.length} tasks could not be detached.`);
    return tasks.length;
  }

  /*-------------------------- export --------------------------------*/
  /**
   * Export task data to a local file.
   */
  public export(): void {
    console.log('TaskService.export: not yet implemented.');
  }

}
