import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FieldPath } from 'firebase/firestore';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});

import { inject } from '@angular/core';

import { ActivityService } from '@okr/activity-data-access';
import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { DeliveryChannel, UserCollection, UserModel } from '@okr/shared-models';

import { UserService } from './user.service';

const [C, E] = [DeliveryChannel.Chat, DeliveryChannel.Email];
const firestore = {
  updateFieldPaths: vi.fn<FirestoreService['updateFieldPaths']>(),
  createModel: vi.fn<(...args: unknown[]) => Promise<string | undefined>>(),
  updateModel: vi.fn<(...args: unknown[]) => Promise<string | undefined>>(),
  deleteModel: vi.fn<(collection: string, model: UserModel, ...rest: unknown[]) => Promise<string | undefined>>(),
};
const activity = { log: vi.fn(async () => undefined) };
const i18nService = {
  translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => k])),
};

function makeService(): UserService {
  vi.mocked(inject).mockImplementation(((token: unknown) => {
    if (token === ENV) return { tenantId: 'scs' };
    if (token === FirestoreService) return firestore;
    if (token === ActivityService) return activity;
    if (token === I18nService) return i18nService;
    throw new Error('unexpected inject');
  }) as typeof inject);
  return new UserService();
}

describe('UserService.saveNotifications', () => {
  const currentUser = Object.assign(new UserModel('scs'), { okey: 'admin1' });

  beforeEach(() => {
    firestore.updateFieldPaths.mockReset().mockResolvedValue('u1');
    activity.log.mockClear();
  });

  it('writes only the path of the changed source, an empty list included', async () => {
    const saved = await makeService().saveNotifications('u1', { news: [E, C], task: [C] }, { news: [C, E], task: [] }, currentUser);
    expect(saved).toBe(true);
    expect(firestore.updateFieldPaths).toHaveBeenCalledTimes(1);
    const [collection, key, pairs, errorMessage] = firestore.updateFieldPaths.mock.calls[0];
    expect([collection, key, errorMessage]).toEqual([UserCollection, 'u1', 'update_error']);
    expect(pairs).toHaveLength(1);
    expect((pairs[0][0] as FieldPath).isEqual(new FieldPath('notifications', 'task'))).toBe(true);
    expect(pairs[0][1]).toEqual([]);
    expect(activity.log).toHaveBeenCalledWith('user', 'update', currentUser, 'u1: notifications: task');
  });

  it('writes nothing without a difference', async () => {
    await expect(makeService().saveNotifications('u1', { news: [E, C] }, { news: [C, E] })).resolves.toBe(true);
    expect(firestore.updateFieldPaths).not.toHaveBeenCalled();
    expect(activity.log).not.toHaveBeenCalled();
  });

  it('answers false when the write failed, and logs no activity', async () => {
    firestore.updateFieldPaths.mockResolvedValue(undefined);
    await expect(makeService().saveNotifications('u1', { task: [C] }, { task: [] })).resolves.toBe(false);
    expect(activity.log).not.toHaveBeenCalled();
  });
});

describe('UserService.delete', () => {
  beforeEach(() => {
    firestore.deleteModel.mockReset().mockResolvedValue('u1');
    activity.log.mockClear();
  });

  it('archives without the notification settings, so a stale copy cannot undo a newer choice', async () => {
    const currentUser = Object.assign(new UserModel('scs'), { okey: 'admin1' });
    const user = Object.assign(new UserModel('scs'), {
      okey: 'u1', loginEmail: 'a@b.ch', firstName: 'Anna', lastName: 'Alder', notifications: { news: [E] },
    });
    await expect(makeService().delete(user, currentUser)).resolves.toBeUndefined();
    expect(firestore.deleteModel).toHaveBeenCalledTimes(1);
    const [collection, model, ...rest] = firestore.deleteModel.mock.calls[0];
    expect(collection).toBe(UserCollection);
    expect(model).toMatchObject({ okey: 'u1', loginEmail: 'a@b.ch', tenants: ['scs'] });
    for (const field of ['notifications', 'newsDelivery', 'invoiceDelivery']) expect(model).not.toHaveProperty(field);
    expect(rest).toEqual(['delete_conf', 'delete_error', currentUser]);
    expect(activity.log).toHaveBeenCalledWith('user', 'delete', currentUser, 'u1: a@b.ch: Anna Alder');
  });
});

describe('UserService activity log', () => {
  it.each([
    ['create', firestore.createModel],
    ['update', firestore.updateModel],
    ['delete', firestore.deleteModel],
  ] as const)('logs a %s only when it was written', async (action, write) => {
    const user = Object.assign(new UserModel('scs'), { okey: 'u1', loginEmail: 'a@b.ch' });
    activity.log.mockClear();
    write.mockReset().mockResolvedValueOnce(undefined).mockResolvedValueOnce('u1');
    await makeService()[action](user);
    expect(activity.log).not.toHaveBeenCalled();
    await makeService()[action](user);
    expect(activity.log).toHaveBeenCalledExactlyOnceWith('user', action, undefined, expect.any(String));
  });
});
