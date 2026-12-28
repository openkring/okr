import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, toArray } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nService } from '@okr/shared-i18n';
import { AppConfigCollection } from '@okr/shared-models';

import { AppConfigService } from './app-config.service';
import { FirestoreService } from './firestore.service';

describe('AppConfigService.patch', () => {
  const updateObject = vi.fn(async (..._args: unknown[]) => _args[1] as string | undefined);
  let service: AppConfigService;

  beforeEach(() => {
    updateObject.mockClear();
    updateObject.mockImplementation(async (..._args: unknown[]) => _args[1] as string);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: FirestoreService, useValue: { updateObject } },
        { provide: I18nService, useValue: { translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => `t:${k}`])) } },
      ],
    });
    service = TestBed.inject(AppConfigService);
  });

  it('writes exactly the given fields, merged, with the update toast', async () => {
    const result = await service.patch('t1', { appName: 'Neu', showEmail: 'admin' });
    expect(result).toBe('t1');
    expect(updateObject).toHaveBeenCalledTimes(1);
    expect(updateObject).toHaveBeenCalledWith(AppConfigCollection, 't1', { appName: 'Neu', showEmail: 'admin' }, false, 't:update_conf');
  });

  it('never writes enabledFeatures', async () => {
    await service.patch('t1', { appName: 'Neu', enabledFeatures: ['core'] });
    expect(updateObject.mock.calls[0][2]).toEqual({ appName: 'Neu' });
  });

  it('does not call the database for nothing to write', async () => {
    expect(await service.patch('t1', {})).toBeUndefined();
    expect(await service.patch('t1', { enabledFeatures: ['core'] })).toBeUndefined();
    expect(await service.patch('t1', { appName: undefined })).toBeUndefined();
    expect(updateObject).not.toHaveBeenCalled();
  });

  it('reports a failed write as undefined', async () => {
    updateObject.mockResolvedValue(undefined);
    expect(await service.patch('t1', { appName: 'x' })).toBeUndefined();
  });
});

describe('AppConfigService.readListedTenantIds', () => {
  it('lists the ids of the tenants listed in the portal', async () => {
    const searchDataWithMeta = vi.fn(() => of(
      { items: [{ okey: 'sc7' }], fromCache: true, failed: false },
      { items: [{ okey: 'sc7' }, { okey: 'elab' }], fromCache: false, failed: false },
      { items: [], fromCache: false, failed: true },
    ));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: FirestoreService, useValue: { searchDataWithMeta } },
        { provide: I18nService, useValue: { translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => k])) } },
      ],
    });
    const emitted = await firstValueFrom(TestBed.inject(AppConfigService).readListedTenantIds().pipe(toArray()));
    expect(emitted).toEqual([
      { ids: ['sc7'], complete: false },
      { ids: ['sc7', 'elab'], complete: true },
      { ids: [], complete: true },
    ]);
    expect(searchDataWithMeta).toHaveBeenCalledWith(AppConfigCollection, [{ key: 'listedInPortal', operator: '==', value: true }], 'none');
  });
});
