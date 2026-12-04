import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});

import { inject } from '@angular/core';
import { of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuLibraryEntryModel } from '@okr/shared-models';

import { UhuLibraryService } from './uhu-library.service';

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
const author = { personKey: 'p1', name: 'Anna' };
const STAMP = /^\d{14}$/;

const FIELDS = ['tenants', 'isArchived', 'index', 'tags', 'kind', 'title', 'summary', 'body', 'videoUrl',
  'videoDocumentKey', 'topicKeys', 'language', 'kringVersion', 'authorPersonKey', 'authorName', 'state', 'price',
  'allowKringReuse', 'thanksCount', 'ratingCount', 'ratingSum', 'createdAt', 'publishedAt', 'updatedAt'];

function entry(over: Partial<UhuLibraryEntryModel> = {}): UhuLibraryEntryModel {
  return Object.assign(new UhuLibraryEntryModel(), { title: 'Sauber rudern', thanksCount: 4, ratingCount: 2, ratingSum: 9, ...over });
}

describe('UhuLibraryService', () => {
  let service: UhuLibraryService;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(inject).mockImplementation(((token: unknown) => (token === FirestoreService ? firestore : undefined)) as typeof inject);
    service = new UhuLibraryService();
  });

  it('listPublished queries published, non-archived entries by publishedAt desc', () => {
    service.listPublished();
    expect(firestore.searchData).toHaveBeenCalledWith('uhu-library', [
      { key: 'tenants', operator: 'array-contains', value: 'uhu' },
      { key: 'state', operator: '==', value: 'published' },
      { key: 'isArchived', operator: '==', value: false },
    ], 'publishedAt', 'desc');
  });

  it('listMine queries the author by updatedAt desc', () => {
    service.listMine('p1');
    expect(firestore.searchData).toHaveBeenCalledWith('uhu-library', [
      { key: 'tenants', operator: 'array-contains', value: 'uhu' },
      { key: 'authorPersonKey', operator: '==', value: 'p1' },
    ], 'updatedAt', 'desc');
  });

  describe('save on create', () => {
    it('writes a draft under a random id with exactly the stored fields', async () => {
      await service.save(entry(), author, '7.66.2');
      const [collection, key, data] = firestore.createObject.mock.calls[0];
      expect(collection).toBe('uhu-library');
      expect(key).toMatch(/^[A-Za-z0-9]{20}$/);
      expect(Object.keys(data).sort()).toEqual([...FIELDS].sort());
      expect(data).toMatchObject({
        tenants: ['uhu'], price: 0, kringVersion: '7.66', authorPersonKey: 'p1', authorName: 'Anna',
        thanksCount: 0, ratingCount: 0, ratingSum: 0, publishedAt: '', state: 'draft',
      });
      expect(data.createdAt).toMatch(STAMP);
      expect(data.updatedAt).toMatch(STAMP);
    });

    it('stamps publishedAt only when published', async () => {
      await service.save(entry({ state: 'published' }), author, '7.66');
      expect(firestore.createObject.mock.calls[0][2].publishedAt).toMatch(STAMP);
    });

    it('overrides a foreign tenant, price and author', async () => {
      await service.save(entry({ tenants: ['scs'], price: 500, authorPersonKey: 'x' }), author, '7.66');
      expect(firestore.createObject.mock.calls[0][2]).toMatchObject({ tenants: ['uhu'], price: 0, authorPersonKey: 'p1' });
    });
  });

  describe('save on update', () => {
    const stored = (over: Partial<UhuLibraryEntryModel> = {}) =>
      entry({ okey: 'e1', kringVersion: '7.60', createdAt: '20261101100000', publishedAt: '', ...over });

    it('leaves kringVersion alone when only topicKeys changed, and never sends the counters', async () => {
      firestore.readObjectStrict.mockResolvedValueOnce(stored());
      await service.save(stored({ topicKeys: ['t1'] }), author, '7.66');
      expect(firestore.readObjectStrict).toHaveBeenCalledWith('uhu-library/e1');
      expect(firestore.createObject).not.toHaveBeenCalled();
      const [, key, data] = firestore.updateObject.mock.calls[0];
      expect(key).toBe('e1');
      expect(data.kringVersion).toBe('7.60');
      expect(data.createdAt).toBe('20261101100000');
      for (const f of ['thanksCount', 'ratingCount', 'ratingSum', 'okey']) expect(data).not.toHaveProperty(f);
    });

    it('sets kringVersion when the body changed', async () => {
      firestore.readObjectStrict.mockResolvedValueOnce(stored());
      await service.save(stored({ body: '<p>neu</p>' }), author, '7.66');
      expect(firestore.updateObject.mock.calls[0][2].kringVersion).toBe('7.66');
    });

    it('stamps publishedAt at the first publish', async () => {
      firestore.readObjectStrict.mockResolvedValueOnce(stored());
      await service.save(stored({ state: 'published' }), author, '7.66');
      expect(firestore.updateObject.mock.calls[0][2].publishedAt).toMatch(STAMP);
    });

    it('keeps the stored publishedAt after the first publish', async () => {
      firestore.readObjectStrict.mockResolvedValueOnce(stored({ state: 'published', publishedAt: '20261102090000' }));
      await service.save(stored({ state: 'published', publishedAt: '20990101000000' }), author, '7.66');
      expect(firestore.updateObject.mock.calls[0][2].publishedAt).toBe('20261102090000');
    });

    it('writes nothing when the strict read fails', async () => {
      firestore.readObjectStrict.mockRejectedValueOnce(new Error('offline'));
      await expect(service.save(stored(), author, '7.66')).rejects.toThrow('offline');
      expect(firestore.createObject).not.toHaveBeenCalled();
      expect(firestore.updateObject).not.toHaveBeenCalled();
    });
  });

  it('archive sends only isArchived and updatedAt', async () => {
    await service.archive(entry({ okey: 'e1' }));
    const [collection, key, fields] = firestore.updateFields.mock.calls[0];
    expect([collection, key]).toEqual(['uhu-library', 'e1']);
    expect(Object.keys(fields).sort()).toEqual(['isArchived', 'updatedAt']);
    expect(fields.isArchived).toBe(true);
    expect(fields.updatedAt).toMatch(STAMP);
  });

  it('archive throws when the write was refused', async () => {
    firestore.updateFields.mockResolvedValueOnce(undefined as unknown as string);
    await expect(service.archive(entry({ okey: 'e1' }))).rejects.toThrow();
  });
});
