import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});

import { inject } from '@angular/core';
import { of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuHelperModel } from '@okr/shared-models';

import { UhuRatingService } from './uhu-rating.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn<R> = (...args: any[]) => R;
const firestore = { searchData: vi.fn<AnyFn<unknown>>(() => of([])) };

const helper = (level: '1ls' | '2ls', tenants: string[], okey: string): UhuHelperModel =>
  Object.assign(new UhuHelperModel(), { level, tenants, okey });

describe('UhuRatingService.listForHelper (final review item 1)', () => {
  let service: UhuRatingService;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(inject).mockImplementation(((token: unknown) => (token === FirestoreService ? firestore : undefined)) as typeof inject);
    service = new UhuRatingService();
  });

  it('lists the ratings of a 1LS helper in the shared scope', () => {
    service.listForHelper(helper('1ls', ['uhu'], 'p1'));
    const [collection, query] = firestore.searchData.mock.calls[0];
    expect(collection).toBe('uhu-ratings');
    expect(query).toContainEqual({ key: 'tenants', operator: 'array-contains', value: 'uhu' });
    expect(query).toContainEqual({ key: 'helperKey', operator: '==', value: 'p1' });
  });

  it('lists the ratings of a 2LS helper inside the club only', () => {
    service.listForHelper(helper('2ls', ['scs'], 'scs.p1'));
    const query = firestore.searchData.mock.calls[0][1];
    expect(query).toContainEqual({ key: 'tenants', operator: 'array-contains', value: 'scs' });
    expect(query).not.toContainEqual({ key: 'tenants', operator: 'array-contains', value: 'uhu' });
    expect(query).toContainEqual({ key: 'helperKey', operator: '==', value: 'scs.p1' });
  });
});

describe('UhuRatingService.listForEntry', () => {
  let service: UhuRatingService;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(inject).mockImplementation(((token: unknown) => (token === FirestoreService ? firestore : undefined)) as typeof inject);
    service = new UhuRatingService();
  });

  it('lists the published ratings of an entry in the shared scope, without an order (no composite index)', () => {
    service.listForEntry('e1');
    const [collection, query, order] = firestore.searchData.mock.calls[0];
    expect(collection).toBe('uhu-ratings');
    expect(query).toEqual([
      { key: 'tenants', operator: 'array-contains', value: 'uhu' },
      { key: 'entryKey', operator: '==', value: 'e1' },
      { key: 'isArchived', operator: '==', value: false },
    ]);
    expect(order).toBe('none');
  });
});
