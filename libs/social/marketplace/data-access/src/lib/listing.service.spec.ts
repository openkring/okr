import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});

import { inject } from '@angular/core';

import { FirestoreService } from '@okr/shared-data-access';
import { ListingModel, MarketplaceBoardModel } from '@okr/shared-models';

import { InquiryService } from './inquiry.service';
import { InquiryModel } from '@okr/shared-models';
import { InquiryService as RealInquiryService } from './inquiry.service';
import { ListingService } from './listing.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn<R> = (...args: any[]) => R;
const firestore = {
  createModel: vi.fn<AnyFn<Promise<string>>>(async () => 'new-key'),
  updateModel: vi.fn<AnyFn<Promise<string>>>(async () => 'k'),
  deleteModel: vi.fn<AnyFn<Promise<string>>>(async () => 'k'),
  readModelOnce: vi.fn<AnyFn<Promise<unknown>>>(async (_c: string, key: string) => ({ okey: key, tenants: ['scs'] })),
  searchData: vi.fn<AnyFn<unknown>>(() => of([])),
};
const inquiries = { listForListing: vi.fn<AnyFn<unknown>>(() => of([])) };

beforeEach(() => {
  vi.clearAllMocks();
  inquiries.listForListing.mockReturnValue(of([]));
  vi.mocked(inject).mockImplementation(((token: unknown) => {
    if (token === FirestoreService) return firestore;
    if (token === InquiryService) return inquiries;
    throw new Error('unexpected inject');
  }) as typeof inject);
});

function listing(state: ListingModel['state'], commentCount = 0): ListingModel {
  const l = new ListingModel('scs');
  l.okey = 'l1';
  l.title = 'Skiff';
  l.state = state;
  l.commentCount = commentCount;
  l.imageKeys = ['d1', 'd2'];
  l.authorKey = 'p1';
  return l;
}

function board(): MarketplaceBoardModel {
  const b = new MarketplaceBoardModel('scs');
  b.okey = 'b1';
  return b;
}

describe('ListingService.remove', () => {
  it('deletes a draft without comments or inquiries together with its image docs', async () => {
    const result = await new ListingService().remove(listing('draft'));
    expect(result).toBe('deleted');
    expect(firestore.deleteModel).toHaveBeenCalledTimes(3);
    expect(firestore.deleteModel.mock.calls.map((c) => c[1].okey)).toEqual(['d1', 'd2', 'l1']);
    expect(firestore.updateModel).not.toHaveBeenCalled();
    expect('commentCount' in firestore.deleteModel.mock.calls[2][1]).toBe(false);
    expect(inquiries.listForListing).toHaveBeenCalledWith('scs', 'l1', 'p1');
  });

  it('does not query inquiries for a non-draft or commented listing', async () => {
    await new ListingService().remove(listing('open'));
    await new ListingService().remove(listing('draft', 1));
    expect(inquiries.listForListing).not.toHaveBeenCalled();
  });

  it('archives an open listing', async () => {
    const result = await new ListingService().remove(listing('open'));
    expect(result).toBe('archived');
    expect(firestore.deleteModel).not.toHaveBeenCalled();
    expect(firestore.updateModel.mock.calls[0][1].isArchived).toBe(true);
  });

  it('archives a draft that has comments', async () => {
    expect(await new ListingService().remove(listing('draft', 2))).toBe('archived');
  });

  it('archives a draft that has an inquiry', async () => {
    inquiries.listForListing.mockReturnValue(of([{ okey: 'q1' }]));
    expect(await new ListingService().remove(listing('draft'))).toBe('archived');
  });
});

describe('ListingService.update', () => {
  it('never sends commentCount', async () => {
    await new ListingService().update(listing('open', 5), board());
    const written = firestore.updateModel.mock.calls[0][1];
    expect('commentCount' in written).toBe(false);
    expect(written.index).toContain('Skiff');
  });
});

describe('ListingService.listOpen', () => {
  it('limits to open/reserved unless includeClosed', () => {
    new ListingService().listOpen('scs', 'b1', false);
    expect(firestore.searchData.mock.calls[0][1]).toContainEqual({ key: 'state', operator: 'in', value: ['open', 'reserved'] });
    new ListingService().listOpen('scs', 'b1', true);
    expect(firestore.searchData.mock.calls[1][1].some((q: { key: string }) => q.key === 'state')).toBe(false);
  });
});

describe('InquiryService.listForListing', () => {
  it('filters on the listing author so the read rule can prove the query', () => {
    new RealInquiryService().listForListing('scs', 'l1', 'p1');
    expect(firestore.searchData.mock.calls[0][1]).toEqual([
      { key: 'isArchived', operator: '==', value: false },
      { key: 'tenants', operator: 'array-contains', value: 'scs' },
      { key: 'listingKey', operator: '==', value: 'l1' },
      { key: 'listingAuthorKey', operator: '==', value: 'p1' },
    ]);
  });

  it('does not query without a listing or an author key', () => {
    new RealInquiryService().listForListing('scs', 'l1', '');
    new RealInquiryService().listForListing('scs', '', 'p1');
    expect(firestore.searchData).not.toHaveBeenCalled();
  });
});

describe('create stamps createdAt', () => {
  it('listing: stamps when empty, keeps a given one', async () => {
    await new ListingService().create(listing('draft'), board());
    expect(firestore.createModel.mock.calls[0][1].createdAt).toMatch(/^\d{14}$/);
    const given = listing('draft');
    given.createdAt = '20260101120000';
    await new ListingService().create(given, board());
    expect(firestore.createModel.mock.calls[1][1].createdAt).toBe('20260101120000');
  });

  it('inquiry: stamps when empty, keeps a given one', async () => {
    const service = new RealInquiryService();
    await service.create(new InquiryModel('scs'));
    expect(firestore.createModel.mock.calls[0][1].createdAt).toMatch(/^\d{14}$/);
    const given = new InquiryModel('scs');
    given.createdAt = '20260101120000';
    await service.create(given);
    expect(firestore.createModel.mock.calls[1][1].createdAt).toBe('20260101120000');
  });
});
