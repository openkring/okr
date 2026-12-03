import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});

import { inject } from '@angular/core';
import { of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { UhuReportModel } from '@okr/shared-models';

import { UhuReportService } from './uhu-report.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyFn<R> = (...args: any[]) => R;
const firestore = {
  createObject: vi.fn<AnyFn<Promise<string>>>(async (_c, key) => key),
  createModel: vi.fn<AnyFn<Promise<string>>>(async () => 'k'),
  readObjectQuiet: vi.fn<AnyFn<unknown>>(() => of(undefined)),
};

function report(): UhuReportModel {
  return Object.assign(new UhuReportModel(), { okey: 'given', tenants: ['scs'], state: 'resolved', reporterPersonKey: 'p1', targetKey: 'h1' });
}

describe('UhuReportService.create', () => {
  let service: UhuReportService;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(inject).mockImplementation(((token: unknown) => (token === FirestoreService ? firestore : undefined)) as typeof inject);
    service = new UhuReportService();
  });

  it("writes the report with tenants ['uhu'] and state 'open' through createObject", async () => {
    await service.create(report());
    expect(firestore.createModel).not.toHaveBeenCalled();
    const [collection, key, data] = firestore.createObject.mock.calls[0];
    expect(collection).toBe('uhu-reports');
    expect(typeof key).toBe('string');
    expect(key.length).toBeGreaterThan(0);
    expect(data.tenants).toEqual(['uhu']);
    expect(data.state).toBe('open');
    expect(data.reporterPersonKey).toBe('p1');
    expect(data.createdAt).not.toBe('');
    expect(data).not.toHaveProperty('okey');
  });

  it('does not change the argument', async () => {
    const r = report();
    await service.create(r);
    expect(r.tenants).toEqual(['scs']);
    expect(r.state).toBe('resolved');
    expect(r.createdAt).toBe('');
    expect(r.okey).toBe('given');
  });
});

describe('UhuReportService.readTarget (final review item 5)', () => {
  let service: UhuReportService;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(inject).mockImplementation(((token: unknown) => (token === FirestoreService ? firestore : undefined)) as typeof inject);
    service = new UhuReportService();
  });

  it('reads the reported document from the collection of its target', () => {
    service.readTarget('helper', 'scs.p1');
    service.readTarget('request', 'r1');
    service.readTarget('rating', 'x1');
    expect(firestore.readObjectQuiet.mock.calls.map((c) => c[0])).toEqual(['uhu-helpers/scs.p1', 'uhu-requests/r1', 'uhu-ratings/x1']);
  });

  it('reads nothing for a key with a path separator', () => {
    service.readTarget('helper', 'a/b');
    expect(firestore.readObjectQuiet).not.toHaveBeenCalled();
  });
});
