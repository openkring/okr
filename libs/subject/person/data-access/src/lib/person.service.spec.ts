import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});
vi.mock('firebase/functions', () => ({ getFunctions: vi.fn(), httpsCallable: vi.fn() }));
vi.mock('@okr/shared-config', async (importOriginal) => ({
  ...await importOriginal<typeof import('@okr/shared-config')>(), activeFirebaseApp: vi.fn(),
}));

import { inject } from '@angular/core';

import { ActivityService } from '@okr/activity-data-access';
import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { AddressModel, PersonModel } from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';

import { PersonService } from './person.service';

// the published example number and an invented one
const [A, B] = ['7569217076985', '7561234567897'];

const firestore = {
  getDataOnce: vi.fn(), getDataFromServerStrict: vi.fn(), createModel: vi.fn(), updateModel: vi.fn(), deleteModel: vi.fn(), deleteObject: vi.fn(),
};
const activity = { log: vi.fn(async (..._args: unknown[]) => undefined) };
const alert = { showToast: vi.fn(async () => undefined) };
const i18nService = {
  translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => k])),
};

function makeService(): PersonService {
  vi.mocked(inject).mockImplementation(((token: unknown) => {
    if (token === ENV) return { tenantId: 'scs', firebase: {} };
    if (token === FirestoreService) return firestore;
    if (token === ActivityService) return activity;
    if (token === AlertService) return alert;
    if (token === I18nService) return i18nService;
    throw new Error('unexpected inject');
  }) as typeof inject);
  return new PersonService();
}

const stored = (ssn: string) => [Object.assign(new AddressModel('scs'), { okey: 'a1', addressChannel: 'ssn', ssn })];

describe('PersonService.saveSensitiveChannel', () => {
  beforeEach(() => {
    for (const mock of Object.values(firestore)) mock.mockReset();
  });

  it('creates, changes and erases, and answers true', async () => {
    firestore.createModel.mockResolvedValue('a1');
    firestore.updateModel.mockResolvedValue('a1');
    firestore.deleteObject.mockResolvedValue('a1');
    const service = makeService();
    firestore.getDataFromServerStrict.mockResolvedValueOnce([]);
    await expect(service.saveSensitiveChannel('p1', 'ssn', A)).resolves.toBe(true);
    firestore.getDataFromServerStrict.mockResolvedValueOnce(stored(A));
    await expect(service.saveSensitiveChannel('p1', 'ssn', B)).resolves.toBe(true);
    firestore.getDataFromServerStrict.mockResolvedValueOnce(stored(B));
    await expect(service.saveSensitiveChannel('p1', 'ssn', '')).resolves.toBe(true);
    expect(firestore.createModel.mock.calls[0][1]).toMatchObject({ ssn: A, parentKey: 'person.p1' });
    expect(firestore.updateModel.mock.calls[0][1]).toMatchObject({ okey: 'a1', ssn: B });
    expect(firestore.deleteObject).toHaveBeenCalledWith('addresses', 'a1', undefined, 'sensitive_error');
  });

  it('answers true without a write when the vault holds the value already', async () => {
    firestore.getDataFromServerStrict.mockResolvedValueOnce(stored(A)).mockResolvedValueOnce([]);
    const service = makeService();
    await expect(service.saveSensitiveChannel('p1', 'ssn', A)).resolves.toBe(true);
    await expect(service.saveSensitiveChannel('p1', 'ssn', '')).resolves.toBe(true);
    for (const write of [firestore.createModel, firestore.updateModel, firestore.deleteObject]) expect(write).not.toHaveBeenCalled();
  });

  it('logs an erased value only when it was really deleted', async () => {
    activity.log.mockClear();
    const service = makeService();
    firestore.getDataFromServerStrict.mockResolvedValue(stored(A));
    firestore.deleteObject.mockResolvedValueOnce(undefined).mockResolvedValueOnce('a1');
    await expect(service.saveSensitiveChannel('p1', 'ssn', '')).resolves.toBe(false);
    expect(activity.log).not.toHaveBeenCalled();
    await expect(service.saveSensitiveChannel('p1', 'ssn', '')).resolves.toBe(true);
    expect(activity.log.mock.calls.map((c) => c.slice(0, 2))).toEqual([['address', 'delete']]);
  });

  it('answers false when a write failed', async () => {
    const service = makeService();   // every write answers undefined
    firestore.getDataFromServerStrict.mockResolvedValue([]);
    await expect(service.saveSensitiveChannel('p1', 'ssn', A)).resolves.toBe(false);
    firestore.getDataFromServerStrict.mockImplementation(async () => stored(A));   // a new object per read: the service changes the first
    await expect(service.saveSensitiveChannel('p1', 'ssn', B)).resolves.toBe(false);
    await expect(service.saveSensitiveChannel('p1', 'ssn', '')).resolves.toBe(false);
  });

  it('answers true when only the history comment of the write failed', async () => {
    firestore.getDataFromServerStrict.mockResolvedValueOnce([]).mockResolvedValueOnce(stored(A));
    await expect(makeService().saveSensitiveChannel('p1', 'ssn', A)).resolves.toBe(true);
  });

  it('answers false when a failed write cannot be checked', async () => {
    firestore.getDataFromServerStrict.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline'));
    await expect(makeService().saveSensitiveChannel('p1', 'ssn', A)).resolves.toBe(false);
  });

  it('rejects when the vault cannot be read, instead of taking it for empty', async () => {
    firestore.getDataFromServerStrict.mockRejectedValue(new Error('offline'));
    await expect(makeService().saveSensitiveChannel('p1', 'ssn', '')).rejects.toThrow('offline');
    expect(firestore.createModel).not.toHaveBeenCalled();
  });
});

