import { TestBed } from '@angular/core/testing';
import { arrayRemove } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ActivityService } from '@okr/activity-data-access';
import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { AddressModel } from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';

import { AddressService } from './address.service';

/** Spec 1.193 I2: every non-postal write decides on the STORED row, never on the client copy. */
describe('AddressService (shared rows)', () => {
  let service: AddressService;
  const firestore = {
    readModelOnce: vi.fn(),
    updateModel: vi.fn(async (_c: string, m: AddressModel) => m.okey),
    updateFields: vi.fn(async (_c: string, key: string) => key),
    createModel: vi.fn<(collection: string, model: AddressModel) => Promise<string>>(async () => 'copy'),
    deleteModel: vi.fn(async () => 'x'),
    getDataOnce: vi.fn<() => Promise<AddressModel[]>>(async () => []),
    getDataOnceStrict: vi.fn<(collection: string, query: unknown[], orderBy: string) => Promise<AddressModel[]>>(async () => []),
  };
  const activity = { log: vi.fn() };
  const alert = { error: vi.fn() };
  const i18n = { translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => k])) };

  const email = (over: Partial<AddressModel> = {}): AddressModel => Object.assign(new AddressModel('scs'), {
    okey: 'a1', parentKey: 'person.p2', addressChannel: 'email', email: 'a@x.ch', tenants: ['scs'], ...over,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    firestore.getDataOnce.mockImplementation(async () => []); // clearAllMocks keeps implementations
    TestBed.configureTestingModule({
      providers: [
        { provide: ENV, useValue: { tenantId: 'scs' } },
        { provide: FirestoreService, useValue: firestore },
        { provide: ActivityService, useValue: activity },
        { provide: I18nService, useValue: i18n },
        { provide: AlertService, useValue: alert },
      ],
    });
    service = TestBed.inject(AddressService);
  });

  describe('readVaultDates', () => {
    it('reads one channel of the tenant and answers the dates by person key', async () => {
      firestore.getDataOnceStrict.mockResolvedValueOnce([email({ addressChannel: 'dob', dob: '19800229' })]);
      expect([...await service.readVaultDates('dob')]).toEqual([['p2', '19800229']]);
      expect(firestore.getDataOnceStrict).toHaveBeenCalledWith('addresses',
        expect.arrayContaining([{ key: 'addressChannel', operator: '==', value: 'dob' }]), 'none');
    });

    it('rejects when the read is denied', async () => {
      firestore.getDataOnceStrict.mockRejectedValueOnce(new Error('denied'));
      await expect(service.readVaultDates('dod')).rejects.toThrow('denied');
    });
  });

  describe('update', () => {
    it('writes in place with the stored tenants and never writes provenance', async () => {
      firestore.readModelOnce.mockResolvedValue(email({ tenants: ['scs', 'kring'], collectedBy: ['kring'] }));
      await service.update(email({ isFavorite: true, collectedBy: ['scs'] }), { personKey: 'p2' } as never);
      const written = firestore.updateModel.mock.calls[0][1] as AddressModel;
      expect(written.tenants).toEqual(['scs', 'kring']);
      expect(written.collectedBy).toBeUndefined();
      expect(firestore.createModel).not.toHaveBeenCalled();
    });

    it('keeps the stored value spelling on a shared row it does not fork', async () => {
      firestore.readModelOnce.mockResolvedValue(email({ tenants: ['scs', 'kring'], email: 'A@x.ch' }));
      await service.update(email({ email: 'a@x.ch', addressChannelLabel: 'Büro' }), { personKey: 'p1' } as never);
      const written = firestore.updateModel.mock.calls[0][1] as AddressModel;
      expect(written.email).toBe('A@x.ch');
      expect(written.addressChannelLabel).toBe('Büro');
      expect(firestore.createModel).not.toHaveBeenCalled();
    });

    it('lets the owner change the value of a shared row in place', async () => {
      firestore.readModelOnce.mockResolvedValue(email({ tenants: ['scs', 'kring'] }));
      await service.update(email({ email: 'b@x.ch' }), { personKey: 'p2' } as never);
      const written = firestore.updateModel.mock.calls[0][1] as AddressModel;
      expect(written.email).toBe('b@x.ch');
      expect(firestore.createModel).not.toHaveBeenCalled();
    });

    it('forks when the stored row became shared and the value changes', async () => {
      firestore.readModelOnce.mockResolvedValue(email({ tenants: ['scs', 'kring'] }));
      const key = await service.update(email({ email: 'b@x.ch' }), { personKey: 'p1' } as never);
      expect(key).toBe('copy');
      const copy = firestore.createModel.mock.calls[0][1] as AddressModel;
      expect(copy.tenants).toEqual(['scs']);
      expect(firestore.updateFields).toHaveBeenCalledWith('addresses', 'a1', { tenants: arrayRemove('scs') }, 'update_error');
      expect(firestore.updateModel).not.toHaveBeenCalled();
    });

    it('does not write when the stored row cannot be read', async () => {
      firestore.readModelOnce.mockResolvedValue(undefined);
      expect(await service.update(email({ email: 'b@x.ch' }))).toBeUndefined();
      expect(firestore.updateModel).not.toHaveBeenCalled();
      expect(alert.error).toHaveBeenCalledWith('update_error');
    });

    it('writes a postal row as before, without a stored read', async () => {
      await service.update(email({ addressChannel: 'postal', email: '', tenants: ['scs', 'kring'] }));
      expect(firestore.readModelOnce).not.toHaveBeenCalled();
      expect(firestore.updateModel).toHaveBeenCalledOnce();
    });
  });

  describe('toggleFavorite', () => {
    it('writes only the flag', async () => {
      await service.toggleFavorite(email({ isFavorite: false, tenants: ['scs'] }));
      expect(firestore.updateFields).toHaveBeenCalledWith('addresses', 'a1', { isFavorite: true }, 'favorite_enable_error', 'favorite_enable_conf');
      expect(firestore.updateModel).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it('detaches this tenant when the stored row has another one, even if the copy does not', async () => {
      firestore.readModelOnce.mockResolvedValue(email({ tenants: ['scs', 'kring'] }));
      await service.delete(email({ tenants: ['scs'] }));
      expect(firestore.updateFields).toHaveBeenCalledWith('addresses', 'a1', { tenants: arrayRemove('scs') }, 'delete_error', 'delete_conf');
      expect(firestore.deleteModel).not.toHaveBeenCalled();
    });

    it('archives the stored row when this tenant is its last one', async () => {
      firestore.readModelOnce.mockResolvedValue(email({ tenants: ['scs'] }));
      await service.delete(email({ tenants: ['scs', 'kring'] }));
      expect(firestore.updateFields).toHaveBeenCalledWith('addresses', 'a1', { isArchived: true }, 'delete_error', 'delete_conf');
    });

    it('writes nothing when the stored row is gone', async () => {
      firestore.readModelOnce.mockResolvedValue(undefined);
      await service.delete(email());
      expect(firestore.updateFields).not.toHaveBeenCalled();
      expect(alert.error).toHaveBeenCalledWith('delete_error');
    });

    it('archives a postal row for every tenant, as before', async () => {
      await service.delete(email({ addressChannel: 'postal', tenants: ['scs', 'kring'] }));
      expect(firestore.readModelOnce).not.toHaveBeenCalled();
      const archived = firestore.updateModel.mock.calls[0][1] as AddressModel;
      expect(archived).toMatchObject({ isArchived: true, isFavorite: false, tenants: ['scs', 'kring'] });
    });
  });

  describe('previous favourite', () => {
    const failed = undefined as never;
    const demoted = () => firestore.updateModel.mock.calls.map(([, model]) => model).filter((model) => model.okey === 'old');

    beforeEach(() => {
      firestore.readModelOnce.mockResolvedValue(email());
      firestore.getDataOnce.mockImplementation(async () => [email({ okey: 'old', isFavorite: true })]);
    });

    it('update() switches it off once the new favourite is saved, and keeps it when the save failed', async () => {
      firestore.updateModel.mockResolvedValueOnce(failed);
      await service.update(email({ isFavorite: true }));
      expect(demoted()).toEqual([]);
      await service.update(email({ isFavorite: true }));
      expect(demoted()).toEqual([expect.objectContaining({ isFavorite: false })]);
    });

    it('toggleFavorite() switches it off once the new favourite is saved, and keeps it when the save failed', async () => {
      const address = email({ isFavorite: false });
      firestore.updateFields.mockResolvedValueOnce(failed);
      await service.toggleFavorite(address);
      expect(demoted()).toEqual([]);
      expect(address.isFavorite).toBe(false);
      await service.toggleFavorite(address);
      expect(demoted()).toEqual([expect.objectContaining({ isFavorite: false })]);
      expect(address.isFavorite).toBe(true);
    });
  });

  describe('activity log', () => {
    const failed = undefined as never;

    it('logs a new address only when it was written', async () => {
      firestore.createModel.mockResolvedValueOnce(failed);
      await service.create(email({ okey: '' }));
      expect(activity.log).not.toHaveBeenCalled();
      await service.create(email({ okey: '' }));
      expect(activity.log).toHaveBeenCalledExactlyOnceWith('address', 'create', undefined, expect.any(String));
    });

    it('logs an update only when it was written', async () => {
      firestore.readModelOnce.mockResolvedValue(email());
      firestore.updateModel.mockResolvedValueOnce(failed);
      await service.update(email());
      expect(activity.log).not.toHaveBeenCalled();
      await service.update(email());
      expect(activity.log).toHaveBeenCalledExactlyOnceWith('address', 'update', undefined, expect.any(String));
    });

    it('logs a changed favourite only when it was written', async () => {
      firestore.updateFields.mockResolvedValueOnce(failed);
      await service.toggleFavorite(email());
      expect(activity.log).not.toHaveBeenCalled();
      await service.toggleFavorite(email());
      expect(activity.log).toHaveBeenCalledExactlyOnceWith('address', 'update', undefined, expect.any(String));
    });

    it.each(['email', 'postal'])('logs a deleted %s address only when it was written', async (addressChannel) => {
      firestore.readModelOnce.mockResolvedValue(email());
      const write = addressChannel === 'postal' ? firestore.updateModel : firestore.updateFields;
      write.mockResolvedValueOnce(failed);
      await service.delete(email({ addressChannel }));
      expect(activity.log).not.toHaveBeenCalled();
      await service.delete(email({ addressChannel }));
      expect(activity.log).toHaveBeenCalledExactlyOnceWith('address', 'delete', undefined, expect.any(String));
    });
  });
});
