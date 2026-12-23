import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Platform } from '@ionic/angular';
import { NEVER, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ENV, STORAGE } from '@okr/shared-config';
import { APP_STORE_MIN, FirestoreService } from '@okr/shared-data-access';
import { AvatarModel } from '@okr/shared-models';

import { AvatarService } from './avatar.service';
import { UploadService } from './upload.service';

vi.mock('@capacitor/filesystem', () => ({ Filesystem: {} }));
vi.mock('firebase/storage', () => ({ listAll: vi.fn(), ref: vi.fn() }));

const USER = { okey: 'u1', roles: { privileged: true }, tenants: ['scs'] };

describe('AvatarService writes (1.212)', () => {
  let firestore: {
    searchData: ReturnType<typeof vi.fn>; updateFields: ReturnType<typeof vi.fn>;
    updateModel: ReturnType<typeof vi.fn>; deleteObject: ReturnType<typeof vi.fn>;
  };
  let tenantId: string;
  let persons: { okey: string; tenants: string[] }[];

  const avatar = (okey: string): AvatarModel => ({ okey, tenants: ['scs'], storagePath: `p/${okey}.jpg`, isArchived: false });

  function create(cache: AvatarModel[], emitted = true): AvatarService {
    firestore.searchData.mockReturnValue(emitted ? of(cache) : NEVER);
    const service = TestBed.inject(AvatarService);
    TestBed.tick();
    return service;
  }

  beforeEach(() => {
    tenantId = 'scs';
    persons = [{ okey: 'p1', tenants: ['scs'] }];
    firestore = {
      searchData: vi.fn(),
      updateFields: vi.fn().mockResolvedValue('ok'),
      updateModel: vi.fn().mockResolvedValue('ok'),
      deleteObject: vi.fn().mockResolvedValue('ok'),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: Platform, useValue: {} },
        { provide: FirestoreService, useValue: firestore },
        { provide: UploadService, useValue: {} },
        { provide: ENV, useValue: { get tenantId() { return tenantId; }, services: { imgixBaseUrl: 'https://img.test' } } },
        { provide: STORAGE, useValue: async () => ({}) },
        { provide: APP_STORE_MIN, useValue: {} },
      ],
    });
    TestBed.overrideProvider(APP_STORE_MIN, {
      useValue: {
        currentUser: signal(USER),
        currentPerson: signal({ okey: 'me' }),
        allPersons: signal(persons),
        tenantId: () => tenantId,
      },
    });
  });

  it('updates the shared person portrait with only storagePath when only this tenant has the person', async () => {
    const service = create([avatar('person.p1')]);
    expect(await service.selectAvatar('person.p1', 'tenant/scs/x.jpg')).toBe(true);
    expect(firestore.updateFields).toHaveBeenCalledWith('avatars', 'person.p1', { storagePath: 'tenant/scs/x.jpg' });
    expect(firestore.updateModel).not.toHaveBeenCalled();
  });

  it('writes an override when the person also belongs to another tenant', async () => {
    tenantId = 'p13';
    persons.splice(0, persons.length, { okey: 'p1', tenants: ['scs', 'p13'] });
    const service = create([avatar('person.p1')]);
    await service.selectAvatar('person.p1', 'tenant/p13/x.jpg');
    expect(firestore.updateFields).not.toHaveBeenCalled();
    expect(firestore.updateModel).toHaveBeenCalledWith(
      'avatars',
      expect.objectContaining({ okey: 'p13.person.p1', tenants: ['p13'], storagePath: 'tenant/p13/x.jpg' }),
      true,
    );
  });

  it('writes an override while the avatar stream has not emitted yet', async () => {
    const service = create([], false);
    await service.selectAvatar('person.p1', 'tenant/scs/x.jpg');
    expect(firestore.updateFields).not.toHaveBeenCalled();
    expect(firestore.updateModel).toHaveBeenCalledWith('avatars', expect.objectContaining({ okey: 'scs.person.p1', tenants: ['scs'] }), true);
  });

  it('writes an override after login until the first authenticated snapshot arrived', async () => {
    const user = signal<typeof USER | undefined>(undefined);
    TestBed.overrideProvider(APP_STORE_MIN, {
      useValue: { currentUser: user, currentPerson: signal({ okey: 'me' }), allPersons: signal(persons), tenantId: () => tenantId },
    });
    firestore.searchData.mockReturnValue(NEVER);
    const service = TestBed.inject(AvatarService);
    TestBed.tick(); // logged out: placeholder [] emitted
    user.set(USER);
    TestBed.tick(); // logged in, the Listen has not delivered yet
    await service.selectAvatar('person.p1', 'tenant/scs/x.jpg');
    expect(firestore.updateModel).toHaveBeenCalledWith('avatars', expect.objectContaining({ okey: 'scs.person.p1' }), true);
  });

  it('creates the shared person portrait when none exists yet', async () => {
    const service = create([]);
    await service.selectAvatar('person.p1', 'tenant/scs/x.jpg');
    expect(firestore.updateModel).toHaveBeenCalledWith('avatars', expect.objectContaining({ okey: 'person.p1', tenants: ['scs'] }), true, undefined, undefined, undefined, true);
  });

  it('falls back to an override once when the first shared org create is denied', async () => {
    firestore.updateModel.mockRejectedValueOnce({ code: 'permission-denied' });
    const service = create([]);
    expect(await service.selectAvatar('org.o1', 'tenant/scs/o.jpg')).toBe(true);
    expect(firestore.updateModel).toHaveBeenCalledTimes(2);
    expect(firestore.updateModel.mock.calls[0][1]).toMatchObject({ okey: 'org.o1', tenants: ['system'] });
    expect(firestore.updateModel.mock.calls[1][1]).toMatchObject({ okey: 'scs.org.o1', tenants: ['scs'] });
  });

  it('also falls back when updateModel reports the denial by returning undefined', async () => {
    firestore.updateModel.mockResolvedValueOnce(undefined);
    const service = create([]);
    expect(await service.selectAvatar('org.o1', 'tenant/scs/o.jpg')).toBe(true);
    expect(firestore.updateModel.mock.calls[1][1]).toMatchObject({ okey: 'scs.org.o1' });
  });

  it('does not swallow other errors from a shared create', async () => {
    firestore.updateModel.mockRejectedValueOnce(new Error('boom'));
    const service = create([]);
    await expect(service.selectAvatar('org.o1', 'tenant/scs/o.jpg')).rejects.toThrow('boom');
  });

  it('keeps the tenant doc for a key whose model type is not an avatar subject', async () => {
    const service = create([]);
    await service.selectAvatar('account.a1', 'tenant/scs/a.jpg');
    expect(firestore.updateModel).toHaveBeenCalledWith('avatars', expect.objectContaining({ okey: 'scs.account.a1' }), true);
  });
  it('deletes this tenant\'s own override after a successful shared update, so the uploader sees the upload', async () => {
    const service = create([avatar('person.p1'), avatar('scs.person.p1'), avatar('p13.person.p1')]);
    await service.selectAvatar('person.p1', 'tenant/scs/x.jpg');
    expect(firestore.updateFields).toHaveBeenCalledWith('avatars', 'person.p1', { storagePath: 'tenant/scs/x.jpg' });
    expect(firestore.deleteObject).toHaveBeenCalledTimes(1);
    expect(firestore.deleteObject).toHaveBeenCalledWith('avatars', 'scs.person.p1');
  });

  it('deletes this tenant\'s own override after a successful shared create', async () => {
    const service = create([avatar('scs.person.p1')]);
    await service.selectAvatar('person.p1', 'tenant/scs/x.jpg');
    expect(firestore.updateModel).toHaveBeenCalledWith('avatars', expect.objectContaining({ okey: 'person.p1' }), true, undefined, undefined, undefined, true);
    expect(firestore.deleteObject).toHaveBeenCalledWith('avatars', 'scs.person.p1');
  });

  it('deletes no override after a shared write when this tenant has none', async () => {
    const service = create([avatar('person.p1'), avatar('p13.person.p1')]);
    await service.selectAvatar('person.p1', 'tenant/scs/x.jpg');
    expect(firestore.updateFields).toHaveBeenCalled();
    expect(firestore.deleteObject).not.toHaveBeenCalled();
  });

  it('deletes no override after a failed shared update', async () => {
    firestore.updateFields.mockResolvedValueOnce(undefined);
    const service = create([avatar('person.p1'), avatar('scs.person.p1')]);
    await service.selectAvatar('person.p1', 'tenant/scs/x.jpg');
    expect(firestore.deleteObject).not.toHaveBeenCalled();
  });

  it('falls back to an override when the shared update is denied (thrown)', async () => {
    firestore.updateFields.mockRejectedValueOnce({ code: 'permission-denied' });
    const service = create([avatar('person.p1')]);
    expect(await service.selectAvatar('person.p1', 'tenant/scs/x.jpg')).toBe(true);
    expect(firestore.updateModel).toHaveBeenCalledWith(
      'avatars', expect.objectContaining({ okey: 'scs.person.p1', tenants: ['scs'], storagePath: 'tenant/scs/x.jpg' }), true,
    );
    expect(firestore.deleteObject).not.toHaveBeenCalled();
  });

  it('falls back to an override when the shared update reports the denial by returning undefined', async () => {
    firestore.updateFields.mockResolvedValueOnce(undefined);
    const service = create([avatar('person.p1'), avatar('scs.person.p1')]);
    expect(await service.selectAvatar('person.p1', 'tenant/scs/x.jpg')).toBe(true);
    expect(firestore.updateModel).toHaveBeenCalledWith('avatars', expect.objectContaining({ okey: 'scs.person.p1', tenants: ['scs'] }), true);
    expect(firestore.deleteObject).not.toHaveBeenCalled();
  });

  it('does not swallow other errors from a shared update', async () => {
    firestore.updateFields.mockRejectedValueOnce(new Error('boom'));
    const service = create([avatar('person.p1')]);
    await expect(service.selectAvatar('person.p1', 'tenant/scs/x.jpg')).rejects.toThrow('boom');
  });
});
