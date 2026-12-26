import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});
const sendEmail = vi.hoisted(() => vi.fn(async (_data: unknown) => ({ data: undefined })));
vi.mock('firebase/functions', () => ({ getFunctions: vi.fn(), httpsCallable: vi.fn(() => sendEmail) }));
vi.mock('@okr/shared-config', async (importOriginal) => ({
  ...await importOriginal<typeof import('@okr/shared-config')>(), activeFirebaseApp: vi.fn(),
}));
vi.mock('@okr/shared-util-angular', async (importOriginal) => ({
  ...await importOriginal<typeof import('@okr/shared-util-angular')>(), showToast: vi.fn(async () => undefined),
}));

import { inject } from '@angular/core';

import { ActivityService } from '@okr/activity-data-access';
import { TaskService } from '@okr/project-task-data-access';
import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { ApplicationModel, TaskModel } from '@okr/shared-models';
import { showToast } from '@okr/shared-util-angular';

import { ApplicationService } from './application.service';

const firestore = { updateModel: vi.fn<(...args: unknown[]) => Promise<string | undefined>>() };
const activity = { log: vi.fn(async () => undefined) };
const tasks = { read: vi.fn(() => of(new TaskModel('scs'))), update: vi.fn(async () => 't1') };
const i18nService = {
  translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => k])),
};

function makeService(): ApplicationService {
  vi.mocked(inject).mockImplementation(((token: unknown) => {
    if (token === ENV) return { tenantId: 'scs' };
    if (token === FirestoreService) return firestore;
    if (token === ActivityService) return activity;
    if (token === TaskService) return tasks;
    if (token === I18nService) return i18nService;
    return {};
  }) as typeof inject);
  return new ApplicationService();
}

function openApplication(): ApplicationModel {
  return Object.assign(new ApplicationModel('scs'), {
    okey: 'a1', state: 'open', firstName: 'Anna', lastName: 'Alder', email: 'a@b.ch', taskKey: 't1',
  });
}

describe.each([
  ['abort', 'closed.aborted', 'abort_conf', 1],
  ['decline', 'closed.declined', 'decline_conf', 0],
] as const)('ApplicationService.%s', (method, state, confirmation, mails) => {
  beforeEach(() => {
    vi.clearAllMocks();
    firestore.updateModel.mockReset().mockResolvedValue('a1');
  });

  it('confirms, closes the task and logs once the application is saved', async () => {
    const application = openApplication();
    await makeService()[method](application, 'reason');
    expect(application).toMatchObject({ state, closeReason: 'reason' });
    expect(tasks.update).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith({}, confirmation);
    await vi.waitFor(() => expect(sendEmail).toHaveBeenCalledTimes(mails));
    expect(activity.log).toHaveBeenCalledWith('application', method, undefined, expect.stringContaining(state));
  });

  it('does nothing more when the save failed, and the application stays open for a retry', async () => {
    firestore.updateModel.mockResolvedValue(undefined);
    const application = openApplication();
    const before = { ...application };
    await makeService()[method](application, 'reason');
    await new Promise((resolve) => setTimeout(resolve));
    expect(tasks.update).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(activity.log).not.toHaveBeenCalled();
    expect(application).toMatchObject({ state: 'open', closedAt: before.closedAt, closeReason: before.closeReason });
  });
});
