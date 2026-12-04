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

  it('listInReview queries the review queue by updatedAt desc', () => {
    service.listInReview();
    expect(firestore.searchData).toHaveBeenCalledWith('uhu-library', [
      { key: 'tenants', operator: 'array-contains', value: 'uhu' },
      { key: 'state', operator: '==', value: 'review' },
    ], 'updatedAt', 'desc');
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

    it('never publishes on create: a published state is written as review, with no publishedAt', async () => {
      await service.save(entry({ state: 'published' }), author, '7.66');
      expect(firestore.createObject.mock.calls[0][2]).toMatchObject({ state: 'review', publishedAt: '' });
    });

    it('keeps review as review', async () => {
      await service.save(entry({ state: 'review' }), author, '7.66');
      expect(firestore.createObject.mock.calls[0][2]).toMatchObject({ state: 'review', publishedAt: '' });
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

    it('never stamps publishedAt: the stored value is kept as it is', async () => {
      firestore.readObjectStrict.mockResolvedValueOnce(stored({ state: 'draft', publishedAt: '' }));
      await service.save(stored({ state: 'review' }), author, '7.66');
      expect(firestore.updateObject.mock.calls[0][2]).toMatchObject({ state: 'review', publishedAt: '' });
    });

    it('keeps the stored publishedAt of a rejected entry (state draft) that is sent again', async () => {
      firestore.readObjectStrict.mockResolvedValueOnce(stored({ state: 'draft', publishedAt: '20261102090000', reviewNote: 'kürzen' }));
      await service.save(stored({ state: 'review', publishedAt: '20990101000000' }), author, '7.66');
      expect(firestore.updateObject.mock.calls[0][2]).toMatchObject({ state: 'review', publishedAt: '20261102090000' });
    });

    it('a content edit of a published entry is saved as review', async () => {
      firestore.readObjectStrict.mockResolvedValueOnce(stored({ state: 'published', publishedAt: '20261102090000' }));
      await service.save(stored({ state: 'published', body: '<p>neu</p>' }), author, '7.66');
      expect(firestore.updateObject.mock.calls[0][2]).toMatchObject({ state: 'review', publishedAt: '20261102090000' });
    });

    it('any full edit of a published entry is saved as review (the rules require it), even with a draft state', async () => {
      firestore.readObjectStrict.mockResolvedValueOnce(stored({ state: 'published', publishedAt: '20261102090000' }));
      await service.save(stored({ state: 'draft', topicKeys: ['t9'] }), author, '7.66');
      expect(firestore.updateObject.mock.calls[0][2]).toMatchObject({ state: 'review' });
    });

    it('never sends reviewNote', async () => {
      firestore.readObjectStrict.mockResolvedValueOnce(stored({ state: 'draft', reviewNote: 'kürzen' }));
      await service.save(stored({ state: 'draft', reviewNote: 'kürzen' }), author, '7.66');
      expect(firestore.updateObject.mock.calls[0][2]).not.toHaveProperty('reviewNote');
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

  it('archive of an entry in review also sends state draft, so it leaves the moderators queue', async () => {
    await service.archive(entry({ okey: 'e1', state: 'review' }));
    const fields = firestore.updateFields.mock.calls[0][2];
    expect(Object.keys(fields).sort()).toEqual(['isArchived', 'state', 'updatedAt']);
    expect(fields.state).toBe('draft');
  });

  it('archive of a published entry leaves the state alone', async () => {
    await service.archive(entry({ okey: 'e1', state: 'published' }));
    expect(Object.keys(firestore.updateFields.mock.calls[0][2]).sort()).toEqual(['isArchived', 'updatedAt']);
  });

  it('listInReview drops an entry that was archived while in review', async () => {
    firestore.searchData.mockReturnValueOnce(of([entry({ okey: 'a', state: 'review' }), entry({ okey: 'b', state: 'review', isArchived: true })]));
    const result = await new Promise<UhuLibraryEntryModel[]>((resolve) => service.listInReview().subscribe(resolve));
    expect(result.map((e) => e.okey)).toEqual(['a']);
  });

  it('archive throws when the write was refused', async () => {
    firestore.updateFields.mockResolvedValueOnce(undefined as unknown as string);
    await expect(service.archive(entry({ okey: 'e1' }))).rejects.toThrow();
  });
});
