import { describe, expect, it } from 'vitest';
import { AvatarInfo, TaskModel, UserModel } from '@okr/shared-models';

import { canDelegateTask, getDelegationPatch, newTaskDelegateFormModel, taskDelegateValidations } from './task-delegate.validations';

const avatar = (key: string): AvatarInfo => ({ key, name1: 'A', name2: 'B', modelType: 'person', type: '', subType: '', label: '' });

function user(personKey: string, roles: Record<string, boolean> = { registered: true }): UserModel {
  const u = new UserModel('test');
  u.personKey = personKey;
  u.roles = roles as UserModel['roles'];
  return u;
}

function task(authorKey: string, assigneeKey: string, overrides: Partial<TaskModel> = {}): TaskModel {
  const t = new TaskModel('test');
  t.okey = 't1';
  t.author = avatar(authorKey);
  t.assignee = avatar(assigneeKey);
  return Object.assign(t, overrides);
}

describe('taskDelegateValidations', () => {
  it('requires a new assignee', () => {
    const result = taskDelegateValidations(newTaskDelegateFormModel('note'), 'p1');
    expect(result.getErrors('assignee').length).toBe(1);
  });

  it('rejects the current assignee', () => {
    const result = taskDelegateValidations({ assignee: avatar('p1'), note: '' }, 'p1');
    expect(result.isValid()).toBe(false);
  });

  it('accepts another person with or without a note', () => {
    expect(taskDelegateValidations({ assignee: avatar('p2'), note: '' }, 'p1').isValid()).toBe(true);
    expect(taskDelegateValidations({ assignee: avatar('p2'), note: 'Bitte übernehmen' }, 'p1').isValid()).toBe(true);
  });
});

describe('canDelegateTask', () => {
  it('allows the assignee of an open task', () => expect(canDelegateTask(task('p2', 'p1'), user('p1'))).toBe(true));
  it('allows the author', () => expect(canDelegateTask(task('p1', 'p2'), user('p1'))).toBe(true));
  it('denies an unrelated member', () => expect(canDelegateTask(task('p2', 'p3'), user('p1'))).toBe(false));
  it('denies a completed task', () => expect(canDelegateTask(task('p1', 'p1', { completionDate: '20261201' }), user('p1'))).toBe(false));
  it('denies an archived task', () => expect(canDelegateTask(task('p1', 'p1', { isArchived: true }), user('p1'))).toBe(false));
  it('denies an unsaved task', () => expect(canDelegateTask(task('p1', 'p1', { okey: '' }), user('p1'))).toBe(false));
});

describe('getDelegationPatch', () => {
  it('sets the assignee and a trimmed delegation record', () => {
    const patch = getDelegationPatch(avatar('p2'), avatar('p1'), '  hallo ', '20261213120000');
    expect(patch.assignee?.key).toBe('p2');
    expect(patch.delegation).toEqual({ by: avatar('p1'), note: 'hallo', at: '20261213120000' });
  });
});
