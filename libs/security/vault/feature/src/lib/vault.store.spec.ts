import { provideZonelessChangeDetection, signal } from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { ModalController, ToastController } from '@ionic/angular';
import { BehaviorSubject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { UserKeysModel, VaultModel, type VaultShareModel } from '@okr/shared-models';
import { PasskeyPrfService, UserKeysService, VaultService, type VaultItemDoc } from '@okr/security-vault-data-access';
import {
  createAccountKeys, createVaultKey, encryptItem, grantShare, sealKeyset, wrapAukWithPassword, type VaultItemPayload,
} from '@okr/security-vault-util';

import { VAULT_LOCKED_ROLE, VaultStore } from './vault.store';

const TENANT = 'scs';
const ME = 'p1';
const VK = 'v1';
const PASSWORD = 'correct horse battery staple';
/** cheap Argon2 for tests; production uses ARGON2_DEFAULT */
const FAST = { m: 1024, t: 1, p: 1 };

const payload = (title: string): VaultItemPayload => ({ title, type: 'note', favorite: false, tags: [], notes: '', fields: { text: 'secret' }, custom: [] });

/** Real crypto end to end: account keys, a vault at epoch 2, three items (current, older epoch, tampered). */
async function fixture() {
  const { keyset, auk } = await createAccountKeys();
  const keys = new UserKeysModel(TENANT);
  keys.okey = ME;
  keys.identityPublicKey = keyset.publicKeys.identity;
  keys.signingPublicKey = keyset.publicKeys.signing;
  keys.keyset = await sealKeyset(keyset, auk);
  keys.aukWraps = { password: await wrapAukWithPassword(auk, PASSWORD, FAST) };

  const vault = Object.assign(new VaultModel(TENANT), { okey: VK, keyEpoch: 2, memberPersonKeys: [ME], ownerKey: ME, createdBy: ME });
  const vaultKey = createVaultKey();
  const share: VaultShareModel = await grantShare({
    vaultKey, granter: keyset, granterPersonKey: ME, tenantId: TENANT, vaultDocKey: VK, keyEpoch: 2,
    recipient: keyset.publicKeys, recipientPersonKey: ME,
  });
  const item = async (okey: string, key: Uint8Array, epoch: number): Promise<VaultItemDoc> => ({
    ...(await encryptItem(key, payload(okey), { tenantId: TENANT, vaultDocKey: VK, itemKey: okey, keyEpoch: epoch })),
    okey, createdAt: '', updatedAt: '', updatedBy: ME, tenants: [TENANT], isArchived: false,
  });
  const current = await item('i1', vaultKey, 2);
  const stale = await item('i2', createVaultKey(), 1); // the offline cache still holds the pre-rotation copy
  const freshI2 = await item('i2', vaultKey, 2); // what the server holds
  const good3 = await item('i3', vaultKey, 2);
  const tampered: VaultItemDoc = { ...good3, ciphertext: (good3.ciphertext[0] === 'A' ? 'B' : 'A') + good3.ciphertext.slice(1) };
  return { keys, vault, share, docs: [current, stale, tampered], freshI2 };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function fakeModal() {
  let resolve!: (r: { data?: unknown; role?: string }) => void;
  const dismissed = new Promise<{ data?: unknown; role?: string }>((r) => (resolve = r));
  const modal = {
    present: vi.fn(async () => undefined),
    onWillDismiss: vi.fn(() => dismissed),
    dismiss: vi.fn(async (data?: unknown, role?: string) => {
      resolve({ data, role });
      return true;
    }),
  };
  return modal;
}

async function setup(f: Fixture, opts: { readItemFromServer?: () => Promise<VaultItemDoc | undefined> } = {}) {
  const modal = fakeModal();
  const toast = { present: vi.fn(async () => undefined) };
  const vaultService = {
    listMyVaults: vi.fn(() => new BehaviorSubject([f.vault])),
    items: vi.fn(() => of(f.docs)),
    myShare: vi.fn(async () => f.share),
    readItemFromServer: vi.fn(opts.readItemFromServer ?? (async () => f.freshI2)),
    readVault: vi.fn(async () => f.vault),
    saveItem: vi.fn(async () => undefined),
    deleteItem: vi.fn(async () => undefined),
    newItemKey: vi.fn(() => 'new1'),
  };
  const userKeysService = {
    mine: vi.fn(async () => f.keys),
    of: vi.fn(async () => ({ [ME]: f.keys })),
  };
  const modalController = { create: vi.fn(async () => modal) };
  const toastController = { create: vi.fn(async () => toast) };
  const app = await createApplication({
    providers: [
      provideZonelessChangeDetection(),
      { provide: AppStore, useValue: { currentUser: signal({ personKey: ME }), tenantId: signal(TENANT) } },
      { provide: VaultService, useValue: vaultService },
      { provide: UserKeysService, useValue: userKeysService },
      { provide: PasskeyPrfService, useValue: { evaluate: vi.fn(), isAvailable: vi.fn(async () => false) } },
      { provide: ModalController, useValue: modalController },
      { provide: ToastController, useValue: toastController },
      { provide: I18nService, useValue: { translateAll: (k: Record<string, string>) => Object.fromEntries(Object.keys(k).map((n) => [n, () => `t:${n}`])) } },
    ],
  });
  return { store: app.injector.get(VaultStore), vaultService, userKeysService, modal, modalController, toastController, toast };
}

describe('VaultStore', () => {
  it('wrong password: stays locked with lastError «password», opens nothing, and the right password still works', async () => {
    const f = await fixture();
    const { store, vaultService } = await setup(f);

    expect(await store.unlockWithPassword('wrong password, sorry')).toBe(false);
    expect(store.status()).toBe('locked');
    expect(store.lastError()).toBe('password');
    expect(store.isBusy()).toBe(false);
    expect(vaultService.listMyVaults).not.toHaveBeenCalled();

    expect(await store.unlockWithPassword(PASSWORD)).toBe(true);
    expect(store.status()).toBe('unlocked');
    expect(store.lastError()).toBeUndefined();
  });

  it('without account keys: status «noKeys»', async () => {
    const f = await fixture();
    const { store, userKeysService } = await setup(f);
    userKeysService.mine.mockResolvedValue(undefined as unknown as UserKeysModel);
    expect(await store.unlockWithPassword(PASSWORD)).toBe(false);
    expect(store.status()).toBe('noKeys');
    expect(store.lastError()).toBe('noKeys');
  });

  it('an item at an older epoch is «stale» and re-read from the server; a tampered item is «broken», the rest decrypt', async () => {
    const f = await fixture();
    // the server re-read never answers here, so the «stale» state stays observable
    const { store, vaultService } = await setup(f, { readItemFromServer: () => new Promise<VaultItemDoc | undefined>(() => undefined) });
    await store.unlockWithPassword(PASSWORD);

    await vi.waitFor(() => expect(store.items().size).toBe(3));
    expect(store.vaultAccess()[VK]).toBe('ok');
    expect(store.items().get('i1')).toEqual(payload('i1'));
    expect(store.items().get('i2')).toBe('stale');
    expect(store.items().get('i3')).toBe('broken');
    await vi.waitFor(() => expect(vaultService.readItemFromServer).toHaveBeenCalledWith(VK, 'i2'));
    expect(vaultService.readItemFromServer).toHaveBeenCalledTimes(1);
  });

  it('a stale item becomes readable once the server copy at the current epoch arrives', async () => {
    const f = await fixture();
    const { store } = await setup(f);
    await store.unlockWithPassword(PASSWORD);
    await vi.waitFor(() => expect(store.items().get('i2')).toEqual(payload('i2')));
    expect(store.items().get('i3')).toBe('broken');
  });

  it('lock() while an edit modal is open: dismissed with role «locked», nothing saved, a toast says why, keys gone', async () => {
    const f = await fixture();
    const { store, vaultService, modal, toastController, toast } = await setup(f);
    await store.unlockWithPassword(PASSWORD);
    await vi.waitFor(() => expect(store.items().size).toBe(3));

    const editing = store.editItem(VK, undefined, class FakeEditModal {});
    await vi.waitFor(() => expect(modal.present).toHaveBeenCalled());
    store.lock();

    expect(await editing).toBeUndefined();
    expect(modal.dismiss).toHaveBeenCalledWith(undefined, VAULT_LOCKED_ROLE);
    expect(vaultService.saveItem).not.toHaveBeenCalled();
    expect(toastController.create).toHaveBeenCalledWith(expect.objectContaining({ message: 't:lockedDiscarded' }));
    expect(toast.present).toHaveBeenCalled();

    expect(store.status()).toBe('locked');
    expect(store.items().size).toBe(0);
    expect(store.vaults()).toEqual([]);
    // no vault key left: a save after the lock is refused without a write
    expect(await store.saveItem(VK, undefined, payload('late'))).toBeUndefined();
    expect(store.lastError()).toBe('notUnlocked');
    expect(vaultService.saveItem).not.toHaveBeenCalled();
  });

  it('saveItem encrypts at the current epoch and writes the ciphertext only', async () => {
    const f = await fixture();
    const { store, vaultService } = await setup(f);
    await store.unlockWithPassword(PASSWORD);
    await vi.waitFor(() => expect(store.vaultAccess()[VK]).toBe('ok'));

    expect(await store.saveItem(VK, undefined, payload('neu'))).toBe('new1');
    const [vk, ik, enc, by, isNew] = vaultService.saveItem.mock.calls[0] as unknown as [string, string, { ciphertext: string; keyEpoch: number }, string, boolean];
    expect([vk, ik, by, isNew]).toEqual([VK, 'new1', ME, true]);
    expect(enc.keyEpoch).toBe(2);
    expect(enc.ciphertext).not.toContain('neu');
    expect(store.items().get('new1')).toEqual(payload('neu'));
  });
});
