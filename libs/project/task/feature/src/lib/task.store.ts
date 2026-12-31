import { computed, inject, Injector } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';
import { ModalController } from '@ionic/angular';

import { AppConfigService } from '@okr/shared-data-access';
import { AppStore, GroupSelectModal, PersonSelectModal, PersonSelectResult } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { GroupModel, PersonModel, TaskModel, TaskModelName } from '@okr/shared-models';
import { chipMatches, DateFormat, debugItemLoaded, getAvatarInfo, getAvatarInfoForCurrentUser, getTodayStr, hasRole, isPerson, nameMatches, rankBetween, warn } from '@okr/shared-util-core';
import { AlertService, resourceParams } from '@okr/shared-util-angular';

import { CommentService } from '@okr/comment-data-access';

import { ProjectService } from '@okr/project-project-data-access';
import { TaskService } from '@okr/project-task-data-access';
import { assignMissingRanks, buildTaskListQueries, canChangeTask, canDelegateTask, canCreateTask, canDeleteTask, getCompletionPatch, getDefaultParentKey, getDefaultShareKey, getDelegationPatch, getTaskExpenseKey, getTaskListSource, groupTasksByState, isClosedGroup, isTask, opensExpense, TASK_I18N_KEYS, TaskBoardColumn, TaskDelegateFormModel, TaskSettings } from '@okr/project-task-util';

/** The payload of a Kanban drag-and-drop. `columnTasks` is the target column, ordered, without the moved task. */
export type TaskMove = {
  task: TaskModel;
  targetState: string;
  targetIndex: number;
  columnTasks: TaskModel[];
};

export type TaskState = {
  calendarName: string;
  maxItems: number | undefined,
  groupAdmin: boolean,          // set by the group view; a group admin may change that group's tasks
  showArchived: boolean,        // the archived view (spec §10); toggled by Task 8's UI, consumed here

  // task
  taskKey: string;

  // filter
  searchTerm: string;
  selectedTag: string;
  selectedState: string;
  selectedPriority: string;
};

export const initialState: TaskState = {
  calendarName: '',
  maxItems: undefined,
  groupAdmin: false,
  showArchived: false,

  // task
  taskKey: '',

  // filter
  searchTerm: '',
  selectedTag: '',
  selectedState: 'all',
  selectedPriority: 'all',
};

