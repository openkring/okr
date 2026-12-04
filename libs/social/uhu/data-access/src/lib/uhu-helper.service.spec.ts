import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});

import { inject } from '@angular/core';
import { of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuHelperModel } from '@okr/shared-models';

import { UhuHelperService } from './uhu-helper.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn<R> = (...args: any[]) => R;
const firestore = {
  createObject: vi.fn<AnyFn<Promise<string>>>(async (_c, key) => key),
  updateObject: vi.fn<AnyFn<Promise<string>>>(async (_c, key) => key),
  updateFields: vi.fn<AnyFn<Promise<string>>>(async () => 'k'),
  readModel: vi.fn<AnyFn<unknown>>(() => of(undefined)),
  readObjectStrict: vi.fn<AnyFn<Promise<unknown>>>(async () => null),
  searchData: vi.fn<AnyFn<unknown>>(() => of([])),
};

function helper(level: '1ls' | '2ls', tenants: string[]): UhuHelperModel {
  return Object.assign(new UhuHelperModel(), { level, personKey: 'p1', tenants, thanksCount: 5, ratingCount: 2, ratingSum: 9 });
}

describe('UhuHelperService.save', () => {
  let service: UhuHelperService;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(inject).mockImplementation(((token: unknown) => (token === FirestoreService ? firestore : undefined)) as typeof inject);
    service = new UhuHelperService();
  });

  it('writes a 2LS profile under scs.p1 with tenants [scs]', async () => {
    await service.save(helper('2ls', ['scs']), undefined);
    const [collection, key, data] = firestore.createObject.mock.calls[0];
    expect(collection).toBe('uhu-helpers');
    expect(key).toBe('scs.p1');
    expect(data.tenants).toEqual(['scs']);
  });

  it('writes a 1LS profile under p1 with tenants [uhu]', async () => {
    await service.save(helper('1ls', []), undefined);
    const [, key, data] = firestore.createObject.mock.calls[0];
    expect(key).toBe('p1');
    expect(data.tenants).toEqual(['uhu']);
  });

  it('never sends the counters or okey', async () => {
    await service.save(helper('1ls', []), undefined);
    const data = firestore.createObject.mock.calls[0][2];
    expect(data).not.toHaveProperty('thanksCount');
    expect(data).not.toHaveProperty('ratingCount');
    expect(data).not.toHaveProperty('ratingSum');
    expect(data).not.toHaveProperty('okey');
  });

  it('never sends the operator-set partner mark, on create or update', async () => {
    const h = Object.assign(helper('1ls', []), { partnerKey: 'pa', partnerName: 'Partner AG' });
    await service.save(h, undefined);
    expect(firestore.createObject.mock.calls[0][2]).not.toHaveProperty('partnerKey');
    expect(firestore.createObject.mock.calls[0][2]).not.toHaveProperty('partnerName');
    firestore.readObjectStrict.mockResolvedValueOnce(helper('1ls', ['uhu']));
    await service.save(h, undefined);
    expect(firestore.updateObject.mock.calls[0][2]).not.toHaveProperty('partnerKey');
    expect(firestore.updateObject.mock.calls[0][2]).not.toHaveProperty('partnerName');
  });

  it('updates an existing profile instead of overwriting it, without counters', async () => {
    firestore.readObjectStrict.mockResolvedValueOnce(helper('1ls', ['uhu']));
    await service.save(helper('1ls', []), undefined);
    expect(firestore.createObject).not.toHaveBeenCalled();
    const [, key, data] = firestore.updateObject.mock.calls[0];
    expect(key).toBe('p1');
    expect(data).not.toHaveProperty('thanksCount');
    expect(data).not.toHaveProperty('ratingCount');
    expect(data).not.toHaveProperty('ratingSum');
  });

  it('creates only on a confirmed missing profile', async () => {
    firestore.readObjectStrict.mockResolvedValueOnce(null);
    await service.save(helper('1ls', []), undefined);
    expect(firestore.readObjectStrict).toHaveBeenCalledWith('uhu-helpers/p1');
    expect(firestore.createObject).toHaveBeenCalledTimes(1);
    expect(firestore.updateObject).not.toHaveBeenCalled();
  });

  it('aborts without any write when the read fails', async () => {
    firestore.readObjectStrict.mockRejectedValueOnce(new Error('offline'));
    await expect(service.save(helper('1ls', []), undefined)).rejects.toThrow('offline');
    expect(firestore.createObject).not.toHaveBeenCalled();
    expect(firestore.updateObject).not.toHaveBeenCalled();
  });

  it('stores no club on a 1LS profile without showClub (final review item 2)', async () => {
    const h = Object.assign(helper('1ls', []), { homeTenant: 'scs', homeTenantName: 'Seeclub', showClub: false });
    await service.save(h, { tenants: ['scs'] } as never, 'Seeclub');
    const data = firestore.createObject.mock.calls[0][2];
    expect(data.homeTenant).toBe('');
    expect(data.homeTenantName).toBe('');
  });

  it('stores the own club on a 1LS profile with showClub', async () => {
    const h = Object.assign(helper('1ls', []), { showClub: true });
    await service.save(h, { tenants: ['scs'] } as never, 'Seeclub Stäfa');
    const data = firestore.createObject.mock.calls[0][2];
    expect(data.homeTenant).toBe('scs');
    expect(data.homeTenantName).toBe('Seeclub Stäfa');
  });

  it('names the app tenant, not the first tenant, for a multi-club person', async () => {
    const h = Object.assign(helper('1ls', []), { showClub: true });
    await service.save(h, { tenants: ['scs', 'kwa'] } as never, 'Kanu Wädenswil', 'kwa');
    const data = firestore.createObject.mock.calls[0][2];
    expect(data.homeTenant).toBe('kwa');
    expect(data.homeTenantName).toBe('Kanu Wädenswil');
  });

  it('clears the club on an update that turns showClub off', async () => {
    firestore.readObjectStrict.mockResolvedValueOnce(helper('1ls', ['uhu']));
    const h = Object.assign(helper('1ls', ['uhu']), { homeTenant: 'scs', homeTenantName: 'Seeclub', showClub: false });
    await service.save(h, { tenants: ['scs'] } as never, 'Seeclub');
    const data = firestore.updateObject.mock.calls[0][2];
    expect(data.homeTenant).toBe('');
    expect(data.homeTenantName).toBe('');
  });
});
