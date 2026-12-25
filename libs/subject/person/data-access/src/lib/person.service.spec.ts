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
import { AddressModel } from '@okr/shared-models';

import { PersonService } from './person.service';

// the published example number and an invented one
const [A, B] = ['7569217076985', '7561234567897'];

const firestore = {
  getDataOnce: vi.fn(), getDataFromServerStrict: vi.fn(), createModel: vi.fn(), updateModel: vi.fn(), deleteObject: vi.fn(),
};
const i18nService = {
  translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => k])),
};

function makeService(): PersonService {
  vi.mocked(inject).mockImplementation(((token: unknown) => {
    if (token === ENV) return { tenantId: 'scs', firebase: {} };
    if (token === FirestoreService) return firestore;
    if (token === ActivityService) return { log: vi.fn(async () => undefined) };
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
    expect(firestore.deleteObject).toHaveBeenCalledWith('addresses', 'a1');
  });

  it('answers true without a write when the vault holds the value already', async () => {
    firestore.getDataFromServerStrict.mockResolvedValueOnce(stored(A)).mockResolvedValueOnce([]);
    const service = makeService();
    await expect(service.saveSensitiveChannel('p1', 'ssn', A)).resolves.toBe(true);
    await expect(service.saveSensitiveChannel('p1', 'ssn', '')).resolves.toBe(true);
    for (const write of [firestore.createModel, firestore.updateModel, firestore.deleteObject]) expect(write).not.toHaveBeenCalled();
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
  });

  it('leaves undefined channels alone and never rejects on a failed write', async () => {
    firestore.getDataOnce.mockResolvedValue([]);
    await expect(makeService().syncSensitiveChannels('p1', { dob: '19700101' })).resolves.toBeUndefined();
    expect(firestore.getDataOnce).toHaveBeenCalledTimes(1);
    expect(firestore.createModel.mock.calls[0][1]).toMatchObject({ dob: '19700101' });
  });
});