describe('PersonService.syncSensitiveChannels', () => {
  beforeEach(() => {
    for (const mock of Object.values(firestore)) mock.mockReset();
    alert.showToast.mockClear();
  });

  it('leaves undefined channels alone', async () => {
    firestore.getDataFromServerStrict.mockResolvedValue([]);
    firestore.createModel.mockResolvedValue('a1');
    await expect(makeService().syncSensitiveChannels('p1', { dob: '19700101' })).resolves.toBe(true);
    expect(firestore.getDataFromServerStrict).toHaveBeenCalledTimes(1);
    expect(firestore.createModel.mock.calls[0][1]).toMatchObject({ dob: '19700101' });
  });

  it('answers false and never rejects on a failed write', async () => {
    firestore.getDataFromServerStrict.mockResolvedValue([]);
    await expect(makeService().syncSensitiveChannels('p1', { dob: '19700101' })).resolves.toBe(false);
  });

  it('reports a vault it cannot read once, writes nothing there and tries the other channels', async () => {
    firestore.getDataFromServerStrict.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
    firestore.createModel.mockResolvedValue('a1');
    await expect(makeService().syncSensitiveChannels('p1', { ssn: '', dob: '19700101', dod: '20200101' })).resolves.toBe(false);
    expect(alert.showToast.mock.calls).toEqual([['sensitive_error']]);
    expect(firestore.createModel).toHaveBeenCalledTimes(1);
    expect(firestore.createModel.mock.calls[0][1]).toMatchObject({ dod: '20200101' });
  });
});

describe('PersonService.update', () => {
  beforeEach(() => {
    for (const mock of Object.values(firestore)) mock.mockReset();
  });
  const person = () => Object.assign(new PersonModel('scs'), { okey: 'p1', ssnId: '' });
  const personWrite = () => firestore.updateModel.mock.calls.find((c) => c[0] === 'persons');

  it('confirms when the vault was written', async () => {
    firestore.getDataFromServerStrict.mockResolvedValue(stored(A));
    firestore.deleteObject.mockResolvedValue('a1');
    firestore.updateModel.mockResolvedValue('p1');
    await expect(makeService().update(person())).resolves.toBe('p1');
    expect(firestore.deleteObject).toHaveBeenCalledWith('addresses', 'a1', undefined, 'sensitive_error');
    expect(personWrite()?.[3]).toBe('update_conf');
  });

  it('still saves the person, without a confirmation, when the vault was not written', async () => {
    firestore.getDataFromServerStrict.mockRejectedValue(new Error('offline'));
    firestore.updateModel.mockResolvedValue('p1');
    await expect(makeService().update(person())).resolves.toBe('p1');
    expect(personWrite()?.[1]).not.toHaveProperty('ssnId');
    expect(personWrite()?.[3]).toBeUndefined();
  });
});

describe('PersonService activity log', () => {
  beforeEach(() => {
    for (const mock of Object.values(firestore)) mock.mockReset();
    activity.log.mockClear();
  });
  const person = () => Object.assign(new PersonModel('scs'), { okey: 'p1', firstName: 'Anna', lastName: 'Muster' });

  it.each([
    ['create', firestore.createModel],
    ['update', firestore.updateModel],
    ['delete', firestore.deleteModel],
  ] as const)('logs a %s only when it was written', async (action, write) => {
    const service = makeService();
    write.mockResolvedValueOnce(undefined).mockResolvedValueOnce('p1');
    await service[action](person());
    expect(activity.log).not.toHaveBeenCalled();
    await service[action](person());
    expect(activity.log.mock.calls).toEqual([['person', action, undefined, 'p1: Anna Muster']]);
  });
});
