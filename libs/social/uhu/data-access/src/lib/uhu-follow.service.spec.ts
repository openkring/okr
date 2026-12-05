import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn() };
});

import { inject } from '@angular/core';
import { of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';

import { UhuFollowService } from './uhu-follow.service';

const firestore = {
  createObject: vi.fn(async () => 'p1'),
  updateObject: vi.fn(async () => 'p1'),
  deleteObject: vi.fn(async () => 'p1'),
  readObject: vi.fn(() => of(undefined)),
};

describe('UhuFollowService', () => {
  let service: UhuFollowService;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(inject).mockImplementation(((token: unknown) => (token === FirestoreService ? firestore : undefined)) as typeof inject);
    service = new UhuFollowService();
  });

  it('read reads uhu-follows/<personKey>', () => {
    service.read('p1');
    expect(firestore.readObject).toHaveBeenCalledWith('uhu-follows', 'p1');
  });

  it('save with [] deletes', async () => {
    await service.save('p1', [], true);
    expect(firestore.deleteObject).toHaveBeenCalledWith('uhu-follows', 'p1');
    expect(firestore.createObject).not.toHaveBeenCalled();
    expect(firestore.updateObject).not.toHaveBeenCalled();
  });

  it("save creates with tenants ['uhu']", async () => {
    await service.save('p1', ['a', 'b'], false);
    expect(firestore.createObject).toHaveBeenCalledWith('uhu-follows', 'p1', {
      tenants: ['uhu'], topicKeys: ['a', 'b'], updatedAt: expect.stringMatching(/^\d{14}$/),
    });
    expect(firestore.updateObject).not.toHaveBeenCalled();
  });

  it('save updates an existing doc', async () => {
    await service.save('p1', ['a'], true);
    expect(firestore.updateObject).toHaveBeenCalledWith('uhu-follows', 'p1', {
      tenants: ['uhu'], topicKeys: ['a'], updatedAt: expect.stringMatching(/^\d{14}$/),
    });
    expect(firestore.createObject).not.toHaveBeenCalled();
  });
});
