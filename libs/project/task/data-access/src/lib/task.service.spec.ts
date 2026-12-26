import { beforeEach, describe, expect, it, vi } from 'vitest';

const firestore = {
  getDataOnceStrict: vi.fn(),
  updateObjectStrict: vi.fn(),
  createModel: vi.fn(),
  updateModel: vi.fn(),
  deleteModel: vi.fn(),
  updateObject: vi.fn(),
};

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn(() => ({ translateAll: () => ({}), log: vi.fn() })) };
});
vi.mock('firebase/app', () => ({ getApp: vi.fn() }));
vi.mock('firebase/functions', () => ({ getFunctions: vi.fn(), httpsCallable: vi.fn() }));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));
vi.mock('@okr/activity-data-access', () => ({ ActivityService: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {} }));
vi.mock('@okr/project-task-util', () => ({ getRestorePatch: vi.fn(), getTaskIndex: vi.fn(), getTaskShareKey: vi.fn() }));
vi.mock('@okr/shared-util-core', () => ({ getArchiveInclusiveQuery: (t: string) => [{ key: 'tenants', operator: 'array-contains-any', value: [t] }] }));

import type { TaskModel } from '@okr/shared-models';

import { TaskService } from './task.service';

function makeService(): TaskService {
  const svc = new TaskService();
  (svc as unknown as { firestoreService: typeof firestore }).firestoreService = firestore;
  return svc;
}

describe('TaskService.detachParent', () => {
  beforeEach(() => vi.clearAllMocks());

  it('detaches every task of the parent and returns the count', async () => {
    firestore.getDataOnceStrict.mockResolvedValue([{ okey: 'a' }, { okey: 'b' }]);
    firestore.updateObjectStrict.mockResolvedValue(undefined);
    expect(await makeService().detachParent('project.p', 'scs')).toBe(2);
    expect(firestore.updateObjectStrict).toHaveBeenCalledWith('tasks', 'a', { parentKey: '' });
    expect(firestore.updateObjectStrict).toHaveBeenCalledWith('tasks', 'b', { parentKey: '' });
  });

  it('returns 0 for a project without tasks', async () => {
    firestore.getDataOnceStrict.mockResolvedValue([]);
    expect(await makeService().detachParent('project.p', 'scs')).toBe(0);
  });

  it('rejects when the read fails instead of reporting 0 tasks', async () => {
    firestore.getDataOnceStrict.mockRejectedValue(new Error('offline'));
    await expect(makeService().detachParent('project.p', 'scs')).rejects.toThrow('offline');
    expect(firestore.updateObjectStrict).not.toHaveBeenCalled();
  });

  it('rejects when any single update fails', async () => {
    firestore.getDataOnceStrict.mockResolvedValue([{ okey: 'a' }, { okey: 'b' }]);
    firestore.updateObjectStrict.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    await expect(makeService().detachParent('project.p', 'scs')).rejects.toThrow('1 of 2');
  });
});

describe('TaskService.listByParentStrict', () => {
  beforeEach(() => vi.clearAllMocks());

  it('answers the tasks of the parent sorted by dueDate', async () => {
    firestore.getDataOnceStrict.mockResolvedValue([{ okey: 'b', dueDate: '20261102' }, { okey: 'a', dueDate: '20261101' }]);
    const tasks = await makeService().listByParentStrict('project.p', 'scs');
    expect(tasks.map(t => t.okey)).toEqual(['a', 'b']);
    expect(firestore.getDataOnceStrict).toHaveBeenCalledWith('tasks', expect.arrayContaining([{ key: 'parentKey', operator: '==', value: 'project.p' }]));
  });

  it('answers an empty list for a parent without tasks', async () => {
    firestore.getDataOnceStrict.mockResolvedValue([]);
    expect(await makeService().listByParentStrict('project.p', 'scs')).toEqual([]);
  });

  it('rejects when the server read fails', async () => {
    firestore.getDataOnceStrict.mockRejectedValue(new Error('offline'));
    await expect(makeService().listByParentStrict('project.p', 'scs')).rejects.toThrow('offline');
  });

  it('answers an empty list without parent or tenant, no read', async () => {
    expect(await makeService().listByParentStrict('', 'scs')).toEqual([]);
    expect(firestore.getDataOnceStrict).not.toHaveBeenCalled();
  });
});

describe('TaskService activity log', () => {
  const task = { okey: 't1', name: 'T', state: 'open' } as TaskModel;
  const label = () => 'x';

  function makeLoggedService() {
    const log = vi.fn();
    const service = makeService();
    Object.assign(service, {
      activityService: { log },
      i18n: { create_conf: label, create_error: label, update_conf: label, update_error: label, delete_conf: label, delete_error: label },
    });
    return { service, log };
  }

  it.each([
    ['create', 'create', firestore.createModel],
    ['update', 'update', firestore.updateModel],
    ['delete', 'delete', firestore.deleteModel],
    ['saveBoardPosition', 'update', firestore.updateObject],
    ['restore', 'update', firestore.updateObject],
  ] as const)('%s() is logged only when it was written', async (method, action, write) => {
    const { service, log } = makeLoggedService();
    write.mockReset().mockResolvedValueOnce(undefined).mockResolvedValueOnce('t1');
    await service[method](task, undefined);
    expect(log).not.toHaveBeenCalled();
    await service[method](task, undefined);
    expect(log).toHaveBeenCalledExactlyOnceWith('task', action, undefined, expect.stringContaining('t1: T/'));
  });

  it('saveCompletion() is logged only when it was written', async () => {
    const { service, log } = makeLoggedService();
    firestore.updateObject.mockReset().mockResolvedValueOnce(undefined).mockResolvedValueOnce('t1');
    await service.saveCompletion(task, { state: 'done', completionDate: '20261226' });
    expect(log).not.toHaveBeenCalled();
    await service.saveCompletion(task, { state: 'done', completionDate: '20261226' });
    expect(log).toHaveBeenCalledExactlyOnceWith('task', 'update', undefined, 't1: T/done');
  });
});
