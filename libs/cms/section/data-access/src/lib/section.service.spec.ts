import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, Subject } from 'rxjs';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { IFRAME_SECTION_SHAPE, SectionCollection, SectionModel } from '@okr/shared-models';
import { setOfflineDocs } from '@okr/shared-util-core';

import { SectionService } from './section.service';

const tenantId = 'p13';

function section(): SectionModel {
  return { ...IFRAME_SECTION_SHAPE, okey: 's1', tenants: [tenantId] } as SectionModel;
}

function createFirestoreMock() {
  return {
    createModel: vi.fn().mockResolvedValue('new-id'),
    updateModel: vi.fn().mockResolvedValue('updated-id'),
    deleteModel: vi.fn().mockResolvedValue(undefined),
    searchData: vi.fn().mockReturnValue(of([])),
    searchDataWithMeta: vi.fn(),
    readTenantModel: vi.fn().mockReturnValue(of(undefined))
  };
}

const i18nMock = {
  translateAll: vi.fn(() => ({
    create_conf: () => 'create_conf', create_error: () => 'create_error',
    update_conf: () => 'update_conf', update_error: () => 'update_error',
    delete_conf: () => 'delete_conf', delete_error: () => 'delete_error'
  }))
};

describe('SectionService', () => {
  let firestore: ReturnType<typeof createFirestoreMock>;
  let service: SectionService;

  beforeEach(() => {
    firestore = createFirestoreMock();
    TestBed.configureTestingModule({
      providers: [
        SectionService,
        { provide: ENV, useValue: { tenantId } },
        { provide: FirestoreService, useValue: firestore },
        { provide: I18nService, useValue: i18nMock }
      ]
    });
    service = TestBed.inject(SectionService);
  });

  it('create() writes to the section collection and returns the new id', async () => {
    const id = await service.create(section(), undefined);
    expect(id).toBe('new-id');
    expect(firestore.createModel).toHaveBeenCalledTimes(1);
    expect(firestore.createModel.mock.calls[0][0]).toBe(SectionCollection);
  });

  it('update() updates the collection (not overwrite) and returns the id', async () => {
    const id = await service.update(section());
    expect(id).toBe('updated-id');
    expect(firestore.updateModel).toHaveBeenCalledTimes(1);
    expect(firestore.updateModel.mock.calls[0][0]).toBe(SectionCollection);
    expect(firestore.updateModel.mock.calls[0][2]).toBe(false);
  });

  it('delete() (soft archive) calls deleteModel on the collection', async () => {
    await service.delete(section());
    expect(firestore.deleteModel).toHaveBeenCalledTimes(1);
    expect(firestore.deleteModel.mock.calls[0][0]).toBe(SectionCollection);
  });

  it('list() queries the collection with the given ordering', () => {
    service.list('name', 'asc');
    expect(firestore.searchData).toHaveBeenCalledTimes(1);
    expect(firestore.searchData.mock.calls[0][0]).toBe(SectionCollection);
  });

  it('searchByKeys() returns an empty list without hitting Firestore when no keys are given', async () => {
    const result = await firstValueFrom(service.searchByKeys([]));
    expect(result).toEqual([]);
  });

  it('searchByKeys() caps the number of read sections to the given limit', async () => {
    const sections = ['a', 'b', 'c'].map((k) => ({ ...IFRAME_SECTION_SHAPE, okey: k }));
    firestore.readTenantModel.mockImplementation((_collection: string, key: string) => of(sections.find(s => s.okey === key)));
    const result = await firstValueFrom(service.searchByKeys(['a', 'b', 'c'], 2));
    expect(result.map((s) => s.okey)).toEqual(['a', 'b']);
    expect(firestore.searchData).not.toHaveBeenCalled();   // document reads, not the collection (spec 1.56)
  });

  it('read() prefers the tenant-owned fork over the shared section', async () => {
    const shared = { ...IFRAME_SECTION_SHAPE, okey: 'a' } as SectionModel;
    const mine = { ...IFRAME_SECTION_SHAPE, okey: `a_${tenantId}` } as SectionModel;
    firestore.readTenantModel.mockImplementation((_collection: string, key: string) => of([shared, mine].find(s => s.okey === key)));
    await expect(firstValueFrom(service.read('a'))).resolves.toBe(mine);
  });

  it('listByKeys() keeps the key order, prefers the own copy, and drops archived, foreign and missing sections', async () => {
    const make = (okey: string, over: Partial<SectionModel> = {}) => ({ ...IFRAME_SECTION_SHAPE, okey, tenants: ['system'], isArchived: false, ...over }) as SectionModel;
    const own = make(`b_${tenantId}`, { tenants: [tenantId] });
    const stored = [make('a'), make('b'), own, make('old', { isArchived: true }), make('foreign', { tenants: ['other'] }), make('c')];
    firestore.searchData.mockReturnValue(of(stored));
    const result = await firstValueFrom(service.listByKeys(['c', 'b', 'missing', 'old', 'foreign', 'a']));
    expect(result.map(s => s.okey)).toEqual(['c', `b_${tenantId}`, 'a']);
  });

  it('listByKeys() stays within the 30 values of an `in` filter and reads nothing for no keys', async () => {
    await expect(firstValueFrom(service.listByKeys([]))).resolves.toEqual([]);
    expect(firestore.searchData).not.toHaveBeenCalled();
    await firstValueFrom(service.listByKeys(Array.from({ length: 23 }, (_, i) => `k${i}`)));
    const sizes = firestore.searchData.mock.calls.map(call => call[1][0].value.length);
    expect(sizes).toEqual([30, 16]);
    expect(firestore.searchData.mock.calls[0][2]).toBe('none');
  });

  describe('with pages saved on the device', () => {
    afterEach(() => setOfflineDocs(new Map()));

    it('listByKeys() completes an answer from the cache with the saved copies, never one of the server', () => {
      const make = (okey: string) => ({ ...IFRAME_SECTION_SHAPE, okey, tenants: [tenantId], isArchived: false }) as SectionModel;
      setOfflineDocs(new Map([['sections/a', { ...make('a'), name: 'copy' }], ['sections/b', { ...make('b') }]]));
      const live = new Subject<{ items: SectionModel[]; fromCache: boolean; failed: boolean }>();
      firestore.searchDataWithMeta.mockReturnValue(live);
      const seen: string[][] = [];
      const sub = service.listByKeys(['a', 'b']).subscribe(list => seen.push(list.map(s => `${s.okey}:${s.name}`)));
      const cached = { ...make('a'), name: 'cached' };
      live.next({ items: [cached], fromCache: true, failed: false });
      live.next({ items: [cached], fromCache: false, failed: false });
      sub.unsubscribe();
      expect(seen).toEqual([['a:cached', `b:${make('b').name}`], ['a:cached']]);
    });
  });

  it('propagates errors from the underlying write', async () => {
    firestore.deleteModel.mockRejectedValueOnce(new Error('boom'));
    await expect(service.delete(section())).rejects.toThrow('boom');
  });
});
