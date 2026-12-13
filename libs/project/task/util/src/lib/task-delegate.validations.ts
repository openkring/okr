import { enforce, staticSuite, test } from 'vest';

import { DESCRIPTION_LENGTH } from '@okr/shared-constants';
import { AvatarInfo, TaskDelegation, TaskModel, UserModel } from '@okr/shared-models';
import { stringValidations } from '@okr/shared-util-core';

import { canChangeTask, isTaskCompleted } from './task-permission.util';

const PFX = '@project/task/feature.';

/** Form model of «Aufgabe delegieren»: the new responsible person and a short note for them. */
export interface TaskDelegateFormModel {
  assignee: AvatarInfo | undefined;
  note: string;
}

export function newTaskDelegateFormModel(note = ''): TaskDelegateFormModel {
  return { assignee: undefined, note };
}

/**
 * The new assignee is mandatory and must differ from the current one; the note is optional prose.
 * `currentAssigneeKey` is passed in by the form through a closure (validateVestTree passes the model only).
 */
export const taskDelegateValidations = staticSuite((model: TaskDelegateFormModel, currentAssigneeKey = '') => {
  test('assignee', PFX + 'delegate.validation.assigneeRequired', () => {
    enforce(model.assignee?.key ?? '').isNotBlank();
  });
  test('assignee', PFX + 'delegate.validation.sameAssignee', () => {
    const key = model.assignee?.key ?? '';
    enforce(key.length === 0 || key !== currentAssigneeKey).isTruthy();
  });
  stringValidations('note', model.note, DESCRIPTION_LENGTH);
});

/**
 * May the current user delegate this task? Whoever may change it (author, assignee, staff) — but
 * only an open task: a completed or archived one has nothing left to hand over.
 */
export function canDelegateTask(task: TaskModel | undefined, currentUser: UserModel | undefined): boolean {
  if (!task || (task.okey ?? '').length === 0 || task.isArchived || isTaskCompleted(task)) return false;
  return canChangeTask(task, currentUser);
}

/**
 * The fields a delegation writes: the new assignee and the delegation record the task trigger
 * reads to push the note (a fresh `at` per delegation, see TaskDelegation).
 */
export function getDelegationPatch(assignee: AvatarInfo, by: AvatarInfo, note: string, at: string): Pick<TaskModel, 'assignee' | 'delegation'> {
  const delegation: TaskDelegation = { by, note: note.trim(), at };
  return { assignee, delegation };
}
