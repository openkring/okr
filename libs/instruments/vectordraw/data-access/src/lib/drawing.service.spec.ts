import { describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});
vi.mock('@okr/shared-config', () => ({ ENV: 'ENV' }));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {} }));

import { inject } from '@angular/core';
import { firstValueFrom, of } from 'rxjs';
import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { DrawingModel, RoleName, UserModel } from '@okr/shared-models';

import { DrawingService } from './drawing.service';

function member(roles: Partial<Record<RoleName, boolean>>): UserModel {
  const u = new UserModel('scs');
  u.roles = { registered: true, ...roles } as UserModel['roles'];
  return u;
}

function makeService() {
  const fs = {
    createModel: vi.fn(async () => 'd1'),
    readModel: vi.fn(() => of(undefined)),
    updateModel: vi.fn(async () => 'd1'),
    deleteModel: vi.fn(async () => undefined),
    searchData: vi.fn(() => of([])),
  };
  const i18n = { translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => k])) };
  const deps = new Map<unknown, unknown>([[ENV, { tenantId: 'scs' }], [FirestoreService, fs], [I18nService, i18n]]);
  (inject as ReturnType<typeof vi.fn>).mockImplementation((token: unknown) => deps.get(token));
  return { service: new DrawingService(), fs };
}

describe('DrawingService', () => {
  it('create writes the drawings collection with a search index', async () => {
    const { service, fs } = makeService();
    const d = Object.assign(new DrawingModel('scs'), { name: 'Bootsplan' });
    expect(await service.create(d)).toBe('d1');
    const [coll, model] = fs.createModel.mock.calls[0] as unknown as [string, DrawingModel];
    expect(coll).toBe('drawings');
    expect(model.index).toBe('n:Bootsplan');
  });

  it('update never sends the version pointer back (a stale form must not rewind it)', async () => {
    const { service, fs } = makeService();
    const d = Object.assign(new DrawingModel('scs'), { okey: 'd1', name: 'Neu', documentKey: 'v1', versionCount: 3, updatedAt: 'x', updatedBy: 'p1' });
    await service.update(d);
    const [, model] = fs.updateModel.mock.calls[0] as unknown as [string, DrawingModel];
    expect(model).toMatchObject({ okey: 'd1', name: 'Neu', index: 'n:Neu' });
    expect(model.documentKey).toBeUndefined();
    expect(model.versionCount).toBeUndefined();
    expect(model.updatedAt).toBeUndefined();
    expect(model.updatedBy).toBeUndefined();
  });

  it('archive goes through deleteModel (archive or detach, never a hard delete)', async () => {
    const { service, fs } = makeService();
    const d = Object.assign(new DrawingModel('scs'), { okey: 'd1' });
    await service.archive(d);
    expect(fs.deleteModel).toHaveBeenCalledWith('drawings', d, expect.anything(), expect.anything(), undefined);
  });

  it('list is tenant-scoped and leaves archived drawings out', () => {
    const { service, fs } = makeService();
    service.list(member({ contentAdmin: true }));
    const [coll, query, orderBy] = fs.searchData.mock.calls[0] as unknown as [string, { key: string; operator: string; value: unknown }[], string];
    expect(coll).toBe('drawings');
    expect(query).toContainEqual({ key: 'isArchived', operator: '==', value: false });
    expect(query.some((q) => q.key === 'tenants')).toBe(true);
    expect(query.some((q) => q.key === 'roleNeeded')).toBe(false);   // a content manager reads every drawing
    expect(orderBy).toBe('name');
  });

  it('lists a member\'s drawings with a provable roleNeeded query, sorted by name here', async () => {
    const { service, fs } = makeService();
    fs.searchData.mockReturnValue(of([{ name: 'Zelt' }, { name: 'Boot' }]) as never);
    const names = await firstValueFrom(service.list(member({})));
    const [, query, orderBy] = fs.searchData.mock.calls[0] as unknown as [string, { key: string; operator: string; value: unknown }[], string];
    expect(query).toContainEqual({ key: 'roleNeeded', operator: 'in', value: ['registered', 'public', 'none', 'anonymous'] });
    expect(orderBy).toBe('none');
    expect(names.map((d) => d.name)).toEqual(['Boot', 'Zelt']);
  });
});
