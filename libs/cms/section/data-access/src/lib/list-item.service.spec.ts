import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { AvatarInfo, ListItemCollection, ListItemModel } from '@okr/shared-models';

import { ListItemService } from './list-item.service';

// doc() needs a real Firestore instance; the service only hands the ref to the (mocked) batch.
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  doc: vi.fn((_db: unknown, path: string) => ({ path })),
}));

const tenantId = 't1';
const by = { key: 'pA', name1: 'A', name2: 'B', modelType: 'person', type: '', subType: '', label: '' } as AvatarInfo;

function item(okey = 'li1'): ListItemModel {
  const i = new ListItemModel(tenantId);
  i.okey = okey;
  i.listKey = 'sL';
  i.groupKey = 'gList';
  i.name = 'Milch';
  return i;
}

function createFirestoreMock() {
  const batch = { update: vi.fn(), delete: vi.fn() };
  return {
    batch,
    firestore: {},
    createModel: vi.fn().mockResolvedValue('new-id'),
    commitBatch: vi.fn(async (_ctx: string, build: (b: typeof batch) => void) => { build(batch); }),
    getDataOnceStrict: vi.fn().mockResolvedValue([]),
  };
}

describe('ListItemService', () => {
  let firestore: ReturnType<typeof createFirestoreMock>;
  let service: ListItemService;

  beforeEach(() => {
    firestore = createFirestoreMock();
    TestBed.configureTestingModule({
      providers: [
        ListItemService,
        { provide: ENV, useValue: { tenantId } },
        { provide: FirestoreService, useValue: firestore },
      ],
    });
    service = TestBed.inject(ListItemService);
  });

  it('add() creates the entry with the service toast suppressed', async () => {
    await service.add('sL', 'gList', ' Milch ', 3, by);
    expect(firestore.createModel).toHaveBeenCalledTimes(1);
    const [collection, model, , , , suppressErrorToast] = firestore.createModel.mock.calls[0];
    expect(collection).toBe(ListItemCollection);
    expect(model).toMatchObject({ listKey: 'sL', groupKey: 'gList', name: 'Milch', index: '3' });
    expect(suppressErrorToast).toBe(true);
  });

  it('add() rejects when createModel signals failure (undefined)', async () => {
    firestore.createModel.mockResolvedValue(undefined);
    await expect(service.add('sL', 'gList', 'Milch', 0, by)).rejects.toThrow();
  });

  it('toggle() writes only completedAt and completedBy through a batch', async () => {
    await service.toggle(item(), by);
    expect(firestore.batch.update).toHaveBeenCalledTimes(1);
    const [ref, fields] = firestore.batch.update.mock.calls[0];
    expect(ref).toEqual({ path: `${ListItemCollection}/li1` });
    expect(Object.keys(fields).sort()).toEqual(['completedAt', 'completedBy']);
  });

  it('toggle(), rename() and remove() reject when the write is denied', async () => {
    firestore.commitBatch.mockRejectedValue(new Error('permission-denied'));
    await expect(service.toggle(item(), by)).rejects.toThrow('permission-denied');
    await expect(service.rename(item(), 'Brot')).rejects.toThrow('permission-denied');
    await expect(service.remove(item())).rejects.toThrow('permission-denied');
  });

  it('rename() rejects an entry without a key instead of writing', async () => {
    await expect(service.rename(item(''), 'Brot')).rejects.toThrow();
    expect(firestore.commitBatch).not.toHaveBeenCalled();
  });

  it('removeAll() lists the entries by listKey, groupKey and tenant, then deletes them', async () => {
    firestore.getDataOnceStrict.mockResolvedValue([item('a'), item('b')]);
    await service.removeAll('sL', 'gList', tenantId);
    const query = firestore.getDataOnceStrict.mock.calls[0][1] as { key: string; value: unknown }[];
    expect(query).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'listKey', value: 'sL' }),
      expect.objectContaining({ key: 'groupKey', value: 'gList' }),
    ]));
    expect(firestore.batch.delete).toHaveBeenCalledTimes(2);
  });

  it('removeAll() rejects when the list query is denied', async () => {
    firestore.getDataOnceStrict.mockRejectedValue(new Error('permission-denied'));
    await expect(service.removeAll('sL', 'gList', tenantId)).rejects.toThrow('permission-denied');
    expect(firestore.commitBatch).not.toHaveBeenCalled();
  });
});