export const TaskStore = signalStore(
  withState(initialState),
  withProps(() => ({
    taskService: inject(TaskService),
    projectService: inject(ProjectService),
    appStore: inject(AppStore),
    appConfigService: inject(AppConfigService),
    modalController: inject(ModalController),
    injector: inject(Injector),
    i18nService: inject(I18nService),
    commentService: inject(CommentService),
    alertService: inject(AlertService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(TASK_I18N_KEYS),
    tasksResource: rxResource({
      params: resourceParams(() => ({
        calendarName: store.calendarName(),
        personKey: store.appStore.currentUser()?.personKey,
        tenantId: store.appStore.tenantId(),
        archived: store.showArchived(),
        groupChatMode: store.appStore.getGroup(store.calendarName())?.chatMode,  // not the whole doc: any field change would re-run
        groupsLoaded: !!store.appStore.currentUser() && !store.appStore.groupsResource.isLoading(),
      })),
      stream: ({ params }) => {
        if (!params.calendarName || !params.tenantId) return of([]);
        const isProjectList = params.calendarName.startsWith('project.');
        const kind = params.calendarName === 'all' ? 'all' : params.calendarName === 'my' ? 'my' : isProjectList ? 'parent' : 'shared';
        // spec 1.75: a closed group's tasks are refused on the direct query; fetch them via the callable
        const source = getTaskListSource(kind, params.calendarName,
          params.groupChatMode ? { chatMode: params.groupChatMode } : undefined, params.groupsLoaded);
        if (source === 'wait') return of([]);
        if (source === 'callable') {
          return store.taskService.listClosedGroupTasks(params.calendarName, params.tenantId, params.archived);
        }
        const queries = buildTaskListQueries({
          kind, tenantId: params.tenantId, personKey: params.personKey,
          shareKey: kind === 'shared' ? params.calendarName : undefined,
          parentKey: kind === 'parent' ? params.calendarName : undefined,
          archived: params.archived, openOnly: kind === 'my',
        });
        return store.taskService.listByQueries(queries);
      }
    }),
    // archived projects included: a task may still point at one, and the picker must show its name
    projectsResource: rxResource({
      stream: () => store.projectService.listAll(),
    }),
    taskResource: rxResource({
      params: () => ({
        taskKey: store.taskKey(),
        currentUser: store.appStore.currentUser()
      }),
      stream: ({params}) => {
        if (!params.taskKey) return of(undefined);
        return store.taskService.read(params.taskKey).pipe(
          debugItemLoaded('TaskStore.task', params.currentUser)
        );
      }
    }),
  })),

 withComputed((state) => ({
    tasks: computed(() => {
      const tasks = state.tasksResource.value() ?? [];
      const maxItems = state.maxItems();
      return state.calendarName() === 'my' && maxItems !== undefined ? tasks.slice(0, maxItems) : tasks;
    })
 })),

 withComputed((state) => ({
    tasksCount: computed(() => state.tasks().length),
    filteredTasks: computed(() => 
      state.tasks().filter((task: TaskModel) => 
        nameMatches(task.index, state.searchTerm()) &&
        chipMatches(task.tags, state.selectedTag()) &&
        nameMatches(task.state, state.selectedState()) &&
        nameMatches(task.priority, state.selectedPriority())
      ) ?? [],
    ),

    // task
    task: computed(() => state.taskResource.value()),
    projects: computed(() => state.projectsResource.value() ?? []),

    // other
    isLoading: computed(() => state.tasksResource.isLoading() || state.taskResource.isLoading()),
    currentUser: computed(() => state.appStore.currentUser()),
    tenantId: computed(() => state.appStore.tenantId()),
    tags: computed(() => state.appStore.getTags('task')),
    states: computed(() => state.appStore.getCategory('task_state')),
    priorities: computed(() => state.appStore.getCategory('priority')),
    importances: computed(() => state.appStore.getCategory('importance')),
  })),

  withComputed((state) => ({
    // board: one column per task_state category item, cards ordered by rank (spec D6)
    boardColumns: computed<TaskBoardColumn[]>(() =>
      groupTasksByState(state.filteredTasks(), state.states())
    ),
  })),

  withMethods((store) => ({
     reset() {
      patchState(store, initialState);
    },
    reload() {
      store.tasksResource.reload();
      store.taskResource.reload();
    },

    toggleShowArchived() {
      patchState(store, { showArchived: !store.showArchived() });
    },

    /******************************** setters (filter) ******************************************* */
    setCalendarName(calendarName: string) {
      patchState(store, { calendarName });
    },

    setMaxItems(maxItems?: number): void {
      patchState(store, { maxItems });
    },

    setSearchTerm(searchTerm: string) {
      patchState(store, { searchTerm });
    },

    setSelectedTag(selectedTag: string) {
      patchState(store, { selectedTag });
    },

    setSelectedState(selectedState: string) {
      patchState(store, { selectedState });
    },

    setSelectedPriority(selectedPriority: string) {
      patchState(store, { selectedPriority });
    },

    setGroupAdmin(groupAdmin: boolean) {
      patchState(store, { groupAdmin });
    },

    /******************************* actions *************************************** */
    /******************************* permissions *************************************** */
    // The rules live in @okr/project-task-util (shared with the dashboard section); the store only
    // supplies the current user and the group scope. Both the list and the board need them.
    canCreateTask(): boolean {
      return canCreateTask(store.currentUser(), store.groupAdmin());
    },

    canChangeTask(task?: TaskModel): boolean {
      return canChangeTask(task, store.currentUser());
    },

    canDeleteTask(task?: TaskModel): boolean {
      return canDeleteTask(task, store.currentUser());
    },

    canDelegateTask(task?: TaskModel): boolean {
      return canDelegateTask(task, store.currentUser());
    },

    /**
     * Move a card on the Kanban board: into a new column (state) and/or to a new position within
     * a column (rank). This is a single document write (spec D7) — the fractional rank means we
     * never renumber the siblings.
     *
     * Two exceptions to "single write":
     * - the target column may still be unranked (no task has ever been dragged there). Then we
     *   first freeze its current dueDate order into ranks — the spec's backfill, done lazily.
     * - the done ⇄ completionDate invariant (spec §6.2) is enforced here, on the same write.
     */
    async moveTask(move: TaskMove, readOnly = true): Promise<void> {
      if (readOnly || move.task.isArchived) return;
      const { task, targetState, targetIndex, columnTasks } = move;

      // lazily backfill the target column if any neighbour lacks a rank (see board.util)
      const backfilled = assignMissingRanks(columnTasks);
      if (backfilled.length > 0) {
        await store.taskService.saveRanks(backfilled);
      }

      const previous = targetIndex > 0 ? columnTasks[targetIndex - 1] : undefined;
      const next = targetIndex < columnTasks.length ? columnTasks[targetIndex] : undefined;
      task.rank = rankBetween(previous?.rank ?? '', next?.rank ?? '');
      task.state = targetState;

      // invariant: state === 'done' <=> completionDate is set
      if (targetState === 'done') {
        if (task.completionDate.length === 0) task.completionDate = getTodayStr();
      } else {
        task.completionDate = '';
      }

      await store.taskService.saveBoardPosition(task, store.currentUser());
      // searchData() is an rxfire real-time stream, so the write comes back on its own — except
      // for a closed group's fetched list (spec 1.75)
      this.reloadIfFetched();
    },

    async export(type: string): Promise<void> {
      console.log(`TaskListStore.export(${type}) ist not yet implemented`);
    },

    async add(): Promise<void> {
      if (!this.canCreateTask()) return;
      const currentUser = store.currentUser();
      if (!currentUser?.personKey) return;
      // the cached person carries the gender for the avatar; fall back to the user's own name
      // rather than silently doing nothing while the person list is still loading
      const person = store.appStore.getPerson(currentUser.personKey);
      const author = person ? getAvatarInfo(person, 'person') : getAvatarInfoForCurrentUser(currentUser);
      if (!author) return;
      const task = new TaskModel(store.tenantId());
      task.author = author;
      task.assignee = author; // by default, the task is self-assigned, user can change this in the edit modal
      task.shareKey = getDefaultShareKey(store.calendarName());
      task.parentKey = getDefaultParentKey(store.calendarName());
      await this.edit(task, false);
    },

    async edit(task: TaskModel, readOnly = true): Promise<void> {
      // a treasurer works an expense's review task on the expense itself (dynamic: keeps the
      // expense feature out of this bundle); false = not editable here, open the task as before
      if (opensExpense(task, store.currentUser())) {
        const { openExpenseOfTask } = await import('@okr/finance-expense-feature');
        if (await openExpenseOfTask(store.injector, getTaskExpenseKey(task))) return;
      }
      const { TaskEditModal } = await import('./task-edit.modal');
      const modal = await store.modalController.create({
        component: TaskEditModal,
        componentProps: {
          task,
          currentUser: store.currentUser(),
          tagModel: 'task',
          tenantId: store.tenantId(),
          states: store.states(),
          priorities: store.priorities(),
          importances: store.importances(),
          projects: store.projects(),
          readOnly
        }
      });
      modal.present();
      const { data, role } = await modal.onDidDismiss();
      // delegated from inside the modal (its own store wrote it): only a fetched list needs a reload
      if (role === 'delegated') { this.reloadIfFetched(); return; }
      // defence in depth (spec §10): an archived task is read-only besides restore — the
      // ActionSheet only ever opens it with readOnly=true, but refuse the write here too.
      if (role === 'confirm' && data && !readOnly && !data.isArchived) {
        if (isTask(data, store.tenantId())) {
          if ((data.okey ?? '').length === 0) {
            await store.taskService.create(data, store.currentUser());
          } else {
            await store.taskService.update(data, store.currentUser());
          }
          // the lists are rxfire real-time streams, except a closed group's fetched list (spec 1.75)
          this.reloadIfFetched();
        }
      }
    },

    /**
     * Open the admin-only task-settings modal (spec 1.72 §8.2/§9) — the menu row already gates on
     * `roleNeeded: 'admin'`, so this is a defence-in-depth check, same shape as `canCreateTask`.
     * The `AppConfig` field is coalesced here (`?? 30`) because a legacy config doc
     * predates them (Firestore reads skip model defaults — see the class doc on `AppConfig`).
     */
    async editSettings(): Promise<void> {
      if (!hasRole('admin', store.currentUser())) return;
      const config = store.appStore.appConfig();
      const settings: TaskSettings = {
        taskArchiveDays: config.taskArchiveDays ?? 30,
      };

      const { TaskSettingsModal } = await import('@okr/project-task-ui');
      const modal = await store.modalController.create({
        component: TaskSettingsModal,
        componentProps: { settings }
      });
      modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role === 'confirm' && data) {
        await store.appConfigService.setTaskSettings(store.tenantId(), data as TaskSettings);
      }
    },

    /**
     * A closed group's list is fetched through the listGroupTasks callable, not streamed (spec 1.75),
     * so it does not see the caller's own writes — reload it after each one. A no-op for streams.
     */
    reloadIfFetched(): void {
      if (isClosedGroup(store.appStore.getGroup(store.calendarName()))) store.tasksResource.reload();
    },

    /** @returns true when the task was created */
    async quickEntry(task: TaskModel): Promise<boolean> {
      if (!this.canCreateTask()) return false;
      // without this, a task typed into a group's quick entry never showed in that group's list
      if (!task.shareKey) task.shareKey = getDefaultShareKey(store.calendarName());
      if (!task.parentKey) task.parentKey = getDefaultParentKey(store.calendarName());
      const key = await store.taskService.create(task, store.currentUser());
      this.reloadIfFetched();
      return !!key;
    },

    /**
     * «Aufgabe delegieren»: ask for the new responsible person and a note, then reassign the task.
     * The `notify` handler of `onTaskDocWritten` pushes the note to the new assignee; the note is
     * also kept as a comment on the task, so the hand-over stays visible in its history.
     * @returns true when the task was delegated (the edit modal then closes: its copy is stale)
     */
    async delegate(task?: TaskModel): Promise<boolean> {
      if (!task || !this.canDelegateTask(task)) return false;
      const currentUser = store.currentUser();
      if (!currentUser?.personKey) return false;
      const person = store.appStore.getPerson(currentUser.personKey);
      const by = person ? getAvatarInfo(person, 'person') : getAvatarInfoForCurrentUser(currentUser);
      if (!by) return false;

      const { TaskDelegateModal } = await import('@okr/project-task-ui');
      const modal = await store.modalController.create({
        component: TaskDelegateModal,
        componentProps: {
          task,
          defaultNote: store.i18n.delegate_note_default(),
          selectPerson: () => this.selectPerson(),
        }
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<TaskDelegateFormModel>();
      if (role !== 'confirm' || !data?.assignee) return false;

      const patch = getDelegationPatch(data.assignee, by, data.note, getTodayStr(DateFormat.StoreDateTime));
      try {
        await store.taskService.delegate(task, patch, currentUser);
      } catch (error) {
        warn('TaskStore.delegate: ' + error);
        await store.alertService.showToast(store.i18n.delegate_error());
        return false;
      }
      if (patch.delegation?.note) {
        await store.commentService.create(`${TaskModelName}.${task.okey}`, patch.delegation.note, currentUser);
      }
      await store.alertService.showToast(store.i18n.delegate_conf());
      this.reloadIfFetched();
      return true;
    },

    /** Archive a task (soft delete). Gated here, not only in the ActionSheet. */
    async delete(task?: TaskModel): Promise<void> {
      if (!task || task.isArchived || !this.canDeleteTask(task)) return;
      await store.taskService.delete(task, store.currentUser());
      this.reloadIfFetched();
    },

    /** Restore an archived task (spec §10). Same permission as delete/archive. Gated here, not only in the ActionSheet. */
    async restore(task?: TaskModel): Promise<void> {
      if (!task || !this.canDeleteTask(task)) return;
      await store.taskService.restore(task, store.currentUser());
      this.reloadIfFetched();
    },

    /** Toggle completion: open → done today, done → planned. Never mutates the streamed task. */
    async toggleCompleted(task: TaskModel): Promise<void> {
      // archived tasks are read-only besides restore (spec §10) — the checkbox is not clickable
      // while showing archived tasks, but refuse the write here too (defence in depth).
      if (task.isArchived || !this.canChangeTask(task)) return;
      await store.taskService.saveCompletion(task, getCompletionPatch(task, getTodayStr()), store.currentUser());
      this.reloadIfFetched();
    },

    async selectPerson(): Promise<PersonModel | undefined> {
      const modal = await store.modalController.create({
        component: PersonSelectModal,
        cssClass: ['modal-narrow', 'modal-fixed-height'],
        componentProps: {
          selectedTag: '',
          currentUser: store.currentUser()
        }
      });
      modal.present();
      const { data: result, role } = await modal.onWillDismiss<PersonSelectResult>();
      const data = result?.kind === 'predefined' ? result.person : undefined;
      if (role === 'confirm' && data) {
        if (isPerson(data, store.tenantId())) {
          return data;
        }
      }
      return undefined;
    },

    async selectGroup(): Promise<GroupModel | undefined> {
      const modal = await store.modalController.create({
        component: GroupSelectModal,
        cssClass: ['modal-narrow', 'modal-fixed-height'],
        componentProps: {
          selectedTag: '',
          currentUser: store.currentUser()
        }
      });
      modal.present();
      const { data, role } = await modal.onWillDismiss<GroupModel>();
      return role === 'confirm' && data ? data : undefined;
    },

    getTitleLabel(readOnly: boolean, key?: string): string {
        if (readOnly) {
          return store.i18n.view();
        }
        if (key && key.length > 0) {
          return store.i18n.update();
        } else {
          return store.i18n.create();
        }
      }
  })),
);
