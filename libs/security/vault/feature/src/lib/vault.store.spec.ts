import { provideZonelessChangeDetection, signal } from '@angular/core';
import { createApplication } from '@angular/platform-browser';
import { ModalController, ToastController } from '@ionic/angular';
import { BehaviorSubject, type Observable, of, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

/** When set, every decryptItem waits for this promise first (to hold a decryption «in flight»). */
const gate = vi.hoisted(() => ({
  decrypt: undefined as Promise<void> | undefined, openTrusteeShare: 0, grantRecoveryShare: 0, backupChecks: 0, openRecoveryApproval: 0, openRecoveryShare: 0,
  /** what the store's wrap sites decided (wrapTarget, §15.1): the backup key wrapped to, or undefined */
  wrapDecisions: [] as (string | undefined)[],
  /** every chain key openPreviousKeys handed to the store (§15.6), to check that lock() zeroes them */
  chainKeys: [] as Uint8Array[],
  /** the recovery shares each replaceBackupKeyWith call got: vault → granterKeysReplaced */
  replaceWith: [] as Record<string, boolean | undefined>[],
}));
vi.mock('@okr/security-vault-util', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@okr/security-vault-util')>();
  return {
    ...actual,
    decryptItem: async (...a: Parameters<typeof actual.decryptItem>) => {
      if (gate.decrypt) await gate.decrypt;
      return actual.decryptItem(...a);
    },
    openTrusteeShare: async (...a: Parameters<typeof actual.openTrusteeShare>) => {
      gate.openTrusteeShare++;
      return actual.openTrusteeShare(...a);
    },
    grantRecoveryShare: async (...a: Parameters<typeof actual.grantRecoveryShare>) => {
      gate.grantRecoveryShare++;
      return actual.grantRecoveryShare(...a);
    },
    openRecoveryApproval: async (...a: Parameters<typeof actual.openRecoveryApproval>) => {
      gate.openRecoveryApproval++;
      return actual.openRecoveryApproval(...a);
    },
    openRecoveryShare: async (...a: Parameters<typeof actual.openRecoveryShare>) => {
      gate.openRecoveryShare++;
      return actual.openRecoveryShare(...a);
    },
    openPreviousKeys: async (...a: Parameters<typeof actual.openPreviousKeys>) => {
      const m = await actual.openPreviousKeys(...a);
      gate.chainKeys.push(...m.values());
      return m;
    },
    replaceBackupKeyWith: async (...a: Parameters<typeof actual.replaceBackupKeyWith>) => {
      gate.replaceWith.push(Object.fromEntries(a[0].recoveryShares.map((x) => [x.vaultDocKey, x.granterKeysReplaced])));
      return actual.replaceBackupKeyWith(...a);
    },
  };
});
/**
 * Counts the backup-key checks that finished (§15.1): each read of the key is decided once its check resolved; records
 * every decision of the store's wrap sites (wrapTarget).
 */
vi.mock('./vault-backup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./vault-backup')>();
  return {
    ...actual,
    checkBackupKey: async (...a: Parameters<typeof actual.checkBackupKey>) => {
      try {
        return await actual.checkBackupKey(...a);
      } finally {
        gate.backupChecks++;
      }
    },
    /** only the store's wrap sites call it: a decision of the wrap path, never of another reader */
    wrapTarget: (...a: Parameters<typeof actual.wrapTarget>) => {
      const r = actual.wrapTarget(...a);
      gate.wrapDecisions.push(r?.backupKeyId);
      return r;
    },
  };
});

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { getState } from '@ngrx/signals';
import { type AukWrap, UserKeysModel, VAULT_RECOVERY_SHARE_ID, VaultItemModel, VaultModel, VaultRecoveryModel, type RecoveryApproval, type TrusteeShareModel, type VaultBackupKeyModel, type VaultPreviousKey, type VaultShareModel } from '@okr/shared-models';
import {
  PasskeyPrfService, UserKeysService, VaultEpochConflictError, VaultService, type VaultBackupKeyReplacement, type VaultItemDoc, type VaultRecoveryDoc, type VaultReencryptUpdate,
  type VaultShareRotation, type VaultTrusteeChangeDoc,
} from '@okr/security-vault-data-access';
import {
  backupKeyDocOf, createAccountKeys, createBackupKey, signBackupKeyDoc, verifyBackupKeyDoc, createVaultKey, decryptItem, encryptItem, fingerprint, generateIdentityKeyPair, grantRecoveryShare, grantShare, newVaultConfirmFormModel, openShare,
  openPreviousKeys, openRecoveryApproval, openTrusteeShare, releaseShareTo, sealPreviousKeys, sealKeyset, unwrapAukWithRecovery, generateRecoveryCode, vaultAad, vaultConfirmValidations, wrapAukWithPassword, wrapAukWithPrf, wrapTo, type UnlockedKeyset, type VaultItemPayload, type VaultRecoveryApproveFormModel, type VaultTrusteeChangeApproveFormModel,
} from '@okr/security-vault-util';

import { VAULT_LOCKED_ROLE, vaultAutoLockDeviceKey, vaultAutoLockStorageKey, vaultBackupRenewedStorageKey, VaultStore } from './vault.store';

const TENANT = 'scs';
const ME = 'p1';
const VK = 'v1';
const PV = `person_${'p1'}`; // the fixed id of my personal vault (I3)
const PASSWORD = 'correct horse battery staple';
/** cheap Argon2 for tests; production uses ARGON2_DEFAULT */
const FAST = { m: 1024, t: 1, p: 1 };

const payload = (title: string): VaultItemPayload => ({ title, type: 'note', favorite: false, tags: [], notes: '', fields: { text: 'secret' }, custom: [] });

/** Real crypto end to end: account keys, a vault at epoch 2, three items (current, older epoch, tampered). */
/**
 * A backup-key stub dealt and signed by ME (§15.1: a key without a dealer signature is 'invalid' and nothing is wrapped
 * to it). The default userKeys read returns my keys, so it checks as 'verified'.
 */
async function signedBackupStub(f: { keyset: UnlockedKeyset }): Promise<VaultBackupKeyModel> {
  const pair = await generateIdentityKeyPair();
  const b = {
    okey: TENANT, backupKeyId: 'bk1', publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
    threshold: 2, trusteePersonKeys: [ME, 'p2'], dealerPersonKey: ME,
  } as unknown as VaultBackupKeyModel;
  return { ...b, dealerSignature: await signBackupKeyDoc(f.keyset, backupKeyDocOf(b)) } as VaultBackupKeyModel;
}

async function fixture() {
  const { keyset, auk } = await createAccountKeys();
  const keys = new UserKeysModel(TENANT);
  keys.okey = ME;
  keys.identityPublicKey = keyset.publicKeys.identity;
  keys.signingPublicKey = keyset.publicKeys.signing;
  keys.keyset = await sealKeyset(keyset, auk);
  const prfOutput = crypto.getRandomValues(new Uint8Array(32)).buffer;
  keys.aukWraps = {
    password: await wrapAukWithPassword(auk, PASSWORD, FAST),
    'passkey:cred1': await wrapAukWithPrf(auk, prfOutput.slice(0), 'cred1'),
  };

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
  return { keys, keyset, vault, vaultKey, share, docs: [current, stale, tampered], current, freshI2, prfOutput };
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
    items: vi.fn<(vaultKey: string) => Observable<VaultItemDoc[]>>(() => of(f.docs)),
    myShare: vi.fn(async () => f.share),
    readItemFromServer: vi.fn(opts.readItemFromServer ?? (async () => f.freshI2)),
    readVault: vi.fn(async () => f.vault),
    saveItem: vi.fn(async () => undefined),
    deleteItem: vi.fn(async () => undefined),
    newItemKey: vi.fn(() => 'new1'),
    readBackupKey: vi.fn(async (): Promise<VaultBackupKeyModel | undefined> => undefined),
    createVault: vi.fn(async (v: VaultModel) => v.okey),
    completeVault: vi.fn(async () => undefined),
    myShareStrict: vi.fn(async (): Promise<VaultShareModel | null> => null),
    hasItemsStrict: vi.fn(async () => false),
    readResponsibilityName: vi.fn(async () => 'Kasse'),
    deleteFile: vi.fn(async () => ({ ok: true })),
    pendingMembers: vi.fn(async (): Promise<{ personKey: string; lastShareAt: string }[]> => []),
    writeShare: vi.fn(async () => undefined),
    rotateShares: vi.fn<(vaultKey: string, expectedEpoch: number, r: VaultShareRotation) => Promise<void>>(async () => undefined),
    reencryptBatch: vi.fn<(vaultKey: string, epoch: number, updates: VaultReencryptUpdate[]) => Promise<{ written: number; skipped: number; deferred: string[]; tooLarge: string[] }>>(
      async (_vk, _epoch, updates) => ({ written: updates.length, skipped: 0, deferred: [], tooLarge: [] }),
    ),
    dropPreviousKeys: vi.fn<(vaultKey: string, epoch: number, shareIds: string[]) => Promise<void>>(async () => undefined),
    itemsStrict: vi.fn<(vaultKey: string) => Promise<VaultItemDoc[]>>(async () => []),
    removeLeaver: vi.fn<(vaultKey: string, personKey: string) => Promise<void>>(async () => undefined),
    endHandover: vi.fn(async () => ({ ok: true })),
    readResponsibleHolder: vi.fn(async () => ''),
    vaultRecoveries: vi.fn(() => of([] as VaultRecoveryDoc[])),
    tenantRecoveries: vi.fn(() => of([] as VaultRecoveryDoc[])),
    addRecoveryShare: vi.fn<(vaultKey: string, share: VaultShareModel) => Promise<boolean>>(async () => true),
    myTrusteeShare: vi.fn(async (): Promise<TrusteeShareModel | null> => null),
    recoveryShareStrict: vi.fn(async (): Promise<VaultShareModel | null> => null),
    tenantVaultsStrict: vi.fn(async (): Promise<VaultModel[]> => []),
    readRecovery: vi.fn(async (): Promise<VaultRecoveryDoc | null> => null),
    createBackupKey: vi.fn(async () => undefined),
    createRecovery: vi.fn(async () => 'r-new'),
    appendApproval: vi.fn<(requestKey: string, approval: RecoveryApproval) => Promise<void>>(async () => undefined),
    cancelRecovery: vi.fn(async () => undefined),
    replaceBackupKey: vi.fn<(r: VaultBackupKeyReplacement) => Promise<{ ok: true; vaults: number }>>(async () => ({ ok: true as const, vaults: 0 })),
    trusteeChanges: vi.fn(() => of([] as VaultTrusteeChangeDoc[])),
    readTrusteeChange: vi.fn(async (): Promise<VaultTrusteeChangeDoc | null> => null),
    appendChangeApproval: vi.fn<(changeKey: string, approval: RecoveryApproval) => Promise<void>>(async () => undefined),
    cancelTrusteeChange: vi.fn(async () => undefined),
    proposeTrusteeChange: vi.fn<(keys: string[], threshold: number) => Promise<{ changeKey: string }>>(async () => ({ changeKey: 'c-new' })),
  };
  const userKeysService = {
    mine: vi.fn(async (): Promise<UserKeysModel | undefined> => f.keys),
    of: vi.fn<(personKeys: string[]) => Promise<Record<string, UserKeysModel>>>(async () => ({ [ME]: f.keys })),
    create: vi.fn(async () => undefined),
    addWrap: vi.fn<(personKey: string, id: string, w: AukWrap) => Promise<void>>(async () => undefined),
    setAutoLockMinutes: vi.fn<(personKey: string, minutes: number) => Promise<void>>(async () => undefined),
  };
  const prfService = { evaluate: vi.fn(), isAvailable: vi.fn(async () => false) };
  const modalController = { create: vi.fn(async () => modal) };
  const toastController = { create: vi.fn(async () => toast) };
  const currentUser = signal<{ personKey: string; roles: Record<string, boolean> }>({ personKey: ME, roles: {} });
  const app = await createApplication({
    providers: [
      provideZonelessChangeDetection(),
      { provide: AppStore, useValue: { currentUser, tenantId: signal(TENANT), getPerson: () => undefined } },
      { provide: VaultService, useValue: vaultService },
      { provide: UserKeysService, useValue: userKeysService },
      { provide: PasskeyPrfService, useValue: prfService },
      { provide: ModalController, useValue: modalController },
      { provide: ToastController, useValue: toastController },
      { provide: I18nService, useValue: { translateAll: (k: Record<string, string>) => Object.fromEntries(Object.keys(k).map((n) => [n, () => `t:${n}`])) } },
    ],
  });
  const store = app.injector.get(VaultStore);
  // the sign-in effect reads the key status once; wait for it so per-test mocks are not consumed by it
  await vi.waitFor(() => expect(userKeysService.mine).toHaveBeenCalled());
  await vi.waitFor(() => expect(store.status()).toBe('locked'));
  return { store, vaultService, userKeysService, prfService, modal, modalController, toastController, toast, currentUser };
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

  it('an impersonated session (the keys read is denied) says «nicht verfügbar», not «offline»', async () => {
    const f = await fixture();
    const { store, userKeysService } = await setup(f);
    userKeysService.mine.mockRejectedValue(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    expect(await store.unlockWithPassword(PASSWORD)).toBe(false);
    expect(store.lastError()).toBe('unavailable');
    expect(store.lastErrorText()).toBe('t:unavailable');
    await store.refreshKeyStatus();
    expect(store.lastError()).toBe('unavailable');
    userKeysService.mine.mockRejectedValue(Object.assign(new Error('gone'), { code: 'unavailable' }));
    await store.refreshKeyStatus();
    expect(store.lastError()).toBe('offline');
  });

  it('«Tresor-Passwort ändern»: replaces the password wrap; the new password unlocks, the old one no longer', async () => {
    const f = await fixture();
    const { store, userKeysService, toast } = await setup(f);
    expect(await store.changePassword('Neues-Tresor-Passwort-2026')).toBe(false);
    expect(store.lastError()).toBe('notUnlocked');
    await store.unlockWithPassword(PASSWORD);
    expect(await store.changePassword('Neues-Tresor-Passwort-2026')).toBe(true);
    const [pk, id, wrap] = userKeysService.addWrap.mock.calls[0];
    expect([pk, id]).toEqual([ME, 'password']);
    store.lock();
    f.keys.aukWraps = { ...f.keys.aukWraps, password: wrap };
    expect(await store.unlockWithPassword(PASSWORD)).toBe(false);
    expect(store.lastError()).toBe('password');
    expect(await store.unlockWithPassword('Neues-Tresor-Passwort-2026')).toBe(true);
    expect(toast.present).not.toHaveBeenCalled();
  });

  it('without account keys: status «noKeys»', async () => {
    const f = await fixture();
    const { store, userKeysService } = await setup(f);
    userKeysService.mine.mockResolvedValue(undefined as unknown as UserKeysModel);
    expect(await store.unlockWithPassword(PASSWORD)).toBe(false);
    expect(store.status()).toBe('noKeys');
    expect(store.lastError()).toBe('noKeys');
  });

  it('lock() during an unlock that has not resolved yet: stays locked, nothing opened, no key kept', async () => {
    const f = await fixture();
    const { store, vaultService, userKeysService } = await setup(f);
    let release!: (k: UserKeysModel) => void;
    userKeysService.mine.mockImplementationOnce(() => new Promise<UserKeysModel>((r) => (release = r)));

    const unlocking = store.unlockWithPassword(PASSWORD);
    store.lock(); // e.g. sign-out while Argon2 runs
    release(f.keys);

    expect(await unlocking).toBe(false);
    expect(store.status()).toBe('locked');
    expect(vaultService.listMyVaults).not.toHaveBeenCalled();
    expect(store.heldSecrets()).toEqual({ decrypted: 0, vaultKeys: 0, auk: false, keyset: false, modals: 0 });
  });

  it('a late passkey unlock after a password unlock is discarded and does not close an open modal', async () => {
    const f = await fixture();
    const { store, prfService, vaultService, modal } = await setup(f);
    let answer!: (r: { credentialId: string; output: ArrayBuffer }) => void;
    prfService.evaluate.mockImplementationOnce(() => new Promise((r) => (answer = r)));

    const passkey = store.unlockWithPasskey();
    await vi.waitFor(() => expect(prfService.evaluate).toHaveBeenCalled());
    expect(await store.unlockWithPassword(PASSWORD)).toBe(true);
    void store.editItem(VK, undefined, class FakeEditModal {});
    await vi.waitFor(() => expect(modal.present).toHaveBeenCalled());

    answer({ credentialId: 'cred1', output: f.prfOutput.slice(0) });
    expect(await passkey).toBe(false);
    expect(store.status()).toBe('unlocked');
    expect(modal.dismiss).not.toHaveBeenCalled();
    expect(vaultService.listMyVaults).toHaveBeenCalledTimes(1);
  });

  it('a key read error leaves the status unchanged and sets lastError «offline» (never a false «noKeys»)', async () => {
    const f = await fixture();
    const { store, userKeysService } = await setup(f);
    userKeysService.mine.mockRejectedValue(new Error('unavailable'));

    expect(await store.unlockWithPassword(PASSWORD)).toBe(false);
    expect(store.status()).toBe('locked');
    expect(store.lastError()).toBe('offline');

    await store.refreshKeyStatus();
    expect(store.status()).toBe('locked');
    expect(store.lastError()).toBe('offline');
  });

  it('setupKeys refuses when the person already has keys, and when the keys cannot be read', async () => {
    const f = await fixture();
    const { store, userKeysService } = await setup(f);
    expect(await store.setupKeys(PASSWORD, 'ABCDE-FGHIJ-KLMNO-PQRST-UVWXY-Z')).toBe(false);
    expect(store.lastError()).toBe('keysExist');

    userKeysService.mine.mockRejectedValueOnce(new Error('unavailable'));
    expect(await store.setupKeys(PASSWORD, 'ABCDE-FGHIJ-KLMNO-PQRST-UVWXY-Z')).toBe(false);
    expect(store.lastError()).toBe('offline');
    expect(userKeysService.create).not.toHaveBeenCalled();
    expect(store.status()).toBe('locked');
  });

  it('replaceRecoveryCode (new Notfall-Kit): rewraps the key for the new code only, and only while unlocked', async () => {
    const f = await fixture();
    const { store, userKeysService } = await setup(f);
    const code = generateRecoveryCode();

    expect(await store.replaceRecoveryCode(code)).toBe(false);
    expect(store.lastError()).toBe('notUnlocked');
    expect(userKeysService.addWrap).not.toHaveBeenCalled();

    await store.unlockWithPassword(PASSWORD);
    expect(await store.replaceRecoveryCode(code)).toBe(true);
    expect(userKeysService.addWrap).toHaveBeenCalledTimes(1);
    const [pk, id, wrap] = userKeysService.addWrap.mock.calls[0];
    expect([pk, id, wrap.method]).toEqual([ME, 'recovery', 'recovery']);
    // the new code opens the account key; another code does not
    expect((await unwrapAukWithRecovery(wrap, code)).length).toBeGreaterThan(0);
    await expect(unwrapAukWithRecovery(wrap, generateRecoveryCode())).rejects.toThrow();

    expect(await store.replaceRecoveryCode('not a code')).toBe(false);
    expect(userKeysService.addWrap).toHaveBeenCalledTimes(1);
  });

  it('a failed read of the granter key marks the vault «unavailable», not «broken»', async () => {
    const f = await fixture();
    const { store, userKeysService } = await setup(f);
    userKeysService.of.mockRejectedValue(new Error('unavailable'));
    await store.unlockWithPassword(PASSWORD);
    await vi.waitFor(() => expect(store.vaultAccess()[VK]).toBe('unavailable'));
    expect(store.items().size).toBe(0);
  });

  it('lock() while a decryption is in flight: no plaintext is cached or shown afterwards', async () => {
    const f = await fixture();
    const { store, vaultService } = await setup(f);
    let open!: () => void;
    gate.decrypt = new Promise<void>((r) => (open = r));
    try {
      await store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(vaultService.items).toHaveBeenCalled());
      store.lock();
      open();
      await new Promise((r) => setTimeout(r, 50));
      expect(store.heldSecrets().decrypted).toBe(0);
      expect(store.items().size).toBe(0);
    } finally {
      gate.decrypt = undefined;
    }
  });

  it('an item at an older epoch without its chain key is «broken» and re-read once from the server; a tampered item is «broken», the rest decrypt', async () => {
    const f = await fixture();
    // the server re-read never answers here, so the first state stays observable
    const { store, vaultService } = await setup(f, { readItemFromServer: () => new Promise<VaultItemDoc | undefined>(() => undefined) });
    await store.unlockWithPassword(PASSWORD);

    await vi.waitFor(() => expect(store.items().size).toBe(3));
    expect(store.vaultAccess()[VK]).toBe('ok');
    expect(store.items().get('i1')).toEqual(payload('i1'));
    expect(store.items().get('i2')).toBe('broken');
    expect(store.items().get('i3')).toBe('broken');
    await vi.waitFor(() => expect(vaultService.readItemFromServer).toHaveBeenCalledWith(VK, 'i2'));
    expect(vaultService.readItemFromServer).toHaveBeenCalledTimes(1);
  });

  it('an outdated item becomes readable once the server copy at the current epoch arrives', async () => {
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

  it('saveFormModel keeps renamed and concealed custom fields', async () => {
    const f = await fixture();
    const { store } = await setup(f);
    await store.unlockWithPassword(PASSWORD);
    await vi.waitFor(() => expect(store.vaultAccess()[VK]).toBe('ok'));
    const custom = [{ label: 'PIN (neu)', value: '1234', concealed: true }, { label: 'Kundennummer', value: '77', concealed: false }];

    const ik = await store.saveItem(VK, undefined, { ...payload('mit Feldern'), custom });
    expect(store.items().get(ik as string)).toEqual({ ...payload('mit Feldern'), custom });
  });

  it('createVault (personal): seals my share and, with a backup key, the recovery share; refuses a second one', async () => {
    const f = await fixture();
    f.vault.ownerKind = 'responsibility'; // the fixture vault is no personal vault here
    const { store, vaultService } = await setup(f);
    await store.unlockWithPassword(PASSWORD);
    // not Once: the unlock's recovery-share check (addMissingRecoveryShares) reads the backup key as well
    vaultService.readBackupKey.mockResolvedValue(await signedBackupStub(f));
    (vaultService.readVault as ReturnType<typeof vi.fn>).mockImplementation(async (vk: string) => (vk === PV ? null : f.vault));

    // I3: the fixed id person_<personKey>, read first (a vault missing from my list is still found)
    expect(await store.createVault({ ownerKind: 'person', ownerKey: ME, name: 'Mein Tresor' })).toBe(PV);
    expect(vaultService.readVault).toHaveBeenCalledWith(PV);
    expect(vaultService.newItemKey).not.toHaveBeenCalled();
    const [v, shares] = vaultService.createVault.mock.calls[0] as unknown as [VaultModel, Record<string, VaultShareModel>];
    expect([v.okey, v.ownerKind, v.ownerKey, v.name, v.icon, v.createdBy]).toEqual([PV, 'person', ME, 'Mein Tresor', 'person', ME]);
    expect(Object.keys(shares).sort()).toEqual([VAULT_RECOVERY_SHARE_ID, ME].sort());
    expect(JSON.stringify(shares)).not.toContain('Mein Tresor');

    // someone else's personal vault is refused without a write
    expect(await store.createVault({ ownerKind: 'person', ownerKey: 'p2', name: 'x' })).toBeUndefined();
    expect(store.lastError()).toBe('failed');
    expect(vaultService.createVault).toHaveBeenCalledTimes(1);
  });

  it('createVault: two concurrent calls (double tap) make one vault', async () => {
    const f = await fixture();
    f.vault.ownerKind = 'responsibility';
    const { store, vaultService } = await setup(f);
    await store.unlockWithPassword(PASSWORD);
    let release!: () => void;
    vaultService.createVault.mockImplementationOnce(async (v: VaultModel) => {
      await new Promise<void>((r) => (release = r));
      return v.okey;
    });
    (vaultService.readVault as ReturnType<typeof vi.fn>).mockImplementation(async (vk: string) => (vk === PV ? null : f.vault));
    const first = store.createVault({ ownerKind: 'person', ownerKey: ME, name: 'Mein Tresor' });
    const second = store.createVault({ ownerKind: 'person', ownerKey: ME, name: 'Mein Tresor' });
    expect(await second).toBeUndefined();
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    release();
    expect(await first).toBe(PV);
    expect(vaultService.createVault).toHaveBeenCalledTimes(1);
  });

  it('createVault waits for the vault list after the unlock before deciding that I have no vault', async () => {
    const f = await fixture(); // the fixture vault is my personal vault
    const { store, vaultService } = await setup(f);
    const vaults$ = new Subject<VaultModel[]>();
    vaultService.listMyVaults.mockReturnValue(vaults$ as unknown as BehaviorSubject<VaultModel[]>);
    await store.unlockWithPassword(PASSWORD);
    expect(store.vaultsLoaded()).toBe(false);
    const pending = store.createVault({ ownerKind: 'person', ownerKey: ME, name: 'Mein Tresor' });
    vaults$.next([f.vault]);
    expect(await pending).toBeUndefined();
    expect(store.lastError()).toBe('vaultExists');
    expect(vaultService.createVault).not.toHaveBeenCalled();
  });

  it('a failed share write returns an error and leaves no blocking vault: the retry re-creates it in place', async () => {
    const f = await fixture();
    f.vault.ownerKind = 'responsibility';
    const { store, vaultService } = await setup(f);
    const vaults$ = new BehaviorSubject<VaultModel[]>([f.vault]);
    vaultService.listMyVaults.mockReturnValue(vaults$);
    (vaultService.myShare as ReturnType<typeof vi.fn>).mockImplementation(async (vk: string) => (vk === PV ? undefined : f.share));
    (vaultService.readVault as ReturnType<typeof vi.fn>).mockImplementation(async (vk: string) => (vk === PV ? null : f.vault));
    await store.unlockWithPassword(PASSWORD);
    vaultService.createVault.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }));

    expect(await store.createVault({ ownerKind: 'person', ownerKey: ME, name: 'Mein Tresor' })).toBeUndefined();
    expect(store.lastError()).toBe('failed');

    // the vault doc was written, my share was not: it shows up as «pending» at epoch 1
    const orphan = Object.assign(new VaultModel(TENANT), { okey: PV, ownerKind: 'person', ownerKey: ME, createdBy: ME, keyEpoch: 1, memberPersonKeys: [ME], hasRecoveryShare: false });
    (vaultService.readVault as ReturnType<typeof vi.fn>).mockImplementation(async (vk: string) => (vk === PV ? orphan : f.vault));
    vaults$.next([f.vault, orphan]);
    await vi.waitFor(() => expect(store.vaultAccess()[PV]).toBe('pending'));

    // this device's own failed attempt: the retry need not wait two minutes, but the server is still asked
    expect(await store.createVault({ ownerKind: 'person', ownerKey: ME, name: 'Mein Tresor' })).toBe(PV);
    expect(store.lastError()).toBeUndefined();
    expect(vaultService.myShareStrict).toHaveBeenCalledWith(PV, ME);
    expect(vaultService.createVault).toHaveBeenCalledTimes(1);
    const [v, shares, flag] = vaultService.completeVault.mock.calls[0] as unknown as [VaultModel, Record<string, VaultShareModel>, boolean];
    expect([v.okey, Object.keys(shares), flag]).toEqual([PV, [ME], false]);

    // a personal vault that is in use (my share opens it) is never re-created
    (vaultService.myShare as ReturnType<typeof vi.fn>).mockImplementation(async () => f.share);
    vaults$.next([Object.assign(new VaultModel(TENANT), { ...f.vault, okey: 'pv2', ownerKind: 'person', ownerKey: ME, keyEpoch: 3 })]);
    await vi.waitFor(() => expect(store.vaults()[0]?.okey).toBe('pv2'));
    expect(await store.createVault({ ownerKind: 'person', ownerKey: ME, name: 'x' })).toBeUndefined();
    expect(store.lastError()).toBe('vaultExists');
  });

  describe('an unfinished personal vault (its first share write failed, found after a reload)', () => {
    const pad = (n: number) => String(n).padStart(2, '0');
    const storeDateTime = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const dead = (minutesAgo: number) => Object.assign(new VaultModel(TENANT), {
      okey: PV, ownerKind: 'person', ownerKey: ME, createdBy: ME, keyEpoch: 1, memberPersonKeys: [ME], hasRecoveryShare: false, name: 'Mein Tresor',
      createdAt: storeDateTime(new Date(Date.now() - minutesAgo * 60_000)),
    });

    async function reloaded(v: VaultModel) {
      const f = await fixture();
      f.vault.ownerKind = 'responsibility';
      const ctx = await setup(f);
      ctx.vaultService.listMyVaults.mockReturnValue(new BehaviorSubject([f.vault, v]));
      (ctx.vaultService.myShare as ReturnType<typeof vi.fn>).mockImplementation(async (vk: string) => (vk === PV ? undefined : f.share));
      (ctx.vaultService.readVault as ReturnType<typeof vi.fn>).mockImplementation(async (vk: string) => (vk === PV ? v : f.vault));
      await ctx.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(ctx.store.vaultAccess()[PV]).toBe('pending'));
      return ctx;
    }

    it('after a reload, «Tresor fertig einrichten» is offered and completes the vault in place', async () => {
      const { store, vaultService } = await reloaded(dead(10));
      expect(store.unfinishedPersonalVault()?.okey).toBe(PV);
      expect(await store.finishPersonalVault()).toBe(PV);
      expect(vaultService.createVault).not.toHaveBeenCalled();
      const [v, shares, flag] = vaultService.completeVault.mock.calls[0] as unknown as [VaultModel, Record<string, VaultShareModel>, boolean];
      expect([v.okey, Object.keys(shares), flag]).toEqual([PV, [ME], false]);
    });

    it('a pending vault younger than two minutes is not completed (another device may still be writing its shares)', async () => {
      const { store, vaultService } = await reloaded(dead(0.5));
      expect(await store.finishPersonalVault()).toBeUndefined();
      expect(store.lastError()).toBe('vaultInSetup');
      expect(vaultService.myShareStrict).not.toHaveBeenCalled();
      expect(vaultService.completeVault).not.toHaveBeenCalled();
    });

    it('a server read error aborts with «offline» and writes nothing', async () => {
      const { store, vaultService } = await reloaded(dead(10));
      vaultService.myShareStrict.mockRejectedValueOnce(new Error('unavailable'));
      expect(await store.finishPersonalVault()).toBeUndefined();
      expect(store.lastError()).toBe('offline');
      expect(vaultService.completeVault).not.toHaveBeenCalled();
    });

    it('my share on the server, a later epoch or a set recovery flag aborts: the vault is in use', async () => {
      const { store, vaultService } = await reloaded(dead(10));
      (vaultService.readVault as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...dead(10), hasRecoveryShare: true });
      expect(await store.finishPersonalVault()).toBeUndefined();
      expect(store.lastError()).toBe('vaultExists');
      vaultService.myShareStrict.mockResolvedValueOnce({ keyEpoch: 1 } as VaultShareModel);
      expect(await store.finishPersonalVault()).toBeUndefined();
      expect(store.lastError()).toBe('vaultExists');
      (vaultService.readVault as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...dead(10), keyEpoch: 2 });
      expect(await store.finishPersonalVault()).toBeUndefined();
      expect(store.lastError()).toBe('vaultExists');
      expect(vaultService.completeVault).not.toHaveBeenCalled();
    });
  });

  it('createVault (office): without the creator as holder and without a backup key it is refused', async () => {
    const f = await fixture();
    const { store, vaultService } = await setup(f);
    await store.unlockWithPassword(PASSWORD);
    (vaultService.readVault as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null); // the office has no vault yet
    expect(await store.createVault({ ownerKind: 'responsibility', ownerKey: 'r1', name: 'Kasse', holderPersonKeys: ['p2'] })).toBeUndefined();
    expect(store.lastError()).toBe('noBackupKey');
    expect(vaultService.createVault).not.toHaveBeenCalled();
  });

  describe('office vault: one per responsibility (R32)', () => {
    const denied = () => Object.assign(new Error('denied'), { code: 'permission-denied' });

    it('is created under the fixed doc id office_<responsibilityKey>', async () => {
      const f = await fixture();
      const { store, vaultService } = await setup(f);
      await store.unlockWithPassword(PASSWORD);
      (vaultService.readVault as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
      expect(await store.createVault({ ownerKind: 'responsibility', ownerKey: 'r1', name: 'Kasse', holderPersonKeys: [ME] })).toBe('office_r1');
      expect(vaultService.readVault).toHaveBeenCalledWith('office_r1');
      const [v] = vaultService.createVault.mock.calls[0] as unknown as [VaultModel];
      expect(v.okey).toBe('office_r1');
      expect(vaultService.newItemKey).not.toHaveBeenCalled();
    });

    it('an office vault I cannot read (it exists, I am no member) is refused as officeVaultExists, nothing is written', async () => {
      const f = await fixture();
      const { store, vaultService } = await setup(f);
      await store.unlockWithPassword(PASSWORD);
      (vaultService.readVault as ReturnType<typeof vi.fn>).mockRejectedValueOnce(denied());
      expect(await store.createVault({ ownerKind: 'responsibility', ownerKey: 'r1', name: 'Kasse', holderPersonKeys: [ME] })).toBeUndefined();
      expect(store.lastError()).toBe('officeVaultExists');
      expect(store.lastErrorText()).not.toBe('');
      expect(vaultService.createVault).not.toHaveBeenCalled();
    });

    it('a create denied by the rules (another one won the race) is shown as officeVaultExists', async () => {
      const f = await fixture();
      const { store, vaultService } = await setup(f);
      await store.unlockWithPassword(PASSWORD);
      (vaultService.readVault as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null).mockRejectedValueOnce(denied());
      vaultService.createVault.mockRejectedValueOnce(denied());
      expect(await store.createVault({ ownerKind: 'responsibility', ownerKey: 'r1', name: 'Kasse', holderPersonKeys: [ME] })).toBeUndefined();
      expect(store.lastError()).toBe('officeVaultExists');
    });

    it('I3: a personal vault that exists but is missing from my list is not created twice', async () => {
      const f = await fixture();
      f.vault.ownerKind = 'responsibility';
      const { store, vaultService } = await setup(f);
      await store.unlockWithPassword(PASSWORD);
      const mine = Object.assign(new VaultModel(TENANT), { okey: PV, ownerKind: 'person', ownerKey: ME, createdBy: ME, keyEpoch: 2, memberPersonKeys: [ME] });
      (vaultService.readVault as ReturnType<typeof vi.fn>).mockImplementation(async (vk: string) => (vk === PV ? mine : f.vault));
      expect(await store.createVault({ ownerKind: 'person', ownerKey: ME, name: 'x' })).toBeUndefined();
      expect(store.lastError()).toBe('vaultExists');
      expect(vaultService.createVault).not.toHaveBeenCalled();
    });

    describe('I2: an office vault whose first share writes failed', () => {
      const ago = (m: number) => {
        const d = new Date(Date.now() - m * 60_000);
        const p = (n: number) => String(n).padStart(2, '0');
        return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
      };
      const unfinished = (p: Partial<VaultModel> = {}) => Object.assign(new VaultModel(TENANT), {
        okey: 'office_r1', ownerKind: 'responsibility', ownerKey: 'r1', createdBy: ME, keyEpoch: 1, memberPersonKeys: ['p2'], hasRecoveryShare: false, createdAt: ago(10), ...p,
      });
      async function admin(v: VaultModel) {
        const f = await fixture();
        const ctx = await setup(f);
        ctx.vaultService.readBackupKey.mockResolvedValue(await signedBackupStub(f));
        await ctx.store.unlockWithPassword(PASSWORD);
        (ctx.vaultService.readVault as ReturnType<typeof vi.fn>).mockImplementation(async (vk: string) => (vk === 'office_r1' ? v : f.vault));
        return ctx;
      }

      it('its creator (an admin, no member) finishes it in place with a fresh key once no member holds a share', async () => {
        const { store, vaultService } = await admin(unfinished());
        vaultService.pendingMembers.mockResolvedValue([{ personKey: 'p2', lastShareAt: '' }]);
        expect(await store.createVault({ ownerKind: 'responsibility', ownerKey: 'r1', name: 'Kasse', holderPersonKeys: ['p2'] })).toBe('office_r1');
        expect(vaultService.createVault).not.toHaveBeenCalled();
        const [v, shares, flag] = vaultService.completeVault.mock.calls[0] as unknown as [VaultModel, Record<string, VaultShareModel>, boolean];
        expect([v.okey, flag]).toEqual(['office_r1', false]);
        expect(Object.keys(shares)).toContain(VAULT_RECOVERY_SHARE_ID);
      });

      it('refused when a member already holds a share, when the flag is set, when another person created it, or when it is too young', async () => {
        let ctx = await admin(unfinished());
        ctx.vaultService.pendingMembers.mockResolvedValue([]);
        expect(await ctx.store.createVault({ ownerKind: 'responsibility', ownerKey: 'r1', name: 'Kasse', holderPersonKeys: ['p2'] })).toBeUndefined();
        expect(ctx.store.lastError()).toBe('officeVaultExists');
        for (const v of [unfinished({ hasRecoveryShare: true }), unfinished({ createdBy: 'p9' })]) {
          ctx = await admin(v);
          expect(await ctx.store.createVault({ ownerKind: 'responsibility', ownerKey: 'r1', name: 'Kasse', holderPersonKeys: ['p2'] })).toBeUndefined();
          expect(ctx.store.lastError()).toBe('officeVaultExists');
        }
        ctx = await admin(unfinished({ createdAt: ago(0.5) }));
        expect(await ctx.store.createVault({ ownerKind: 'responsibility', ownerKey: 'r1', name: 'Kasse', holderPersonKeys: ['p2'] })).toBeUndefined();
        expect(ctx.store.lastError()).toBe('vaultInSetup');
        expect(ctx.vaultService.completeVault).not.toHaveBeenCalled();
      });
    });

    it('a responsibility key that cannot form a vault id is refused before anything is read', async () => {
      const f = await fixture();
      const { store, vaultService } = await setup(f);
      await store.unlockWithPassword(PASSWORD);
      expect(await store.createVault({ ownerKind: 'responsibility', ownerKey: 'a|b', name: 'Kasse', holderPersonKeys: [ME] })).toBeUndefined();
      expect(store.lastError()).toBe('failed');
      expect(vaultService.createVault).not.toHaveBeenCalled();
    });
  });

  describe('opening my share: who granted it (C1) and a granter with replaced keys (I1)', () => {
    /** my share at epoch 2 granted by p7 (with p7's keys at the time), p7's current keys as `now` */
    async function grantedByP7(opts: { member?: boolean; replaced?: boolean } = {}) {
      const f = await fixture();
      const old = await createAccountKeys();
      const now = opts.replaced ? await createAccountKeys() : old;
      f.share = await grantShare({
        vaultKey: f.vaultKey, granter: old.keyset, granterPersonKey: 'p7', tenantId: TENANT, vaultDocKey: VK, keyEpoch: 2,
        recipient: f.keyset.publicKeys, recipientPersonKey: ME,
      });
      if (opts.member) f.vault.memberPersonKeys = [ME, 'p7'];
      f.vault.createdAt = '20260101000000';
      const p7 = Object.assign(new UserKeysModel(TENANT), {
        okey: 'p7', identityPublicKey: now.keyset.publicKeys.identity, signingPublicKey: now.keyset.publicKeys.signing,
        keysReplacedAt: opts.replaced ? '20261201000000' : '',
      });
      const ctx = await setup(f);
      ctx.userKeysService.of.mockImplementation(async () => ({ p7 }));
      return { f, ...ctx };
    }

    it('C1: a share from someone who is no member, outgoing holder, creator or trustee is never opened', async () => {
      const { store, vaultService } = await grantedByP7();
      await store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(store.vaultAccess()[VK]).toBe('broken'));
      expect(vaultService.readBackupKey).toHaveBeenCalled();
      expect(store.heldSecrets().vaultKeys).toBe(0);
    });

    it('C1: the same share opens when its granter is a member, or a trustee (recovery)', async () => {
      const a = await grantedByP7({ member: true });
      await a.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(a.store.vaultAccess()[VK]).toBe('ok'));
      const b = await grantedByP7();
      b.vaultService.readBackupKey.mockResolvedValue({ okey: TENANT, trusteePersonKeys: ['p7'] } as unknown as VaultBackupKeyModel);
      await b.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(b.store.vaultAccess()[VK]).toBe('ok'));
    });

    it('I1: a member who replaced their keys later — the share opens when its key decrypts an item of this epoch', async () => {
      const { store, vaultService, f } = await grantedByP7({ member: true, replaced: true });
      vaultService.itemsStrict.mockResolvedValue([f.current]);
      await store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(store.vaultAccess()[VK]).toBe('ok'));
      expect(vaultService.itemsStrict).toHaveBeenCalledWith(VK);
    });

    it('R36: the successor unlocks after endHandover (outgoing holder p7 gone, rotation pending) — opens and rotates', async () => {
      const { store, vaultService, userKeysService, f } = await grantedByP7();
      Object.assign(f.vault, { memberPersonKeys: [ME], handoverFrom: '', needsRotation: true });
      const p7 = (await userKeysService.of(['p7']))['p7'];
      userKeysService.of.mockImplementation(async (keys: string[]) => Object.fromEntries(
        keys.map((k) => [k, k === 'p7' ? p7 : f.keys] as const)));
      await store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(store.vaultAccess()[VK]).toBe('ok'));
      await vi.waitFor(() => expect(vaultService.rotateShares).toHaveBeenCalledTimes(1));
    });

    it('R36: a member whose share came from a leaver opens while the rotation is pending, and stays broken once it is not', async () => {
      const a = await grantedByP7();
      Object.assign(a.f.vault, { memberPersonKeys: [ME, 'p2'], handoverFrom: '', needsRotation: true });
      await a.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(a.store.vaultAccess()[VK]).toBe('ok'));
      const b = await grantedByP7();
      Object.assign(b.f.vault, { memberPersonKeys: [ME, 'p2'], handoverFrom: '', needsRotation: false });
      await b.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(b.store.vaultAccess()[VK]).toBe('broken'));
      expect(b.store.heldSecrets().vaultKeys).toBe(0);
    });

    it('I1: without an item that confirms the key (empty vault, failed read) the share stays broken', async () => {
      const { store, vaultService } = await grantedByP7({ member: true, replaced: true });
      vaultService.itemsStrict.mockRejectedValue(new Error('unavailable'));
      await store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(store.vaultAccess()[VK]).toBe('broken'));
      expect(store.heldSecrets().vaultKeys).toBe(0);
    });
  });

  it('deleting a document item deletes its encrypted file after the item', async () => {
    const f = await fixture();
    const { store, vaultService } = await setup(f);
    await store.unlockWithPassword(PASSWORD);
    await vi.waitFor(() => expect(store.vaultAccess()[VK]).toBe('ok'));
    const doc: VaultItemPayload = { ...payload('Vertrag'), type: 'document', fields: { description: '' },
      file: { fileId: 'f1', name: 'v.pdf', mimeType: 'application/pdf', size: 10, dek: 'AAAA' } };
    await store.saveItem(VK, undefined, doc);

    expect(await store.deleteItem(VK, 'new1')).toBe(true);
    expect(vaultService.deleteItem).toHaveBeenCalledWith(VK, 'new1');
    expect(vaultService.deleteFile).toHaveBeenCalledWith(VK, 'f1');
    expect(store.items().has('new1')).toBe(false);
  });

  describe('auto-lock on the account with a device override (§15.6)', () => {
    const clean = () => {
      localStorage.removeItem(vaultAutoLockStorageKey(ME));
      localStorage.removeItem(vaultAutoLockDeviceKey(ME));
    };

    it('the account value applies on a fresh device', async () => {
      clean();
      const f = await fixture();
      f.keys.autoLockMinutes = 25;
      const { store } = await setup(f);
      expect(store.autoLockMinutes()).toBe(10);
      expect(await store.unlockWithPassword(PASSWORD)).toBe(true);
      expect(store.autoLockMinutes()).toBe(25);
      await store.setAutoLockMinutes(5, 'account');
      expect(store.autoLockMinutes()).toBe(5);
      expect(localStorage.getItem(vaultAutoLockDeviceKey(ME))).toBeNull();
      clean();
    });

    it('a device override wins and survives an account change', async () => {
      clean();
      const f = await fixture();
      f.keys.autoLockMinutes = 25;
      const { store, userKeysService } = await setup(f);
      await store.unlockWithPassword(PASSWORD);
      await store.setAutoLockMinutes(3, 'device');
      expect(store.autoLockMinutes()).toBe(3);
      expect(localStorage.getItem(vaultAutoLockDeviceKey(ME))).toBe('3');
      expect(userKeysService.setAutoLockMinutes).not.toHaveBeenCalled();
      await store.setAutoLockMinutes(40, 'account');
      expect(userKeysService.setAutoLockMinutes).toHaveBeenCalledWith(ME, 40);
      expect(store.accountAutoLockMinutes()).toBe(40);
      expect(store.autoLockMinutes()).toBe(3);
      clean();
    });

    it('clearing the override falls back to the account at once (timer re-armed)', async () => {
      clean();
      const f = await fixture();
      f.keys.autoLockMinutes = 25;
      const { store } = await setup(f);
      await store.unlockWithPassword(PASSWORD);
      await store.setAutoLockMinutes(3, 'device');
      const timeout = vi.spyOn(globalThis, 'setTimeout');
      store.clearDeviceAutoLock();
      expect(store.autoLockMinutes()).toBe(25);
      expect(localStorage.getItem(vaultAutoLockDeviceKey(ME))).toBeNull();
      expect(timeout).toHaveBeenCalledWith(expect.any(Function), 25 * 60_000);
      timeout.mockRestore();
      store.lock();
      clean();
    });

    it('the old localStorage value moves to the account once and is removed', async () => {
      clean();
      const f = await fixture();
      localStorage.setItem(vaultAutoLockStorageKey(ME), '15');
      const { store, userKeysService } = await setup(f);
      await store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(userKeysService.setAutoLockMinutes).toHaveBeenCalledWith(ME, 15));
      expect(store.autoLockMinutes()).toBe(15);
      expect(localStorage.getItem(vaultAutoLockStorageKey(ME))).toBeNull();
      store.lock();
      // an account that has a value keeps it; the old key is dropped all the same
      const g = await fixture();
      g.keys.autoLockMinutes = 30;
      localStorage.setItem(vaultAutoLockStorageKey(ME), '15');
      const second = await setup(g);
      await second.store.unlockWithPassword(PASSWORD);
      expect(second.store.autoLockMinutes()).toBe(30);
      expect(second.userKeysService.setAutoLockMinutes).not.toHaveBeenCalled();
      expect(localStorage.getItem(vaultAutoLockStorageKey(ME))).toBeNull();
      clean();
    });

    it('an out-of-range account value is clamped', async () => {
      clean();
      const f = await fixture();
      f.keys.autoLockMinutes = 500;
      const { store } = await setup(f);
      await store.unlockWithPassword(PASSWORD);
      expect(store.autoLockMinutes()).toBe(60);
      await store.setAutoLockMinutes(500, 'device');
      expect(store.autoLockMinutes()).toBe(60);
      clean();
    });
  });

  describe('pending members, confirm, handover and rotation (§6.2–§6.4)', () => {
    const P2 = 'p2';
    const OUT = 'p0';

    /** another person with account keys */
    async function person(personKey: string, keysReplacedAt = '') {
      const { keyset } = await createAccountKeys();
      const k = Object.assign(new UserKeysModel(TENANT), {
        okey: personKey, identityPublicKey: keyset.publicKeys.identity, signingPublicKey: keyset.publicKeys.signing, keysReplacedAt,
      });
      return { keyset, keys: k };
    }

    /** userKeysService.of over a registry of persons */
    function keysOf(registry: Record<string, UserKeysModel>) {
      return async (pks: string[]) => Object.fromEntries(pks.filter((pk) => registry[pk]).map((pk) => [pk, registry[pk]]));
    }

    const nowDateTime = () => {
      const d = new Date();
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    };

    async function openShareAs(share: VaultShareModel, me: UnlockedKeyset, myPersonKey: string, granter: UserKeysModel, epoch: number) {
      return openShare({ share, me, myPersonKey, granterSigningKey: granter.signingPublicKey, tenantId: TENANT, vaultDocKey: VK, expectedEpoch: epoch });
    }

    it('confirmMember writes one signed share for the pending person that opens with their keys', async () => {
      const f = await fixture();
      f.vault.memberPersonKeys = [ME, P2];
      const p2 = await person(P2);
      const t = await setup(f);
      t.userKeysService.of.mockImplementation(keysOf({ [ME]: f.keys, [P2]: p2.keys }));
      t.vaultService.pendingMembers.mockResolvedValue([{ personKey: P2, lastShareAt: '' }]);

      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.store.pending()[VK]?.map((p) => p.personKey)).toEqual([P2]));
      expect(t.store.pending()[VK][0]).toMatchObject({ hasKeys: true, needsFingerprint: false });

      expect(await t.store.confirmMember(VK, P2)).toBe(true);
      expect(t.vaultService.writeShare).toHaveBeenCalledTimes(1);
      const [vk, shareId, share] = t.vaultService.writeShare.mock.calls[0] as unknown as [string, string, VaultShareModel];
      expect([vk, shareId, share.keyEpoch, share.grantedBy]).toEqual([VK, P2, 2, ME]);
      expect(await openShareAs(share, p2.keyset, P2, f.keys, 2)).toEqual(f.vaultKey);
      expect(t.vaultService.endHandover).not.toHaveBeenCalled();
    });

    it('new keys: the confirm needs «Ich habe den Code verglichen» — in the store and in the dialog', async () => {
      const f = await fixture();
      f.vault.memberPersonKeys = [ME, P2];
      const p2 = await person(P2, nowDateTime());
      const t = await setup(f);
      t.userKeysService.of.mockImplementation(keysOf({ [ME]: f.keys, [P2]: p2.keys }));
      t.vaultService.pendingMembers.mockResolvedValue([{ personKey: P2, lastShareAt: '' }]);
      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.store.pending()[VK]?.[0]?.needsFingerprint).toBe(true));

      // the store refuses without the comparison
      expect(await t.store.confirmMember(VK, P2)).toBe(false);
      expect(t.store.lastError()).toBe('noFingerprint');
      expect(t.vaultService.writeShare).not.toHaveBeenCalled();

      // the dialog shows the fingerprint (6 × 5 digits) and is valid only with the checkbox ticked
      const opening = t.store.openConfirmMember(VK, P2);
      await vi.waitFor(() => expect(t.modal.present).toHaveBeenCalled());
      const props = (t.modalController.create.mock.calls.at(-1) as unknown as [{ componentProps: { model: ReturnType<typeof newVaultConfirmFormModel> } }])[0].componentProps.model;
      expect(props.needsFingerprint).toBe(true);
      expect(props.fingerprint).toMatch(/^\d{5}( \d{5}){5}$/);
      expect(vaultConfirmValidations(props).hasErrors('compared')).toBe(true);
      expect(vaultConfirmValidations({ ...props, compared: true }).hasErrors()).toBe(false);
      await t.modal.dismiss({ ...props, compared: true }, 'confirm');
      expect(await opening).toBe(true);
      expect(t.vaultService.writeShare).toHaveBeenCalledTimes(1);
    }, 30_000);

    it('confirming the successor while a handover window is open ends it (endHandover); the outgoing holder does not', async () => {
      const f = await fixture();
      Object.assign(f.vault, { ownerKind: 'responsibility', ownerKey: 'r1', memberPersonKeys: [ME, P2, OUT], handoverFrom: OUT, handoverUntil: '20991231' });
      const p2 = await person(P2);
      const t = await setup(f);
      t.userKeysService.of.mockImplementation(keysOf({ [ME]: f.keys, [P2]: p2.keys }));
      t.vaultService.readResponsibleHolder.mockResolvedValue(P2);
      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.store.vaultAccess()[VK]).toBe('ok'));

      expect(await t.store.confirmMember(VK, P2)).toBe(true);
      expect(t.vaultService.endHandover).toHaveBeenCalledExactlyOnceWith(VK);
    });

    it('the outgoing holder confirming the successor leaves the end to the successor’s client', async () => {
      const f = await fixture();
      Object.assign(f.vault, { ownerKind: 'responsibility', ownerKey: 'r1', memberPersonKeys: [ME, P2], handoverFrom: ME, handoverUntil: '20991231' });
      const p2 = await person(P2);
      const t = await setup(f);
      t.userKeysService.of.mockImplementation(keysOf({ [ME]: f.keys, [P2]: p2.keys }));
      t.vaultService.readResponsibleHolder.mockResolvedValue(P2);
      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.store.vaultAccess()[VK]).toBe('ok'));

      expect(await t.store.confirmMember(VK, P2)).toBe(true);
      expect(t.vaultService.endHandover).not.toHaveBeenCalled();
    });

    it('the successor’s client ends the handover after the unlock once another member confirmed it', async () => {
      const f = await fixture();
      const out = await person(OUT);
      Object.assign(f.vault, { ownerKind: 'responsibility', ownerKey: 'r1', memberPersonKeys: [ME, OUT], handoverFrom: OUT, handoverUntil: '20991231' });
      const t = await setup(f);
      t.vaultService.myShare.mockResolvedValue(await grantShare({
        vaultKey: f.vaultKey, granter: out.keyset, granterPersonKey: OUT, tenantId: TENANT, vaultDocKey: VK, keyEpoch: 2,
        recipient: f.keyset.publicKeys, recipientPersonKey: ME,
      }));
      t.userKeysService.of.mockImplementation(keysOf({ [ME]: f.keys, [OUT]: out.keys }));
      t.vaultService.readResponsibleHolder.mockResolvedValue(ME);

      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.vaultService.endHandover).toHaveBeenCalledExactlyOnceWith(VK));
    });

    it('a share I granted myself never ends a handover (no member confirmed me)', async () => {
      const f = await fixture();
      Object.assign(f.vault, { ownerKind: 'responsibility', ownerKey: 'r1', memberPersonKeys: [ME, OUT], handoverFrom: OUT, handoverUntil: '20991231' });
      const t = await setup(f);
      t.vaultService.readResponsibleHolder.mockResolvedValue(ME);
      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.store.vaultAccess()[VK]).toBe('ok'));
      await new Promise((r) => setTimeout(r, 20));
      expect(t.vaultService.endHandover).not.toHaveBeenCalled();
    });

    it('rotation rewrites the members’ shares plus the recovery share in one call; the items follow in batches under the new key', async () => {
      const f = await fixture();
      Object.assign(f.vault, { memberPersonKeys: [ME, P2], needsRotation: true });
      const p2 = await person(P2);
      const t = await setup(f);
      t.userKeysService.of.mockImplementation(keysOf({ [ME]: f.keys, [P2]: p2.keys }));
      t.vaultService.itemsStrict.mockResolvedValue([f.current, f.freshI2]);
      t.vaultService.readBackupKey.mockResolvedValue(await signedBackupStub(f));

      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.vaultService.rotateShares).toHaveBeenCalledTimes(1));
      const [vk, expected, r] = t.vaultService.rotateShares.mock.calls[0];
      expect([vk, expected, r.hasRecoveryShare]).toEqual([VK, 2, true]);
      expect(Object.keys(r.shares).sort()).toEqual([VAULT_RECOVERY_SHARE_ID, ME, P2].sort());
      expect(r.shares[VAULT_RECOVERY_SHARE_ID].backupKeyId).toBe('bk1');
      // the new key opens from both member shares; the items are re-encrypted afterwards at epoch 3
      const newKey = await openShareAs(r.shares[ME], f.keyset, ME, f.keys, 3);
      expect(await openShareAs(r.shares[P2], p2.keyset, P2, f.keys, 3)).toEqual(newKey);
      expect(newKey).not.toEqual(f.vaultKey);
      await vi.waitFor(() => expect(t.vaultService.reencryptBatch).toHaveBeenCalledTimes(1));
      const [, epoch, updates] = t.vaultService.reencryptBatch.mock.calls[0];
      expect(epoch).toBe(3);
      const titles = await Promise.all(updates.map((u) => decryptItem(newKey, u.update, { tenantId: TENANT, vaultDocKey: VK, itemKey: u.okey, keyEpoch: 3 }).then((p) => p.title)));
      expect(titles.sort()).toEqual(['i1', 'i2']);
      expect(Object.fromEntries(updates.map((u) => [u.okey, u.readCiphertext]))).toEqual({ i1: f.current.ciphertext, i2: f.freshI2.ciphertext });
      expect(t.store.leaverHints()).toEqual({}); // no leaver entry in the vault document: nothing to hint (§15.4)
      expect(t.store.lastError()).toBeUndefined();
    });

    it('§15 gap 4: the dealer\'s keys read is denied (detached) — the rotation still goes ahead, without a _recovery share', async () => {
      const f = await fixture();
      Object.assign(f.vault, { memberPersonKeys: [ME, P2], needsRotation: true, hasRecoveryShare: true });
      const p2 = await person(P2);
      const dealer = await person('p9'); // detached from the tenant: its userKeys read is denied
      const t = await setup(f);
      const known = keysOf({ [ME]: f.keys, [P2]: p2.keys });
      t.userKeysService.of.mockImplementation(async (pks: string[]) => {
        if (pks.includes('p9')) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
        return known(pks);
      });
      t.vaultService.itemsStrict.mockResolvedValue([f.current, f.freshI2]);
      const pair = await generateIdentityKeyPair();
      const b = {
        okey: TENANT, backupKeyId: 'bk1', publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
        threshold: 2, trusteePersonKeys: [ME, 'p9'], dealerPersonKey: 'p9',
      } as unknown as VaultBackupKeyModel;
      t.vaultService.readBackupKey.mockResolvedValue({ ...b, dealerSignature: await signBackupKeyDoc(dealer.keyset, backupKeyDocOf(b)) } as VaultBackupKeyModel);

      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.vaultService.rotateShares).toHaveBeenCalledTimes(1));
      const [vk, expected, r] = t.vaultService.rotateShares.mock.calls[0];
      expect([vk, expected, r.hasRecoveryShare]).toEqual([VK, 2, false]);
      expect(Object.keys(r.shares).sort()).toEqual([ME, P2].sort()); // no _recovery: nothing is wrapped to an unchecked key
      const newKey = await openShareAs(r.shares[ME], f.keyset, ME, f.keys, 3);
      expect(await openShareAs(r.shares[P2], p2.keyset, P2, f.keys, 3)).toEqual(newKey);
      await vi.waitFor(() => expect(t.vaultService.reencryptBatch).toHaveBeenCalledTimes(1));
      expect(t.vaultService.addRecoveryShare).not.toHaveBeenCalled();
      expect(t.store.backupKeyTrust()).toBe('invalid');
      expect(t.store.lastError()).toBeUndefined();
    });

    it('I1: an item another device creates at the old epoch while the rotation runs is re-encrypted afterwards, never left at the old key', async () => {
      const f = await fixture();
      Object.assign(f.vault, { needsRotation: true });
      const backend = { epoch: 2, items: [f.current] as VaultItemDoc[] };
      const t = await setup(f);
      t.vaultService.readVault.mockImplementation(async () => ({ ...f.vault, keyEpoch: backend.epoch, needsRotation: backend.epoch === 2 }));
      t.vaultService.itemsStrict.mockImplementation(async () => backend.items.map((d) => ({ ...d })));
      t.vaultService.rotateShares.mockImplementation(async (vk, expected) => {
        if (backend.epoch !== expected) throw new VaultEpochConflictError(vk, expected, backend.epoch);
        backend.items.push(f.freshI2); // another device's save at epoch 2 committed just before the epoch raise
        backend.epoch++;
      });
      t.vaultService.reencryptBatch.mockImplementation(async (vk, epoch, updates) => {
        let written = 0;
        backend.items = backend.items.map((d) => {
          const u = updates.find((x) => x.okey === d.okey);
          if (!u || u.readCiphertext !== d.ciphertext || d.keyEpoch >= epoch) return d;
          written++;
          return { ...d, ...u.update };
        });
        return { written, skipped: updates.length - written, deferred: [], tooLarge: [] };
      });

      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.vaultService.dropPreviousKeys).toHaveBeenCalledTimes(1));
      expect(backend.items.map((d) => [d.okey, d.keyEpoch])).toEqual([['i1', 3], ['i2', 3]]);
      const newKey = await openShareAs(t.vaultService.rotateShares.mock.calls[0][2].shares[ME], f.keyset, ME, f.keys, 3);
      const titles = await Promise.all(backend.items.map((d) => decryptItem(newKey, d, { tenantId: TENANT, vaultDocKey: VK, itemKey: d.okey, keyEpoch: 3 }).then((p) => p.title)));
      expect(titles).toEqual(['i1', 'i2']);
      expect(t.store.lastError()).toBeUndefined();
    });

    it('I2: keys replaced while the confirm dialog is open are refused (conflict) — the share goes only to the keys whose code was compared', async () => {
      const f = await fixture();
      f.vault.memberPersonKeys = [ME, P2];
      const p2 = await person(P2, nowDateTime());
      const evil = await person(P2, nowDateTime());
      const t = await setup(f);
      const registry: Record<string, UserKeysModel> = { [ME]: f.keys, [P2]: p2.keys };
      t.userKeysService.of.mockImplementation(keysOf(registry));
      t.vaultService.pendingMembers.mockResolvedValue([{ personKey: P2, lastShareAt: '' }]);
      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.store.pending()[VK]?.[0]?.needsFingerprint).toBe(true));

      const opening = t.store.openConfirmMember(VK, P2);
      await vi.waitFor(() => expect(t.modal.present).toHaveBeenCalled());
      const props = (t.modalController.create.mock.calls.at(-1) as unknown as [{ componentProps: { model: ReturnType<typeof newVaultConfirmFormModel> } }])[0].componentProps.model;
      registry[P2] = evil.keys; // the keys change between the dialog and the confirm
      await t.modal.dismiss({ ...props, compared: true }, 'confirm');
      expect(await opening).toBe(false);
      expect(t.store.lastError()).toBe('conflict');
      expect(t.vaultService.writeShare).not.toHaveBeenCalled();

      // a «compared» without the fingerprint it refers to is no comparison
      expect(await t.store.confirmMember(VK, P2, true)).toBe(false);
      expect(t.store.lastError()).toBe('noFingerprint');
      expect(t.vaultService.writeShare).not.toHaveBeenCalled();
    }, 30_000);

    it('rotation: an item that does not decrypt does not block it — it stays below the epoch and the chain is kept', async () => {
      const f = await fixture();
      Object.assign(f.vault, { needsRotation: true });
      const t = await setup(f);
      t.vaultService.itemsStrict.mockResolvedValue(f.docs.filter((d) => d.keyEpoch === 2)); // i1 and the tampered i3
      t.vaultService.readVault.mockImplementation(async () => ({ ...f.vault, keyEpoch: t.vaultService.rotateShares.mock.calls.length ? 3 : 2 }));
      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.vaultService.reencryptBatch).toHaveBeenCalledTimes(1));
      expect(t.vaultService.rotateShares).toHaveBeenCalledTimes(1);
      expect(t.vaultService.reencryptBatch.mock.calls[0][2].map((u) => u.okey)).toEqual(['i1']);
      await vi.waitFor(() => expect(t.store.rotation()).toEqual({}));
      expect(t.vaultService.dropPreviousKeys).not.toHaveBeenCalled();
    });

    it('R3: two devices rotate at the same epoch — one wins, the other aborts, reloads and writes nothing', async () => {
      const f = await fixture();
      Object.assign(f.vault, { needsRotation: true });
      const backend = { epoch: 2, written: [] as VaultShareRotation[] };
      let release!: () => void;
      const barrier = new Promise<void>((r) => (release = r));
      const fakeRotate = async (vk: string, expected: number, r: VaultShareRotation) => {
        await barrier;
        if (backend.epoch !== expected) throw new VaultEpochConflictError(vk, expected, backend.epoch);
        backend.epoch++;
        backend.written.push(r);
      };
      const a = await setup(f);
      const b = await setup(f);
      for (const d of [a, b]) {
        d.vaultService.rotateShares.mockImplementation(fakeRotate);
        d.vaultService.itemsStrict.mockResolvedValueOnce([f.current]);
      }

      await a.store.unlockWithPassword(PASSWORD);
      await b.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => {
        expect(a.vaultService.rotateShares).toHaveBeenCalledTimes(1);
        expect(b.vaultService.rotateShares).toHaveBeenCalledTimes(1);
      });
      const readsBefore = a.vaultService.readVault.mock.calls.length + b.vaultService.readVault.mock.calls.length;
      release();
      await vi.waitFor(() => expect(a.store.rotation()).toEqual({}));
      await vi.waitFor(() => expect(b.store.rotation()).toEqual({}));

      expect(backend.epoch).toBe(3);
      expect(backend.written).toHaveLength(1); // only one new key was ever written
      expect(a.vaultService.readVault.mock.calls.length + b.vaultService.readVault.mock.calls.length).toBe(readsBefore + 1); // the loser reloaded
      expect(a.store.lastError()).toBeUndefined();
      expect(b.store.lastError()).toBeUndefined();
    });

    it('lock() clears pending lists, rotation progress and leaver hints', async () => {
      const f = await fixture();
      f.vault.memberPersonKeys = [ME, P2];
      const p2 = await person(P2);
      const t = await setup(f);
      t.userKeysService.of.mockImplementation(keysOf({ [ME]: f.keys, [P2]: p2.keys }));
      t.vaultService.pendingMembers.mockResolvedValue([{ personKey: P2, lastShareAt: '' }]);
      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.store.pending()[VK]).toHaveLength(1));
      t.store.lock();
      expect([t.store.pending(), t.store.rotation(), t.store.leaverHints()]).toEqual([{}, {}, {}]);
    });

    describe('leaver hint from the vault document (§15.4)', () => {
      const LEFT = '20261201100000';
      const leaver = (personKey: string, keyEpoch: number) => ({ personKey, leftAt: LEFT, keyEpoch });
      const hintsAfterUnlock = async (t: Awaited<ReturnType<typeof setup>>) => {
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(Object.keys(t.store.itemMeta()).sort()).toEqual(['i1', 'i2', 'i3']));
        return t.store.leaverHints();
      };

      it('the hint survives a reload (built from vault.leavers)', async () => {
        const f = await fixture();
        f.vault.leavers = [leaver('p2', 2)];
        const first = await setup(f);
        const hint = (await hintsAfterUnlock(first))[VK];
        expect(hint?.map((h) => [h.personKey, h.name, [...h.itemKeys].sort()])).toEqual([['p2', '', ['i1', 'i2', 'i3']]]);
        // a new session (reload) reads the same document and shows the same hint, with no session state
        const second = await setup(f);
        expect((await hintsAfterUnlock(second))[VK]?.[0].itemKeys.sort()).toEqual(['i1', 'i2', 'i3']);
      });

      it('an entry edited after the leaver left is not listed', async () => {
        const f = await fixture();
        f.vault.leavers = [leaver('p2', 1)];
        f.current.updatedAt = '20261202000000'; // i1 edited after p2 left, at a newer epoch
        f.freshI2.updatedAt = '20261130000000'; // i2 edited before p2 left
        f.docs[2].updatedAt = '20261202000000';
        const t = await setup(f);
        const hints = await hintsAfterUnlock(t);
        expect(hints[VK]).toEqual([{ personKey: 'p2', name: '', itemKeys: ['i2'] }]);
      });

      it('a leaver without matching entries shows nothing', async () => {
        const f = await fixture();
        f.vault.leavers = [leaver('p2', 1)];
        f.current.updatedAt = '20261202000000';
        f.freshI2.updatedAt = '20261202000000';
        f.docs[2].updatedAt = '20261202000000';
        const t = await setup(f);
        expect(await hintsAfterUnlock(t)).toEqual({});
      });

      it('dismiss removes only that leaver', async () => {
        const f = await fixture();
        f.vault.leavers = [leaver('p2', 2), leaver('p3', 2)];
        const vaults = new BehaviorSubject([f.vault]);
        const t = await setup(f);
        t.vaultService.listMyVaults.mockReturnValue(vaults);
        t.vaultService.removeLeaver.mockImplementation(async (_vk, personKey) => {
          vaults.next([Object.assign(new VaultModel(TENANT), f.vault, { leavers: f.vault.leavers.filter((l) => l.personKey !== personKey) })]);
        });
        const hints = await hintsAfterUnlock(t);
        expect(hints[VK]?.map((h) => h.personKey)).toEqual(['p2', 'p3']);
        expect(await t.store.dismissLeaver(VK, 'p2')).toBe(true);
        expect(t.vaultService.removeLeaver).toHaveBeenCalledExactlyOnceWith(VK, 'p2');
        await vi.waitFor(() => expect(t.store.leaverHints()[VK]?.map((h) => h.personKey)).toEqual(['p3']));
      });
    });

    describe('resumable rotation (§15.6)', () => {
      const ctx = { tenantId: TENANT, vaultDocKey: VK };
      const itemAt = async (okey: string, key: Uint8Array, epoch: number, updatedAt = ''): Promise<VaultItemDoc> => ({
        ...(await encryptItem(key, payload(okey), { ...ctx, itemKey: okey, keyEpoch: epoch })),
        okey, createdAt: '', updatedAt, updatedBy: ME, tenants: [TENANT], isArchived: false,
      });
      const never = () => new Promise<void>(() => undefined);

      /** The fixture vault after another device rotated it to epoch 3: my share carries the chain (epoch 2 = f.vaultKey). */
      async function rotatedTo3(f: Fixture): Promise<Uint8Array> {
        const k3 = createVaultKey();
        const previousKeys = await sealPreviousKeys({ newKey: k3, newEpoch: 3, oldKey: f.vaultKey, oldEpoch: 2, oldChain: new Map(), ...ctx });
        f.vault.keyEpoch = 3;
        f.share = await grantShare({
          vaultKey: k3, granter: f.keyset, granterPersonKey: ME, ...ctx, keyEpoch: 3, recipient: f.keyset.publicKeys, recipientPersonKey: ME, previousKeys,
        });
        return k3;
      }

      /** A backend with the server's rules for the epoch, the shares and the items (rotateShares, reencryptBatch, dropPreviousKeys). */
      function backendFor(t: Awaited<ReturnType<typeof setup>>, f: Fixture, items: VaultItemDoc[]) {
        const b = {
          epoch: f.vault.keyEpoch,
          needsRotation: !!f.vault.needsRotation,
          items: [...items],
          shares: { [ME]: f.share } as Record<string, VaultShareModel>,
          batches: [] as string[][],
          drops: [] as string[][],
          /** while set, every reencryptBatch waits for it first */
          hold: undefined as Promise<void> | undefined,
          live: new BehaviorSubject<VaultItemDoc[]>([...items]),
        };
        t.vaultService.readVault.mockImplementation(async () => ({ ...f.vault, keyEpoch: b.epoch, needsRotation: b.needsRotation }));
        t.vaultService.itemsStrict.mockImplementation(async () => b.items.map((d) => ({ ...d })));
        t.vaultService.items.mockImplementation(() => b.live);
        t.vaultService.myShare.mockImplementation(async () => b.shares[ME]);
        t.vaultService.rotateShares.mockImplementation(async (vk, expected, r) => {
          if (b.epoch !== expected) throw new VaultEpochConflictError(vk, expected, b.epoch);
          b.epoch++;
          b.needsRotation = false;
          Object.assign(b.shares, r.shares);
        });
        t.vaultService.reencryptBatch.mockImplementation(async (vk, epoch, updates) => {
          if (b.hold) await b.hold;
          if (b.epoch !== epoch) throw new VaultEpochConflictError(vk, epoch, b.epoch);
          b.batches.push(updates.map((u) => u.okey));
          let written = 0;
          b.items = b.items.map((d) => {
            const u = updates.find((x) => x.okey === d.okey);
            if (!u || u.readCiphertext !== d.ciphertext || d.keyEpoch >= epoch) return d;
            written++;
            return { ...d, ...u.update };
          });
          return { written, skipped: updates.length - written, deferred: [], tooLarge: [] };
        });
        t.vaultService.dropPreviousKeys.mockImplementation(async (vk, epoch, ids) => {
          if (b.epoch !== epoch) throw new VaultEpochConflictError(vk, epoch, b.epoch);
          b.drops.push(ids);
          for (const id of ids) if (b.shares[id]) b.shares[id] = { ...b.shares[id], previousKeys: undefined };
        });
        return b;
      }

      it('rotation writes epoch + shares with a chain, no items', async () => {
        const f = await fixture();
        Object.assign(f.vault, { needsRotation: true });
        const t = await setup(f);
        const b = backendFor(t, f, [f.current]);
        b.hold = never(); // the items wait: only the rotation itself is looked at
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.vaultService.rotateShares).toHaveBeenCalledTimes(1));
        const [vk, expected, r] = t.vaultService.rotateShares.mock.calls[0];
        expect([vk, expected]).toEqual([VK, 2]);
        expect(Object.keys(r).sort()).toEqual(['hasRecoveryShare', 'shares']);
        expect(b.items.map((d) => d.keyEpoch)).toEqual([2]); // no item was written with the epoch
        expect(r.shares[ME].previousKeys?.map((e) => e.keyEpoch)).toEqual([2]);
        const k3 = await openShareAs(r.shares[ME], f.keyset, ME, f.keys, 3);
        const chain = await openPreviousKeys({ vaultKey: k3, keyEpoch: 3, chain: r.shares[ME].previousKeys, ...ctx });
        expect(chain.get(2)).toEqual(f.vaultKey);
        expect(t.vaultService).not.toHaveProperty('rotate');
      });

      it('items of the old epoch stay readable through the chain', async () => {
        const f = await fixture();
        await rotatedTo3(f);
        const t = await setup(f);
        const b = backendFor(t, f, [f.current]); // i1 still at epoch 2
        b.hold = never();
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.store.items().get('i1')).toEqual(payload('i1')));
        expect(t.store.vaultAccess()[VK]).toBe('ok');
        expect(t.store.items().get('i1')).not.toBe('stale');
        expect(t.vaultService.readItemFromServer).not.toHaveBeenCalled(); // nothing to re-read
      });

      it('re-encryption runs in batches of 400, newest first', async () => {
        const f = await fixture();
        await rotatedTo3(f);
        const t = await setup(f);
        const items = await Promise.all(Array.from({ length: 1000 }, (_, i) => itemAt(`i${String(i).padStart(4, '0')}`, f.vaultKey, 2, String(20261201000000 + i))));
        const b = backendFor(t, f, items);
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(b.drops).toHaveLength(1), { timeout: 25_000 });
        expect(t.vaultService.reencryptBatch).toHaveBeenCalledTimes(3);
        expect(b.batches.map((x) => x.length)).toEqual([400, 400, 200]);
        expect(b.batches[0][0]).toBe('i0999');
        expect(new Set(b.batches[0])).toEqual(new Set(items.slice(600).map((d) => d.okey)));
        expect(b.items.every((d) => d.keyEpoch === 3)).toBe(true);
        expect(t.store.lastError()).toBeUndefined();
      }, 30_000);

      it('an interrupted re-encryption resumes on the next unlock', async () => {
        const f = await fixture();
        await rotatedTo3(f);
        const t = await setup(f);
        const items = await Promise.all(Array.from({ length: 450 }, (_, i) => itemAt(`i${String(i).padStart(3, '0')}`, f.vaultKey, 2, String(20261201000000 + i))));
        const b = backendFor(t, f, items);
        let release!: () => void;
        b.hold = new Promise<void>((r) => (release = r));
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.vaultService.reencryptBatch).toHaveBeenCalledTimes(1));
        t.store.lock(); // auto-lock (or the tab closes) while the first batch is on its way
        b.hold = undefined;
        release();
        await vi.waitFor(() => expect(b.batches).toHaveLength(1)); // the first batch still landed
        await new Promise((r) => setTimeout(r, 20));
        expect(t.vaultService.reencryptBatch).toHaveBeenCalledTimes(1); // nothing more after the lock
        expect(b.items.filter((d) => d.keyEpoch === 2)).toHaveLength(50);
        expect(b.drops).toEqual([]);

        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(b.drops).toHaveLength(1), { timeout: 10_000 });
        expect(b.batches.map((x) => x.length)).toEqual([400, 50]);
        expect(b.items.every((d) => d.keyEpoch === 3)).toBe(true);
      }, 30_000);

      it('a second rotation before re-encryption finished keeps both old epochs readable', async () => {
        const f = await fixture();
        const k3 = await rotatedTo3(f);
        f.vault.needsRotation = true;
        const t = await setup(f);
        const i4 = await itemAt('i4', k3, 3);
        const b = backendFor(t, f, [f.current, i4]); // i1 still at epoch 2, i4 at 3
        b.hold = never();
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.vaultService.rotateShares).toHaveBeenCalledTimes(1));
        const [, expected, r] = t.vaultService.rotateShares.mock.calls[0];
        expect(expected).toBe(3);
        const k4 = await openShareAs(r.shares[ME], f.keyset, ME, f.keys, 4);
        const chain = await openPreviousKeys({ vaultKey: k4, keyEpoch: 4, chain: r.shares[ME].previousKeys, ...ctx });
        expect([...chain.keys()]).toEqual([3, 2]);
        expect(chain.get(3)).toEqual(k3);
        expect(chain.get(2)).toEqual(f.vaultKey);
        // this device now holds epoch 4; entries of epoch 2 and 3 it has not decrypted before still open
        b.live.next([f.current, i4, await itemAt('i5', f.vaultKey, 2), await itemAt('i6', k3, 3)]);
        await vi.waitFor(() => {
          expect(t.store.items().get('i5')).toEqual(payload('i5'));
          expect(t.store.items().get('i6')).toEqual(payload('i6'));
        });
        expect(t.store.items().get('i1')).toEqual(payload('i1'));
        expect(t.store.items().get('i4')).toEqual(payload('i4'));
      });

      it('the chain is dropped from my share and _recovery once no item is below the epoch', async () => {
        const f = await fixture();
        await rotatedTo3(f);
        const t = await setup(f);
        const b = backendFor(t, f, [f.current]);
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(b.drops).toHaveLength(1));
        expect(t.vaultService.dropPreviousKeys).toHaveBeenCalledExactlyOnceWith(VK, 3, [ME, VAULT_RECOVERY_SHARE_ID]);
        expect(t.vaultService.reencryptBatch.mock.invocationCallOrder[0]).toBeLessThan(t.vaultService.dropPreviousKeys.mock.invocationCallOrder[0]);
        expect(b.items.map((d) => d.keyEpoch)).toEqual([3]);
        expect(b.shares[ME].previousKeys).toBeUndefined();
        expect(t.store.rotation()).toEqual({});
      });

      it('a new item is saved at the current epoch during re-encryption', async () => {
        const f = await fixture();
        const k3 = await rotatedTo3(f);
        const t = await setup(f);
        const b = backendFor(t, f, [f.current]);
        let release!: () => void;
        b.hold = new Promise<void>((r) => (release = r));
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.vaultService.reencryptBatch).toHaveBeenCalledTimes(1));
        expect(t.store.rotation()[VK]).toEqual({ phase: 'reencrypting', done: 0, total: 1 });
        expect(await t.store.saveItem(VK, undefined, payload('neu'))).toBe('new1');
        const [vk, ik, enc] = t.vaultService.saveItem.mock.calls[0] as unknown as [string, string, { ciphertext: string; iv: string; keyEpoch: number }];
        expect([vk, ik, enc.keyEpoch]).toEqual([VK, 'new1', 3]);
        expect((await decryptItem(k3, enc, { ...ctx, itemKey: 'new1', keyEpoch: 3 })).title).toBe('neu');
        release();
        await vi.waitFor(() => expect(b.drops).toHaveLength(1));
        expect(t.store.rotation()).toEqual({});
      });

      it('lock() zeroes every key of the chain, like the vault key', async () => {
        const f = await fixture();
        await rotatedTo3(f);
        const t = await setup(f);
        const b = backendFor(t, f, [f.current]);
        b.hold = never();
        gate.chainKeys = [];
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.store.items().get('i1')).toEqual(payload('i1')));
        expect(gate.chainKeys).toHaveLength(1);
        expect(gate.chainKeys[0].some((x) => x !== 0)).toBe(true);
        t.store.lock();
        expect(gate.chainKeys[0].every((x) => x === 0)).toBe(true);
        expect(t.store.heldSecrets().vaultKeys).toBe(0);
      });

      it('confirmMember copies my chain onto the new share while items below the epoch remain', async () => {
        const f = await fixture();
        await rotatedTo3(f);
        f.vault.memberPersonKeys = [ME, P2];
        const p2 = await person(P2);
        const t = await setup(f);
        const b = backendFor(t, f, [f.current]);
        b.hold = never();
        t.userKeysService.of.mockImplementation(keysOf({ [ME]: f.keys, [P2]: p2.keys }));
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.store.items().get('i1')).toEqual(payload('i1')));
        expect(await t.store.confirmMember(VK, P2)).toBe(true);
        const share = (t.vaultService.writeShare.mock.calls[0] as unknown as [string, string, VaultShareModel])[2];
        expect(share.previousKeys).toEqual(f.share.previousKeys);
        const k3 = await openShareAs(share, p2.keyset, P2, f.keys, 3);
        expect((await openPreviousKeys({ vaultKey: k3, keyEpoch: 3, chain: share.previousKeys, ...ctx })).get(2)).toEqual(f.vaultKey);
      });

      it('confirmMember copies my chain even when the cached item list is empty', async () => {
        const f = await fixture();
        await rotatedTo3(f);
        f.vault.memberPersonKeys = [ME, P2];
        const p2 = await person(P2);
        const t = await setup(f);
        const b = backendFor(t, f, [f.current]);
        b.hold = never();
        t.vaultService.items.mockImplementation(() => of([])); // the listener (lastDocs) shows no item
        t.userKeysService.of.mockImplementation(keysOf({ [ME]: f.keys, [P2]: p2.keys }));
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.store.vaultAccess()[VK]).toBe('ok'));
        expect(await t.store.confirmMember(VK, P2)).toBe(true);
        const share = (t.vaultService.writeShare.mock.calls[0] as unknown as [string, string, VaultShareModel])[2];
        expect(share.previousKeys).toEqual(f.share.previousKeys);
      });

      it('a missing `_recovery` share is added with my chain while older items remain', async () => {
        const f = await fixture(); // hasRecoveryShare false
        await rotatedTo3(f);
        const t = await setup(f);
        const b = backendFor(t, f, [f.current]);
        b.hold = never();
        t.vaultService.readBackupKey.mockResolvedValue(await signedBackupStub(f));
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.vaultService.addRecoveryShare).toHaveBeenCalledTimes(1));
        const [vk, share] = t.vaultService.addRecoveryShare.mock.calls[0];
        expect([vk, share.keyEpoch]).toEqual([VK, 3]);
        expect(share.previousKeys).toEqual(f.share.previousKeys);
      });

      it('rotation refuses chainIncomplete before any write when an item uses an epoch my chain lacks', async () => {
        const f = await fixture();
        await rotatedTo3(f); // my chain holds epoch 2 only
        f.vault.needsRotation = true;
        const t = await setup(f);
        const b = backendFor(t, f, [f.current, await itemAt('old', createVaultKey(), 1)]);
        b.hold = never();
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.store.lastError()).toBe('chainIncomplete'));
        expect(t.vaultService.rotateShares).not.toHaveBeenCalled();
        expect(b.epoch).toBe(3);
      });

      it('rotation refuses chainIncomplete when more than 20 epochs are in use', async () => {
        const f = await fixture();
        const keys = Array.from({ length: 21 }, () => createVaultKey()); // keys[e - 1] is the key of epoch e
        const oldChain = new Map(keys.slice(0, 19).map((k, i) => [i + 1, k] as [number, Uint8Array]));
        const previousKeys = await sealPreviousKeys({ newKey: keys[20], newEpoch: 21, oldKey: keys[19], oldEpoch: 20, oldChain, ...ctx });
        Object.assign(f.vault, { keyEpoch: 21, needsRotation: true });
        f.share = await grantShare({
          vaultKey: keys[20], granter: f.keyset, granterPersonKey: ME, ...ctx, keyEpoch: 21, recipient: f.keyset.publicKeys, recipientPersonKey: ME, previousKeys,
        });
        const t = await setup(f);
        const items = await Promise.all(keys.map((k, i) => itemAt(`e${i + 1}`, k, i + 1)));
        const b = backendFor(t, f, items);
        b.hold = never();
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.store.lastError()).toBe('chainIncomplete'));
        expect(t.vaultService.rotateShares).not.toHaveBeenCalled();
      });

      it('rotation refuses when the fresh item read fails: nothing is written', async () => {
        const f = await fixture();
        f.vault.needsRotation = true;
        const t = await setup(f);
        backendFor(t, f, [f.current]);
        t.vaultService.itemsStrict.mockRejectedValue(Object.assign(new Error('unavailable'), { code: 'unavailable' }));
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.store.lastError()).toBe('offline'));
        expect(t.vaultService.rotateShares).not.toHaveBeenCalled();
      });

      it('a re-encryption that fails for another reason than offline is not retried on every snapshot', async () => {
        const f = await fixture();
        await rotatedTo3(f);
        const t = await setup(f);
        backendFor(t, f, [f.current]);
        t.vaultService.reencryptBatch.mockRejectedValue(new Error('boom'));
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.vaultService.reencryptBatch).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(t.store.rotation()).toEqual({}));
        const reads = t.vaultService.itemsStrict.mock.calls.length;
        expect(await t.store.reencryptIfNeeded(VK)).toBe(0);
        expect(t.vaultService.itemsStrict.mock.calls.length).toBe(reads); // settled: no new full read
      });
    });
  });
  describe('backup key, recovery and trustees (§7)', () => {
    const OWNER = 'p5';
    /** when the backup key was dealt and the personal vault `v9` created */
    const DEALT_AT = '20261201000000';
    /** a key replacement after both */
    const REPLACED_AT = '20261203000000';
    /** when the trigger accepted an approval (§15.5) */
    const CHECKED = '20261204130000';
    const checked = (as: RecoveryApproval[]) => as.map((a) => ({ ...a, checkedAt: CHECKED }));
    /** what the one replaceBackupKey call delivered to the recovery's target (§15.3) */
    const recovered = (t: Awaited<ReturnType<typeof setup>>) => {
      const r = t.vaultService.replaceBackupKey.mock.calls[0][0].recovery;
      if (!r) throw new Error('replaceBackupKey was not called for a recovery');
      return r;
    };
    /** the safety number of a person in the world (what an approve dialog shows) */
    const fpOf = (w: { registry: Record<string, UserKeysModel> }, pk: string) => fingerprint(pk, w.registry[pk].identityPublicKey, w.registry[pk].signingPublicKey);

    /** another person with account keys */
    async function person(personKey: string) {
      const { keyset } = await createAccountKeys();
      const keys = Object.assign(new UserKeysModel(TENANT), { okey: personKey, identityPublicKey: keyset.publicKeys.identity, signingPublicKey: keyset.publicKeys.signing });
      return { keyset, keys };
    }

    /**
     * Real crypto: trustees ME, p2, p3, p4 (dealer p2) with the given threshold, and OWNER's personal vault
     * `v9` (epoch 1) whose recovery share OWNER sealed to the backup key. `signed`: the doc carries its dealer's
     * signature ('verified', what completing a recovery needs, §15.3); else it is 'invalid' (no 'unsigned' state since §15.1 closed it).
     */
    async function world(f: Fixture, threshold: number, dealerPersonKey = 'p2', signed = true) {
      const p2 = await person('p2');
      const p3 = await person('p3');
      const p4 = await person('p4');
      const owner = await person(OWNER);
      const trustees = [ME, 'p2', 'p3', 'p4'];
      const keyByPerson: Record<string, { keyset: UnlockedKeyset; keys: UserKeysModel }> = { [ME]: { keyset: f.keyset, keys: f.keys }, p2, p3, p4, [OWNER]: owner };
      const material = await createBackupKey({
        trustees: trustees.map((k) => ({ personKey: k, publicKeys: keyByPerson[k].keyset.publicKeys })),
        threshold, dealer: keyByPerson[dealerPersonKey].keyset, dealerPersonKey, tenantId: TENANT,
      });
      const backup = {
        okey: TENANT, tenants: [TENANT], isArchived: false, backupKeyId: material.backupKeyId, publicKey: material.publicKey,
        threshold, trusteePersonKeys: trustees, dealerPersonKey, createdAt: DEALT_AT, updatedAt: DEALT_AT,
        ...(signed ? { dealerSignature: material.dealerSignature } : {}),
      } as VaultBackupKeyModel;
      const vaultKey = createVaultKey();
      const personal = Object.assign(new VaultModel(TENANT), {
        okey: 'v9', ownerKind: 'person', ownerKey: OWNER, createdBy: OWNER, keyEpoch: 1, memberPersonKeys: [OWNER, 'p6'], hasRecoveryShare: true, name: 'Privat',
        createdAt: DEALT_AT,
      });
      const recoveryShare = await grantRecoveryShare({
        vaultKey, granter: owner.keyset, granterPersonKey: OWNER, tenantId: TENANT, vaultDocKey: 'v9', keyEpoch: 1,
        backupPublicKey: material.publicKey, backupKeyId: material.backupKeyId,
      });
      const registry = Object.fromEntries(Object.entries(keyByPerson).map(([k, v]) => [k, v.keys]));
      const recovery = (requestedBy: string, approvals: RecoveryApproval[] = []): VaultRecoveryDoc => Object.assign(new VaultRecoveryModel(TENANT), {
        okey: 'r1', vaultKey: 'v9', targetPersonKey: OWNER, requestedBy, approvals, state: 'open' as const, expiresAt: '29991231235959', createdAt: '20261204120000',
      });
      /** persons whose `userKeys` read is denied (detached from the tenant on their exit): a batch read with one rejects */
      const denied = new Set<string>();
      return { material, backup, vaultKey, personal, recoveryShare, registry, keyByPerson, recovery, denied };
    }

    async function ready(f: Fixture, w: Awaited<ReturnType<typeof world>>) {
      const t = await setup(f);
      t.userKeysService.of.mockImplementation(async (pks: string[]) => {
        if (pks.some((pk) => w.denied.has(pk))) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
        return Object.fromEntries(pks.filter((pk) => w.registry[pk]).map((pk) => [pk, w.registry[pk]]));
      });
      t.vaultService.readBackupKey.mockResolvedValue(w.backup);
      t.vaultService.myTrusteeShare.mockImplementation(async () => w.material.trusteeShares[ME]);
      t.vaultService.readVault.mockImplementation(async (vk?: string) => (vk === 'v9' ? w.personal : f.vault) as VaultModel);
      t.vaultService.recoveryShareStrict.mockResolvedValue(w.recoveryShare);
      t.vaultService.tenantVaultsStrict.mockResolvedValue([w.personal]);
      gate.backupChecks = 0;
      gate.grantRecoveryShare = 0;
      gate.wrapDecisions = [];
      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.store.vaultAccess()[VK]).toBe('ok'));
      return t;
    }

    it('a trustee cannot approve their own request: refused before any write', async () => {
      const f = await fixture();
      const w = await world(f, 2);
      const t = await ready(f, w);
      t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME));

      expect(await t.store.approveRecovery('r1', true)).toBe(false);
      expect(t.store.lastError()).toBe('ownRequest');
      expect(t.vaultService.appendApproval).not.toHaveBeenCalled();
    });

    it('a personal vault: approving without «Ich habe mit der Person gesprochen» is refused, with it the approval is written', async () => {
      const f = await fixture();
      const w = await world(f, 2);
      const t = await ready(f, w);
      t.vaultService.readRecovery.mockResolvedValue(w.recovery('p2'));

      expect(await t.store.approveRecovery('r1', false)).toBe(false);
      expect(t.store.lastError()).toBe('spokeInPerson');
      expect(t.vaultService.appendApproval).not.toHaveBeenCalled();

      expect(await t.store.approveRecovery('r1', true, true, await fpOf(w, 'p2'))).toBe(true);
      expect(t.vaultService.appendApproval).toHaveBeenCalledTimes(1);
      const [key, approval] = t.vaultService.appendApproval.mock.calls[0];
      expect([key, approval.trusteePersonKey]).toEqual(['r1', ME]);
    });

    it('I6: a requester with new keys — no approval without the compared fingerprint, and none for keys that changed', async () => {
      const f = await fixture();
      const w = await world(f, 2);
      const t = await ready(f, w);
      const p2 = w.registry['p2'];
      w.registry['p2'] = Object.assign(new UserKeysModel(TENANT), { ...p2, keysReplacedAt: '20261204130000' }); // after the request
      t.vaultService.readRecovery.mockResolvedValue(w.recovery('p2'));
      const fp = await fingerprint('p2', p2.identityPublicKey, p2.signingPublicKey);

      expect(await t.store.approveRecovery('r1', true)).toBe(false);
      expect(t.store.lastError()).toBe('noFingerprint');
      expect(await t.store.approveRecovery('r1', true, true, '11111 22222 33333 44444 55555 66666')).toBe(false);
      expect(t.store.lastError()).toBe('conflict');
      expect(t.vaultService.appendApproval).not.toHaveBeenCalled();

      expect(await t.store.approveRecovery('r1', true, true, fp)).toBe(true);
      expect(t.vaultService.appendApproval).toHaveBeenCalledTimes(1);
    });

    it('I6: the approval dialog shows the requester\'s fingerprint, marked as new keys, and binds the approval to it', async () => {
      const f = await fixture();
      const w = await world(f, 2);
      const t = await ready(f, w);
      w.registry['p2'] = Object.assign(new UserKeysModel(TENANT), { ...w.registry['p2'], keysReplacedAt: '20261204130000' });
      const rec = w.recovery('p2');
      t.vaultService.tenantRecoveries.mockReturnValue(of([rec]));
      t.vaultService.readRecovery.mockResolvedValue(rec);
      await t.store.watchTrusteeView();
      await vi.waitFor(() => expect(t.store.newKeyRequests()['r1']).toBe(true));
      const opening = t.store.openApproveRecovery('r1');
      await vi.waitFor(() => expect(t.modal.present).toHaveBeenCalled());
      const props = (t.modalController.create.mock.calls.at(-1) as unknown as [{ componentProps: { model: VaultRecoveryApproveFormModel } }])[0].componentProps.model;
      expect(props.requesterNewKeys).toBe(true);
      expect(props.requesterFingerprint).toMatch(/^\d{5}( \d{5}){5}$/);
      await t.modal.dismiss({ ...props, spokeInPerson: true, compared: true }, 'confirm');
      expect(await opening).toBe(true);
      expect(t.vaultService.appendApproval).toHaveBeenCalledTimes(1);
    });

    it('a personal vault goes back to its owner only: another member as target is refused without a write', async () => {
      const f = await fixture();
      const w = await world(f, 2);
      const t = await ready(f, w);

      expect(await t.store.requestRecovery('v9', 'p6')).toBeUndefined();
      expect(t.store.lastError()).toBe('recoveryTarget');
      expect(t.vaultService.createRecovery).not.toHaveBeenCalled();

      expect(await t.store.requestRecovery('v9', OWNER)).toBe('r-new');
      const [r] = t.vaultService.createRecovery.mock.calls[0] as unknown as [VaultRecoveryDoc];
      expect([r.vaultKey, r.targetPersonKey, r.requestedBy, r.state, r.approvals]).toEqual(['v9', OWNER, ME, 'open', []]);
    });

    it('complete with two approvals: exactly one share for the target, and the backup key is forgotten', async () => {
      const f = await fixture();
      const w = await world(f, 3); // my own part + two approvals
      const approvals = checked(await Promise.all(['p3', 'p4'].map((k) => releaseShareTo({
        myShare: w.material.trusteeShares[k], me: w.keyByPerson[k].keyset, myPersonKey: k, requester: f.keyset.publicKeys,
        dealerSigningKey: w.keyByPerson['p2'].keyset.publicKeys.signing, tenantId: TENANT, requestKey: 'r1',
      }))));
      const t = await ready(f, w);
      const before = t.store.heldSecrets();

      // one approval short: refused, nothing written
      t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, approvals.slice(0, 1)));
      expect(await t.store.completeRecovery('r1')).toBe(false);
      expect(t.store.lastError()).toBe('notEnoughApprovals');
      expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();

      t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, approvals));
      expect(await t.store.completeRecovery('r1')).toBe(true);
      expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);
      const { recoveryKey, share } = recovered(t);
      expect(recoveryKey).toBe('r1');
      // the target opens it: the vault key, signed by me, at the vault's epoch
      const opened = await openShare({
        share, me: w.keyByPerson[OWNER].keyset, myPersonKey: OWNER, granterSigningKey: f.keyset.publicKeys.signing,
        tenantId: TENANT, vaultDocKey: 'v9', expectedEpoch: 1,
      });
      expect([...opened]).toEqual([...w.vaultKey]);
      // nothing of the backup key (or the recovered vault key) stays in the store
      expect(t.store.heldSecrets()).toEqual(before);
      expect(JSON.stringify(getState(t.store))).not.toMatch(/"d":|"k":/);
      expect(Object.keys(getState(t.store)).filter((k) => /private|secret/i.test(k))).toEqual([]);
    });

    it('addMissingRecoveryShares: a vault without one gets `_recovery` (sealed to the backup key) once', async () => {
      const f = await fixture(); // the fixture vault has hasRecoveryShare false
      const w = await world(f, 2);
      const t = await ready(f, w);

      await vi.waitFor(() => expect(t.vaultService.addRecoveryShare).toHaveBeenCalledTimes(1));
      const [vk, share] = t.vaultService.addRecoveryShare.mock.calls[0];
      expect([vk, share.backupKeyId, share.keyEpoch, share.grantedBy]).toEqual([VK, w.backup.backupKeyId, 2, ME]);
      // the service sets hasRecoveryShare in the same transaction; a second run adds nothing
      expect(await t.store.addMissingRecoveryShares()).toBe(0);
      expect(t.vaultService.addRecoveryShare).toHaveBeenCalledTimes(1);
    });

    /** Two approvals (p3, p4) of `r1` for me; `dealerSigningKey` defaults to p2's original key. */
    async function approvalsFor(f: Fixture, w: Awaited<ReturnType<typeof world>>, dealer?: UnlockedKeyset, accepted = true) {
      const as = await Promise.all(['p3', 'p4'].map((k) => releaseShareTo({
        myShare: w.material.trusteeShares[k], me: w.keyByPerson[k].keyset, myPersonKey: k, requester: f.keyset.publicKeys,
        dealerSigningKey: (dealer ?? w.keyByPerson['p2'].keyset).publicKeys.signing, tenantId: TENANT, requestKey: 'r1', dealerKeysReplaced: !!dealer,
      })));
      return accepted ? checked(as) : as;
    }

    /** `who` sets up new account keys; `at` is their keysReplacedAt ('' = not recorded). */
    async function replaceKeys(w: Awaited<ReturnType<typeof world>>, who: string, at: string) {
      const next = await person(who);
      next.keys.keysReplacedAt = at;
      w.registry[who] = next.keys;
      return next;
    }

    /**
     * A second vault `v8` «Kasse» of p7 next to `v9`; its `_recovery` share is sealed by p7 unless `seal` gives the
     * keyset that signs it (an outsider: untrusted) or the public key it is wrapped to (another key: it does not open).
     */
    async function withKasse(t: Awaited<ReturnType<typeof setup>>, w: Awaited<ReturnType<typeof world>>, seal: { signer?: UnlockedKeyset; to?: JsonWebKey } = {}) {
      const p7 = await person('p7');
      w.registry['p7'] = p7.keys;
      const office = Object.assign(new VaultModel(TENANT), {
        okey: 'v8', ownerKind: 'responsibility', ownerKey: 'resp1', createdBy: 'p7', keyEpoch: 1, memberPersonKeys: ['p7'], hasRecoveryShare: true, name: 'Kasse', createdAt: DEALT_AT,
      });
      const share = await grantRecoveryShare({
        vaultKey: createVaultKey(), granter: seal.signer ?? p7.keyset, granterPersonKey: 'p7', tenantId: TENANT, vaultDocKey: 'v8', keyEpoch: 1,
        backupPublicKey: seal.to ?? w.material.publicKey, backupKeyId: w.material.backupKeyId,
      });
      t.vaultService.tenantVaultsStrict.mockResolvedValue([w.personal, office]);
      t.vaultService.recoveryShareStrict.mockImplementation(async (vk?: string) => (vk === 'v8' ? share : w.recoveryShare));
    }

    /** One item of `v9`, sealed with `vaultKey` at epoch 1 (what a member's device wrote). */
    async function v9Item(vaultKey: Uint8Array): Promise<VaultItemDoc> {
      const item = await encryptItem(vaultKey, payload('PIN'), { tenantId: TENANT, vaultDocKey: 'v9', itemKey: 'i9', keyEpoch: 1 });
      return Object.assign(new VaultItemModel(TENANT), item, { okey: 'i9' }) as VaultItemDoc;
    }

    it('R28(a)/R30: the owner lost their keys — trustees who are not members recover the vault onto the new keys, no item read', async () => {
      const f = await fixture();
      const w = await world(f, 3);
      expect(w.personal.memberPersonKeys).not.toContain(ME); // requester ME and approvers p3, p4: trustees, not members
      expect(w.personal.memberPersonKeys.some((k) => ['p3', 'p4'].includes(k))).toBe(false);
      const approvals = await approvalsFor(f, w);
      const t = await ready(f, w);
      const item = await v9Item(w.vaultKey);
      t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, approvals));

      // new keys without a recorded replacement: the failed signature stays a refusal
      await replaceKeys(w, OWNER, '');
      expect(await t.store.completeRecovery('r1')).toBe(false);
      expect(t.store.lastError()).toBe('broken');
      expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();

      // replaced after the vault existed: the share's key is confirmed by the item and goes to the NEW keys
      const owner = await replaceKeys(w, OWNER, REPLACED_AT);
      expect(await t.store.completeRecovery('r1')).toBe(true);
      expect(t.vaultService.itemsStrict).not.toHaveBeenCalledWith('v9');
      const { share } = recovered(t);
      const opened = await openShare({
        share, me: owner.keyset, myPersonKey: OWNER, granterSigningKey: f.keyset.publicKeys.signing, tenantId: TENANT, vaultDocKey: 'v9', expectedEpoch: 1,
      });
      const back = await decryptItem(opened, item, { tenantId: TENANT, vaultDocKey: 'v9', itemKey: 'i9', keyEpoch: 1 });
      expect(back.title).toBe('PIN');
    });

    it('R28(a): a member requester — a planted `_recovery` whose key authenticates no item is refused, the real one is confirmed', async () => {
      const f = await fixture();
      const w = await world(f, 3);
      w.personal.memberPersonKeys = [OWNER, 'p6', ME]; // I am a member: the item confirmation applies
      const approvals = await approvalsFor(f, w);
      const t = await ready(f, w);
      const item = await v9Item(w.vaultKey);
      t.vaultService.itemsStrict.mockImplementation(async (vk: string) => (vk === 'v9' ? [item] : []));
      t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, approvals));
      // signed with the owner's OLD keys, but sealing a key of the planter's choosing
      const planted = await grantRecoveryShare({
        vaultKey: createVaultKey(), granter: w.keyByPerson[OWNER].keyset, granterPersonKey: OWNER, tenantId: TENANT, vaultDocKey: 'v9', keyEpoch: 1,
        backupPublicKey: w.material.publicKey, backupKeyId: w.material.backupKeyId,
      });
      t.vaultService.recoveryShareStrict.mockResolvedValue(planted);
      await replaceKeys(w, OWNER, REPLACED_AT);

      expect(await t.store.completeRecovery('r1')).toBe(false);
      expect(t.store.lastError()).toBe('broken');
      expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();

      // the items cannot be read: nothing confirms the key either
      t.vaultService.recoveryShareStrict.mockResolvedValue(w.recoveryShare);
      t.vaultService.itemsStrict.mockRejectedValue(new Error('permission-denied'));
      expect(await t.store.completeRecovery('r1')).toBe(false);
      expect(t.store.lastError()).toBe('broken');
      expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();

      // the real share, confirmed by the item: completes
      t.vaultService.itemsStrict.mockImplementation(async (vk: string) => (vk === 'v9' ? [item] : []));
      expect(await t.store.completeRecovery('r1')).toBe(true);
      expect(t.vaultService.itemsStrict).toHaveBeenCalledWith('v9');
      expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);
    });

    it('R28(b): the dealer replaced their keys after dealing — approving and completing still work', async () => {
      const f = await fixture();
      const w = await world(f, 3);
      const t = await ready(f, w);
      const dealer = await replaceKeys(w, 'p2', REPLACED_AT);
      // the doc re-signed with the dealer's new keys ('verified', which completing needs); the trustee shares keep
      // the old signature, so the rebuild falls back to the public-key match
      w.backup.dealerSignature = await signBackupKeyDoc(dealer.keyset, backupKeyDocOf(w.backup));

      // my own approval of p3's request releases my part although the dealer's signature no longer checks
      t.vaultService.readRecovery.mockResolvedValue({ ...w.recovery('p3'), okey: 'r2' });
      expect(await t.store.approveRecovery('r2', true, true, await fpOf(w, 'p3'))).toBe(true);
      expect(t.vaultService.appendApproval).toHaveBeenCalledTimes(1);

      const approvals = await approvalsFor(f, w, dealer.keyset);
      t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, approvals));
      expect(await t.store.completeRecovery('r1')).toBe(true);
      const { share } = recovered(t);
      const opened = await openShare({
        share, me: w.keyByPerson[OWNER].keyset, myPersonKey: OWNER, granterSigningKey: f.keyset.publicKeys.signing, tenantId: TENANT, vaultDocKey: 'v9', expectedEpoch: 1,
      });
      expect([...opened]).toEqual([...w.vaultKey]);
    });

    it('R28(b): parts that do not rebuild the backup public key are refused, nothing written', async () => {
      const f = await fixture();
      const w = await world(f, 3);
      const approvals = await approvalsFor(f, w);
      const t = await ready(f, w);
      // my trustee share was swapped for a well-formed one (right slot, right AAD) holding a corrupted part;
      // its signature cannot be checked because the dealer replaced their keys
      const mine = w.material.trusteeShares[ME];
      const part = await openTrusteeShare({ myShare: mine, me: f.keyset, myPersonKey: ME, dealerSigningKey: w.keyByPerson['p2'].keyset.publicKeys.signing, tenantId: TENANT });
      part[0] ^= 1;
      const wrapped = await wrapTo(f.keyset.publicKeys.identity, part, vaultAad({
        tenantId: TENANT, vaultKey: 'backup:' + w.material.backupKeyId, slot: 'trustee:' + ME, keyEpoch: 0,
      }));
      t.vaultService.myTrusteeShare.mockImplementation(async () => ({ ...mine, wrapped }));
      const dealer = await replaceKeys(w, 'p2', REPLACED_AT);
      w.backup.dealerSignature = await signBackupKeyDoc(dealer.keyset, backupKeyDocOf(w.backup)); // 'verified' again
      t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, approvals));
      gate.openRecoveryShare = 0;

      // a rebuild that misses the stored public key is read as a renewed key (F12, I3 ruling)
      expect(await t.store.completeRecovery('r1')).toBe(false);
      expect(t.store.lastError()).toBe('backupRenewed');
      expect(gate.openRecoveryShare).toBe(0);
      expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
      localStorage.removeItem(vaultBackupRenewedStorageKey('r1'));
    });

    describe('recovery with renewal and server-checked approvals (§15.3, §15.5)', () => {
      const RENEWED = vaultBackupRenewedStorageKey('r1');
      const opRefusal = (message: string) => Object.assign(new Error(message), { code: 'functions/failed-precondition' });

      it('complete renews the backup key and closes the request in one call', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const chain = [{ readCiphertext: 'older-key', update: { ciphertext: 'c', iv: 'i' } }] as unknown as VaultPreviousKey[];
        w.recoveryShare.previousKeys = chain;
        const approvals = await approvalsFor(f, w);
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, approvals));

        expect(await t.store.completeRecovery('r1')).toBe(true);
        expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);
        const [r] = t.vaultService.replaceBackupKey.mock.calls[0];
        expect(r.recovery?.recoveryKey).toBe('r1');
        expect(r.changeKey).toBeUndefined();
        // the same trustees and threshold, a new key
        expect(r.newBackupKey.trusteePersonKeys).toEqual(w.backup.trusteePersonKeys);
        expect(r.newBackupKey.threshold).toBe(3);
        expect(r.newBackupKey.backupKeyId).not.toBe(w.backup.backupKeyId);
        expect(Object.keys(r.trusteeShares).sort()).toEqual([...w.backup.trusteePersonKeys].sort());
        expect(Object.keys(r.recoveryShares)).toEqual(['v9']);
        expect(r.dealerSignature).not.toBe('');
        // the target's share carries the `_recovery` share's chain of earlier keys and opens to the vault key
        const { share } = recovered(t);
        expect(share.previousKeys).toEqual(chain);
        const opened = await openShare({
          share, me: w.keyByPerson[OWNER].keyset, myPersonKey: OWNER, granterSigningKey: f.keyset.publicKeys.signing, tenantId: TENANT, vaultDocKey: 'v9', expectedEpoch: 1,
        });
        expect([...opened]).toEqual([...w.vaultKey]);
        expect(JSON.stringify(getState(t.store))).not.toMatch(/"d":|"k":/);
      });

      it('complete ignores unchecked approvals', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const approvals = await approvalsFor(f, w, undefined, false); // not (yet) accepted by the trigger
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, approvals));
        gate.openRecoveryApproval = 0;

        expect(await t.store.completeRecovery('r1')).toBe(false);
        expect(t.store.lastError()).toBe('notEnoughApprovals');
        expect(gate.openRecoveryApproval).toBe(0);
        expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
      });

      it('a failed renewal leaves the request open and resumeRecoveries retries it on the next unlock', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const rec = w.recovery(ME, await approvalsFor(f, w));
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(rec);
        t.vaultService.tenantRecoveries.mockReturnValue(of([rec]));
        t.vaultService.replaceBackupKey.mockRejectedValueOnce(Object.assign(new Error('deadline-exceeded'), { code: 'functions/deadline-exceeded' }));

        await t.store.resumeRecoveries();
        expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);
        expect(t.vaultService.cancelRecovery).not.toHaveBeenCalled();
        expect(localStorage.getItem(RENEWED)).toBeNull();
        // once per session
        await t.store.resumeRecoveries();
        expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);

        t.store.lock();
        expect(await t.store.unlockWithPassword(PASSWORD)).toBe(true);
        await vi.waitFor(() => expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(2));
        expect(t.vaultService.replaceBackupKey.mock.calls[1][0].recovery?.recoveryKey).toBe('r1');
      });

      it('a re-signed backup key (updatedAt after the request, the same key) completes normally', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const rec = w.recovery(ME, await approvalsFor(f, w));
        w.backup.updatedAt = '20261204120001'; // one second after the request: a re-sign bumps it, the key stays
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(rec);

        expect(await t.store.completeRecovery('r1')).toBe(true);
        expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);
        expect(localStorage.getItem(RENEWED)).toBeNull();
      });

      it('a renewed backup key (another public key) refuses backupRenewed before any vault share is opened, and marks it', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const rec = w.recovery(ME, await approvalsFor(f, w)); // parts of the OLD key
        // renewed meanwhile for the same trustees: a new key, my new trustee share, v9's `_recovery` share re-wrapped
        const renewed = await createBackupKey({
          trustees: w.backup.trusteePersonKeys.map((k) => ({ personKey: k, publicKeys: w.keyByPerson[k].keyset.publicKeys })),
          threshold: 3, dealer: w.keyByPerson['p3'].keyset, dealerPersonKey: 'p3', tenantId: TENANT,
        });
        Object.assign(w.backup, {
          backupKeyId: renewed.backupKeyId, publicKey: renewed.publicKey, dealerPersonKey: 'p3', dealerSignature: renewed.dealerSignature, updatedAt: '20261204130000',
        });
        w.recoveryShare = await grantRecoveryShare({
          vaultKey: w.vaultKey, granter: w.keyByPerson[OWNER].keyset, granterPersonKey: OWNER, tenantId: TENANT, vaultDocKey: 'v9', keyEpoch: 1,
          backupPublicKey: renewed.publicKey, backupKeyId: renewed.backupKeyId,
        });
        const t = await ready(f, w);
        t.vaultService.myTrusteeShare.mockImplementation(async () => renewed.trusteeShares[ME]);
        t.vaultService.readRecovery.mockResolvedValue(rec);
        await t.store.loadBackupKey();
        expect(t.store.backupKeyTrust()).toBe('verified');
        gate.openRecoveryShare = 0;

        expect(await t.store.completeRecovery('r1')).toBe(false);
        expect(t.store.lastError()).toBe('backupRenewed');
        expect(gate.openRecoveryShare).toBe(0);
        expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
        expect(localStorage.getItem(RENEWED)).not.toBeNull();
        expect(t.store.renewedRecoveries()['r1']).toBe(true);
        localStorage.removeItem(RENEWED);
      });

      it('an unsigned backup key refuses backupUnverified before anything is opened', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3, 'p2', false);
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));
        gate.openRecoveryApproval = 0;
        gate.openTrusteeShare = 0;
        gate.openRecoveryShare = 0;

        expect(await t.store.completeRecovery('r1')).toBe(false);
        expect(t.store.lastError()).toBe('backupUnverified');
        expect([gate.openRecoveryApproval, gate.openTrusteeShare, gate.openRecoveryShare]).toEqual([0, 0, 0]);
        expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
        expect(localStorage.getItem(RENEWED)).toBeNull();
      });

      it('resumeRecoveries skips a request while the backup key is not verified, marks nothing, and completes it once verified', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3, 'p2', false);
        const rec = w.recovery(ME, await approvalsFor(f, w));
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(rec);
        t.vaultService.tenantRecoveries.mockReturnValue(of([rec]));

        await t.store.resumeRecoveries();
        expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
        expect(t.store.lastError()).toBeUndefined();
        expect(t.store.renewedRecoveries()['r1']).toBeUndefined();
        expect(localStorage.getItem(RENEWED)).toBeNull();

        // the dealer signs the doc (re-sign): 'verified' — the same session resumes it
        w.backup.dealerSignature = w.material.dealerSignature;
        await t.store.resumeRecoveries();
        expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);
        expect(t.vaultService.replaceBackupKey.mock.calls[0][0].recovery?.recoveryKey).toBe('r1');
      });

      it('§15.3 skip-and-drop: an untrusted _recovery share of another vault is dropped, the renewal goes ahead', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const t = await ready(f, w);
        await withKasse(t, w, { signer: (await person('p9')).keyset }); // signed by someone else than its granter p7
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));

        expect(await t.store.completeRecovery('r1')).toBe(true);
        expect(t.store.lastError()).toBeUndefined();
        const [r] = t.vaultService.replaceBackupKey.mock.calls[0];
        expect(Object.keys(r.recoveryShares)).toEqual(['v9']);
        expect(r.droppedRecoveryShares).toEqual(['v8']);
      });

      it('§15.3 skip-and-drop: a _recovery share that names no granter is dropped, not blocking', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const t = await ready(f, w);
        await withKasse(t, w);
        const kasse = (await (t.vaultService.recoveryShareStrict as unknown as (vk: string) => Promise<VaultShareModel>)('v8'));
        t.vaultService.recoveryShareStrict.mockImplementation(async (vk?: string) => (vk === 'v8' ? ({ ...kasse, grantedBy: '' } as VaultShareModel) : w.recoveryShare));
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));

        expect(await t.store.completeRecovery('r1')).toBe(true);
        expect(t.store.lastError()).toBeUndefined();
        const [r] = t.vaultService.replaceBackupKey.mock.calls[0];
        expect(Object.keys(r.recoveryShares)).toEqual(['v9']);
        expect(r.droppedRecoveryShares).toEqual(['v8']);
      });

      it('§15.3 skip-and-drop: a garbled _recovery share of another vault (it does not open) is dropped', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const t = await ready(f, w);
        const elsewhere = await createBackupKey({
          trustees: [ME, 'p3'].map((k) => ({ personKey: k, publicKeys: w.keyByPerson[k].keyset.publicKeys })),
          threshold: 2, dealer: w.keyByPerson['p2'].keyset, dealerPersonKey: 'p2', tenantId: TENANT,
        });
        await withKasse(t, w, { to: elsewhere.publicKey }); // signed by p7, but wrapped to another key
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));

        expect(await t.store.completeRecovery('r1')).toBe(true);
        expect(t.store.lastError()).toBeUndefined();
        const [r] = t.vaultService.replaceBackupKey.mock.calls[0];
        expect(Object.keys(r.recoveryShares)).toEqual(['v9']);
        expect(r.droppedRecoveryShares).toEqual(['v8']);
      });

      it('I2: a _recovery share whose granter was erased (no keys) is re-wrapped without the signature check, like replaced keys', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const t = await ready(f, w);
        await withKasse(t, w);
        delete w.registry['p7'];
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));
        gate.replaceWith = [];

        expect(await t.store.completeRecovery('r1')).toBe(true);
        expect(gate.replaceWith).toEqual([{ v9: false, v8: true }]);
        const [r] = t.vaultService.replaceBackupKey.mock.calls[0];
        expect(Object.keys(r.recoveryShares).sort()).toEqual(['v8', 'v9']);
      });

      it('I2: a _recovery share whose granter was detached (keys read denied) is re-wrapped, never «offline»', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const t = await ready(f, w);
        await withKasse(t, w);
        w.denied.add('p7'); // p7 left the tenant: their userKeys were detached
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));
        gate.replaceWith = [];

        expect(await t.store.completeRecovery('r1')).toBe(true);
        expect(t.store.lastError()).toBeUndefined();
        expect(gate.replaceWith).toEqual([{ v9: false, v8: true }]);
        expect(Object.keys(t.vaultService.replaceBackupKey.mock.calls[0][0].recoveryShares).sort()).toEqual(['v8', 'v9']);
      });

      it('I2: a detached granter of the vault being recovered blocks that recovery (blockedVault), not «offline»', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const p6 = await person('p6'); // a member of v9 who sealed its `_recovery` share, then left the tenant
        w.registry['p6'] = p6.keys;
        w.denied.add('p6');
        const share = await grantRecoveryShare({
          vaultKey: w.vaultKey, granter: p6.keyset, granterPersonKey: 'p6', tenantId: TENANT, vaultDocKey: 'v9', keyEpoch: 1,
          backupPublicKey: w.material.publicKey, backupKeyId: w.material.backupKeyId,
        });
        const t = await ready(f, w);
        t.vaultService.recoveryShareStrict.mockResolvedValue(share); // its own share: it cannot be opened checked
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));

        expect(await t.store.completeRecovery('r1')).toBe(false);
        expect(t.store.lastError()).toBe('blockedVault');
        expect(t.store.lastErrorName()).toBe('Privat');
        expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
      });

      it('I2: a readable granter whose signature fails is not relaxed: the share is dropped, never re-wrapped', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const t = await ready(f, w);
        await withKasse(t, w, { signer: (await person('p9')).keyset }); // p7 is readable, the signature is someone else's
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));
        gate.replaceWith = [];

        expect(await t.store.completeRecovery('r1')).toBe(true);
        expect(t.store.lastError()).toBeUndefined();
        const [r] = t.vaultService.replaceBackupKey.mock.calls[0];
        expect(Object.keys(r.recoveryShares)).toEqual(['v9']);
        expect(r.droppedRecoveryShares).toEqual(['v8']);
        expect(gate.replaceWith).toEqual([{ v9: false, v8: false }]); // checked, not relaxed
      });

      it('a trustee without keys blocks the renewal, naming that person', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const approvals = await approvalsFor(f, w);
        const t = await ready(f, w);
        delete w.registry['p4']; // a trustee whose account keys are gone: the new key cannot be dealt to them
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, approvals));
        gate.openRecoveryApproval = 0;

        expect(await t.store.completeRecovery('r1')).toBe(false);
        expect(t.store.lastError()).toBe('blockedTrustee');
        expect(t.store.lastErrorName()).toBe('p4'); // personName: no person record in the test, so the key
        expect(gate.openRecoveryApproval).toBe(0);
        expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
      });

      it('an op refusal «proof does not verify» maps to backupRenewed', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));
        t.vaultService.replaceBackupKey.mockRejectedValueOnce(Object.assign(new Error('proof does not verify'), { code: 'functions/permission-denied' }));

        expect(await t.store.completeRecovery('r1')).toBe(false);
        expect(t.store.lastError()).toBe('backupRenewed');
        localStorage.removeItem(RENEWED);
      });

      it('backupRenewed is remembered per request and not retried on the next unlock', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const rec = w.recovery(ME, await approvalsFor(f, w));
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(rec);
        t.vaultService.tenantRecoveries.mockReturnValue(of([rec]));
        t.vaultService.replaceBackupKey.mockRejectedValueOnce(opRefusal('backup key changed meanwhile'));

        await t.store.resumeRecoveries();
        expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);
        expect(t.store.lastError()).toBe('backupRenewed');
        expect(localStorage.getItem(RENEWED)).not.toBeNull();

        // a re-created store (a reload): unlocks, resumes, and leaves this request alone
        const t2 = await ready(f, w);
        t2.vaultService.readRecovery.mockResolvedValue(rec);
        t2.vaultService.tenantRecoveries.mockReturnValue(of([rec]));
        await t2.store.resumeRecoveries();
        t2.store.lock();
        await t2.store.unlockWithPassword(PASSWORD);
        await t2.store.resumeRecoveries();
        expect(t2.vaultService.replaceBackupKey).not.toHaveBeenCalled();
        expect(t2.store.lastError()).toBeUndefined();
        localStorage.removeItem(RENEWED);
      });

      it('approve on a personal vault sends spokeInPerson and the shown fingerprint', async () => {
        const f = await fixture();
        const w = await world(f, 2);
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(w.recovery('p2'));
        const fp = await fpOf(w, 'p2');

        // spoken, but the code not compared: refused on the device, nothing written
        expect(await t.store.approveRecovery('r1', true, false, fp)).toBe(false);
        expect(t.store.lastError()).toBe('noFingerprint');
        expect(t.vaultService.appendApproval).not.toHaveBeenCalled();

        expect(await t.store.approveRecovery('r1', true, true, fp)).toBe(true);
        const [, approval] = t.vaultService.appendApproval.mock.calls[0];
        expect(approval.spokeInPerson).toBe(true);
        expect(approval.shownFingerprint).toBe(fp);
        expect(approval.checkedAt).toBeUndefined();
      });

      it('approve on an office vault with old keys still sends both fields', async () => {
        const f = await fixture();
        const w = await world(f, 2);
        const office = Object.assign(new VaultModel(TENANT), { ...w.personal, ownerKind: 'responsibility', ownerKey: 'resp1', name: 'Kasse' });
        const t = await ready(f, w);
        t.vaultService.readVault.mockImplementation(async (vk?: string) => (vk === 'v9' ? office : f.vault) as VaultModel);
        t.vaultService.readRecovery.mockResolvedValue(w.recovery('p2'));
        const fp = await fpOf(w, 'p2');

        expect(await t.store.approveRecovery('r1', false, false, fp)).toBe(true);
        const [, approval] = t.vaultService.appendApproval.mock.calls[0];
        expect(approval.spokeInPerson).toBe(false);
        expect(approval.shownFingerprint).toBe(fp);
      });

      it('a _recovery share of another vault with a replaced-keys granter is passed with granterKeysReplaced', async () => {
        localStorage.removeItem(RENEWED);
        const f = await fixture();
        const w = await world(f, 3);
        const p7 = await person('p7');
        w.registry['p7'] = p7.keys;
        const office = Object.assign(new VaultModel(TENANT), {
          okey: 'v8', ownerKind: 'responsibility', ownerKey: 'resp1', createdBy: 'p7', keyEpoch: 1, memberPersonKeys: ['p7'], hasRecoveryShare: true, name: 'Kasse', createdAt: DEALT_AT,
        });
        // p7 sealed v8's `_recovery` share with their old keys, then replaced them (the function stamped keysReplacedAt)
        const officeShare = await grantRecoveryShare({
          vaultKey: createVaultKey(), granter: p7.keyset, granterPersonKey: 'p7', tenantId: TENANT, vaultDocKey: 'v8', keyEpoch: 1,
          backupPublicKey: w.material.publicKey, backupKeyId: w.material.backupKeyId,
        });
        await replaceKeys(w, 'p7', REPLACED_AT);
        const t = await ready(f, w);
        t.vaultService.tenantVaultsStrict.mockResolvedValue([w.personal, office]);
        t.vaultService.recoveryShareStrict.mockImplementation(async (vk?: string) => (vk === 'v8' ? officeShare : w.recoveryShare));
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));
        gate.replaceWith = [];

        expect(await t.store.completeRecovery('r1')).toBe(true);
        expect(gate.replaceWith).toEqual([{ v9: false, v8: true }]);
        const [r] = t.vaultService.replaceBackupKey.mock.calls[0];
        expect(Object.keys(r.recoveryShares).sort()).toEqual(['v8', 'v9']);
        expect(r.recovery?.recoveryKey).toBe('r1');
      });
    });

    describe('backup key trust (§15.1)', () => {
      const asAdmin = (t: Awaited<ReturnType<typeof setup>>) => t.currentUser.set({ personKey: ME, roles: { admin: true } });
      /**
       * Several readers check the backup key after the unlock (the trustee-change watch §15.2, resumeRecoveries §15.3,
       * the after-open addRecoveryShareFor), so neither the trust nor a read count proves the wrap path ran. Wait for
       * the wrap path's own decision instead: wrapTarget is called only by the store's wrap sites. Then one macrotask —
       * addRecoveryShareFor has no await between that decision and grantRecoveryShare.
       */
      const wrapDecided = async () => {
        await vi.waitFor(() => expect(gate.wrapDecisions.length).toBeGreaterThanOrEqual(1));
        await new Promise((r) => setTimeout(r, 0));
        expect(gate.wrapDecisions.every((d) => d === undefined)).toBe(true); // every wrap site saw «no usable key»
      };
      /** p3 signs the doc instead of the dealer p2: verified against userKeys/p2 it fails */
      const forge = async (w: Awaited<ReturnType<typeof world>>) => {
        w.backup.dealerSignature = await signBackupKeyDoc(w.keyByPerson['p3'].keyset, backupKeyDocOf(w.backup));
      };

      it('an invalid signature is treated as no backup key: no _recovery share is written', async () => {
        const f = await fixture(); // the fixture vault has no recovery share yet
        const w = await world(f, 2);
        await forge(w);
        const t = await ready(f, w);
        await wrapDecided();
        expect(gate.grantRecoveryShare).toBe(0);

        expect(t.vaultService.addRecoveryShare).not.toHaveBeenCalled();
        expect(t.vaultService.writeShare.mock.calls.some((c) => (c as unknown[]).includes(VAULT_RECOVERY_SHARE_ID))).toBe(false);
        await t.store.loadBackupKey();
        expect(t.store.backupKeyTrust()).toBe('invalid');
        expect(t.store.usableBackupKey()).toBeUndefined();
        // the dealer's key came from userKeys/{dealerPersonKey}
        expect(t.userKeysService.of).toHaveBeenCalledWith(['p2']);
      });

      it('I1: the dealer\'s keys read is denied (detached on tenant exit): invalid, not offline — a vault is still created, without _recovery share', async () => {
        const f = await fixture();
        f.vault.ownerKind = 'responsibility'; // the fixture vault is no personal vault here
        const w = await world(f, 2);
        w.denied.add('p2');
        const t = await ready(f, w);
        await wrapDecided();
        expect(gate.grantRecoveryShare).toBe(0);
        t.vaultService.readVault.mockImplementation(async (vk?: string) => (vk === PV ? null : vk === 'v9' ? w.personal : f.vault) as VaultModel);

        expect(await t.store.createVault({ ownerKind: 'person', ownerKey: ME, name: 'Mein Tresor' })).toBe(PV);
        expect(t.store.lastError()).toBeUndefined();
        const [, shares] = t.vaultService.createVault.mock.calls[0] as unknown as [VaultModel, Record<string, VaultShareModel>];
        expect(Object.keys(shares)).toEqual([ME]); // nothing wrapped to the unverifiable key
        await t.store.loadBackupKey();
        expect(t.store.backupKeyTrust()).toBe('invalid');
        expect(t.store.usableBackupKey()).toBeUndefined();
        expect(t.store.lastError()).toBeUndefined();
      });

      it('I1: a network error on the dealer\'s keys read is unchanged: create refuses offline, the trust is not decided', async () => {
        const f = await fixture();
        f.vault.ownerKind = 'responsibility';
        const w = await world(f, 2);
        const t = await ready(f, w);
        await t.store.loadBackupKey();
        expect(t.store.backupKeyTrust()).toBe('verified');
        t.userKeysService.of.mockRejectedValue(Object.assign(new Error('offline'), { code: 'unavailable' }));
        t.vaultService.readVault.mockImplementation(async (vk?: string) => (vk === PV ? null : vk === 'v9' ? w.personal : f.vault) as VaultModel);

        expect(await t.store.createVault({ ownerKind: 'person', ownerKey: ME, name: 'Mein Tresor' })).toBeUndefined();
        expect(t.store.lastError()).toBe('offline');
        expect(t.vaultService.createVault).not.toHaveBeenCalled();
        await t.store.loadBackupKey();
        expect(t.store.backupKeyTrust()).toBe('verified'); // a failed read leaves it as it was
      });

      it('a key signed by its dealer is verified and used', async () => {
        const f = await fixture();
        const w = await world(f, 2); // signed by its dealer p2
        const t = await ready(f, w);

        await vi.waitFor(() => expect(t.vaultService.addRecoveryShare).toHaveBeenCalledTimes(1));
        await t.store.loadBackupKey();
        expect(t.store.backupKeyTrust()).toBe('verified');
        expect(t.store.usableBackupKey()?.backupKeyId).toBe(w.backup.backupKeyId);
      });

      it('§15.1 closed: a key without a dealer signature is invalid, never used, nothing wrapped to it', async () => {
        const f = await fixture();
        const w = await world(f, 2, 'p2', false);
        const t = await ready(f, w);
        await wrapDecided();

        expect(gate.grantRecoveryShare).toBe(0);
        expect(t.vaultService.addRecoveryShare).not.toHaveBeenCalled();
        await t.store.loadBackupKey();
        expect(t.store.backupKeyTrust()).toBe('invalid');
        expect(t.store.usableBackupKey()).toBeUndefined();
        expect(t.store.backupInvalid()).toBe(true);
      });

      it('the dealer replaced their keys after signing: invalid (updatedAt decides nothing), no _recovery share', async () => {
        const f = await fixture();
        const w = await world(f, 2); // signed by the dealer p2 with their OLD keys
        await replaceKeys(w, 'p2', REPLACED_AT); // after the doc's updatedAt (DEALT_AT)
        const t = await ready(f, w);
        asAdmin(t);
        await wrapDecided();

        expect(gate.grantRecoveryShare).toBe(0);
        expect(t.vaultService.addRecoveryShare).not.toHaveBeenCalled();
        expect(t.store.backupInvalid()).toBe(true);
      });

      it('an invalid backup key: a trustee still approves a recovery (no wrap to its public key)', async () => {
        const f = await fixture();
        const w = await world(f, 2);
        await forge(w);
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(w.recovery('p2'));

        expect(await t.store.approveRecovery('r1', true, true, await fpOf(w, 'p2'))).toBe(true);
        expect(t.vaultService.appendApproval).toHaveBeenCalledTimes(1);
      });

      it('an invalid backup key: completion refuses backupUnverified before anything is opened (its trustees are not anchored)', async () => {
        localStorage.removeItem(vaultBackupRenewedStorageKey('r1'));
        const f = await fixture();
        const w = await world(f, 3);
        await forge(w);
        const t = await ready(f, w);
        t.vaultService.readRecovery.mockResolvedValue(w.recovery(ME, await approvalsFor(f, w)));
        gate.openRecoveryApproval = 0;
        gate.openTrusteeShare = 0;
        gate.openRecoveryShare = 0;

        expect(await t.store.completeRecovery('r1')).toBe(false);
        expect(t.store.lastError()).toBe('backupUnverified');
        expect([gate.openRecoveryApproval, gate.openTrusteeShare, gate.openRecoveryShare]).toEqual([0, 0, 0]);
        expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
        expect(localStorage.getItem(vaultBackupRenewedStorageKey('r1'))).toBeNull();
      });
    });

    describe('trustee change ceremony (§15.2)', () => {
      const asAdmin = (t: Awaited<ReturnType<typeof setup>>) => t.currentUser.set({ personKey: ME, roles: { admin: true } });
      const NEW = [ME, 'p2', 'p3'];
      const change = (approvals: RecoveryApproval[] = [], over: Partial<VaultTrusteeChangeDoc> = {}, oldBackupKeyId = ''): VaultTrusteeChangeDoc => ({
        okey: 'c1', tenants: [TENANT], isArchived: false, proposedBy: ME, oldBackupKeyId, newTrusteePersonKeys: NEW, newThreshold: 2, approvals,
        state: 'open', expiresAt: '29991231235959', createdAt: '20261204120000', completedAt: '', newBackupKeyId: '', ...over,
      });
      /** p3 and p4 release their parts to me for change c1 */
      const changeApprovals = (f: Fixture, w: Awaited<ReturnType<typeof world>>, who = ['p3', 'p4']) => Promise.all(who.map((k) => releaseShareTo({
        myShare: w.material.trusteeShares[k], me: w.keyByPerson[k].keyset, myPersonKey: k, requester: f.keyset.publicKeys,
        dealerSigningKey: w.keyByPerson['p2'].keyset.publicKeys.signing, tenantId: TENANT, requestKey: 'c1', purpose: 'trusteeChange',
      })));
      async function completing(f: Fixture, w: Awaited<ReturnType<typeof world>>, approvals: RecoveryApproval[], over: Partial<VaultTrusteeChangeDoc> = {}) {
        const t = await ready(f, w);
        t.vaultService.readTrusteeChange.mockResolvedValue(change(approvals, over, w.backup.backupKeyId));
        t.vaultService.tenantVaultsStrict.mockResolvedValue([w.personal]);
        gate.openTrusteeShare = 0;
        return t;
      }

      it('approve gate: a proposer with new keys gets no part without the compared fingerprint, none for keys that changed', async () => {
        const f = await fixture();
        const w = await world(f, 2);
        const t = await ready(f, w);
        const p2 = w.registry['p2'];
        w.registry['p2'] = Object.assign(new UserKeysModel(TENANT), { ...p2, keysReplacedAt: '20261204130000' }); // after the proposal
        t.vaultService.readTrusteeChange.mockResolvedValue(change([], { proposedBy: 'p2' }, w.backup.backupKeyId));
        const fp = await fingerprint('p2', p2.identityPublicKey, p2.signingPublicKey);

        expect(await t.store.approveTrusteeChange('c1')).toBe(false);
        expect(t.store.lastError()).toBe('noFingerprint');
        expect(await t.store.approveTrusteeChange('c1', true)).toBe(false);
        expect(t.store.lastError()).toBe('noFingerprint');
        expect(await t.store.approveTrusteeChange('c1', false, fp)).toBe(false);
        expect(t.store.lastError()).toBe('noFingerprint');
        expect(await t.store.approveTrusteeChange('c1', true, '11111 22222 33333 44444 55555 66666')).toBe(false);
        expect(t.store.lastError()).toBe('conflict');
        expect(t.vaultService.appendChangeApproval).not.toHaveBeenCalled();

        expect(await t.store.approveTrusteeChange('c1', true, fp)).toBe(true);
        expect(t.vaultService.appendChangeApproval).toHaveBeenCalledTimes(1);
      });

      it('approve gate: a proposer without new keys needs no fingerprint, but a shown one must still match', async () => {
        const f = await fixture();
        const w = await world(f, 2);
        const t = await ready(f, w);
        t.vaultService.readTrusteeChange.mockResolvedValue(change([], { proposedBy: 'p2' }, w.backup.backupKeyId));
        expect(await t.store.approveTrusteeChange('c1', false, '11111 22222 33333 44444 55555 66666')).toBe(false);
        expect(t.store.lastError()).toBe('conflict');
        expect(t.vaultService.appendChangeApproval).not.toHaveBeenCalled();
        expect(await t.store.approveTrusteeChange('c1')).toBe(true);
        expect(t.vaultService.appendChangeApproval).toHaveBeenCalledTimes(1);
      });

      it('approve gate: the dialog marks a proposer with new keys, shows their fingerprint and binds the approval to it', async () => {
        const f = await fixture();
        const w = await world(f, 2);
        w.registry['p2'] = Object.assign(new UserKeysModel(TENANT), { ...w.registry['p2'], keysReplacedAt: '20261204130000' });
        const c = change([], { proposedBy: 'p2' }, w.backup.backupKeyId);
        const t = await setup(f);
        t.userKeysService.of.mockImplementation(async (pks: string[]) => Object.fromEntries(pks.filter((pk) => w.registry[pk]).map((pk) => [pk, w.registry[pk]])));
        t.vaultService.readBackupKey.mockResolvedValue(w.backup);
        t.vaultService.myTrusteeShare.mockImplementation(async () => w.material.trusteeShares[ME]);
        t.vaultService.trusteeChanges.mockReturnValue(new BehaviorSubject<VaultTrusteeChangeDoc[]>([c]));
        t.vaultService.readTrusteeChange.mockResolvedValue(c);
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.store.trusteeChanges().length).toBe(1));
        const opening = t.store.openApproveTrusteeChange('c1');
        await vi.waitFor(() => expect(t.modal.present).toHaveBeenCalled());
        const props = (t.modalController.create.mock.calls.at(-1) as unknown as [{ componentProps: { model: VaultTrusteeChangeApproveFormModel } }])[0].componentProps.model;
        expect(props.proposerNewKeys).toBe(true);
        expect(props.proposerFingerprint).toMatch(/^\d{5}( \d{5}){5}$/);
        await t.modal.dismiss({ ...props, confirmed: true, compared: true }, 'confirm');
        expect(await opening).toBe(true);
        expect(t.vaultService.appendChangeApproval).toHaveBeenCalledTimes(1);
      });

      it('propose refuses a non-admin trustee before calling the op', async () => {
        const f = await fixture();
        const w = await world(f, 2);
        const t = await ready(f, w);
        expect(await t.store.proposeTrusteeChange(NEW, 2)).toBe(false);
        expect(t.store.lastError()).toBe('notAdmin');
        expect(t.vaultService.proposeTrusteeChange).not.toHaveBeenCalled();
      });

      it('propose refuses changeOpen / unchanged / notAdmin with their own lastError', async () => {
        const f = await fixture();
        const w = await world(f, 2);
        const t = await ready(f, w);
        asAdmin(t);
        expect(await t.store.proposeTrusteeChange([...w.backup.trusteePersonKeys], 2)).toBe(false);
        expect(t.store.lastError()).toBe('unchanged');
        t.vaultService.trusteeChanges.mockReturnValue(of([change([], {}, w.backup.backupKeyId)]));
        expect(await t.store.proposeTrusteeChange(NEW, 2)).toBe(false);
        expect(t.store.lastError()).toBe('changeOpen');
        t.vaultService.trusteeChanges.mockReturnValue(of([]));
        w.registry['p3'] = undefined as unknown as UserKeysModel; // a new trustee without keys
        expect(await t.store.proposeTrusteeChange(NEW, 2)).toBe(false);
        expect(t.store.lastError()).toBe('trusteeNoKeys');
        expect(t.vaultService.proposeTrusteeChange).not.toHaveBeenCalled();
        t.vaultService.proposeTrusteeChange.mockRejectedValueOnce(Object.assign(new Error('not an admin'), { code: 'functions/permission-denied' }));
        w.registry['p3'] = (await person('p3')).keys;
        expect(await t.store.proposeTrusteeChange(NEW, 2)).toBe(false);
        expect(t.store.lastError()).toBe('notAdmin');
        expect(await t.store.proposeTrusteeChange(NEW, 2)).toBe(true);
        expect(t.vaultService.proposeTrusteeChange).toHaveBeenLastCalledWith(NEW, 2);
      });

      it('approve releases a part bound to the change, not to a recovery', async () => {
        const f = await fixture();
        const w = await world(f, 2);
        const t = await ready(f, w);
        t.vaultService.readTrusteeChange.mockResolvedValue(change([], { proposedBy: 'p2' }, w.backup.backupKeyId));

        expect(await t.store.approveTrusteeChange('c1')).toBe(true);
        expect(t.vaultService.appendChangeApproval).toHaveBeenCalledTimes(1);
        const [key, approval] = t.vaultService.appendChangeApproval.mock.calls[0];
        expect([key, approval.trusteePersonKey]).toEqual(['c1', ME]);
        const p2 = w.keyByPerson['p2'].keyset;
        const asRecovery = openRecoveryApproval({ approval, me: p2, requestKey: 'c1', tenantId: TENANT, trusteeSigningKey: f.keyset.publicKeys.signing, purpose: 'recovery' });
        await expect(asRecovery).rejects.toThrow();
        const part = await openRecoveryApproval({ approval, me: p2, requestKey: 'c1', tenantId: TENANT, trusteeSigningKey: f.keyset.publicKeys.signing, purpose: 'trusteeChange' });
        expect(part.length).toBeGreaterThan(0);

        // once only, never my own proposal
        t.vaultService.readTrusteeChange.mockResolvedValue(change([approval], { proposedBy: 'p2' }, w.backup.backupKeyId));
        expect(await t.store.approveTrusteeChange('c1')).toBe(false);
        expect(t.store.lastError()).toBe('alreadyApproved');
        t.vaultService.readTrusteeChange.mockResolvedValue(change([], {}, w.backup.backupKeyId));
        expect(await t.store.approveTrusteeChange('c1')).toBe(false);
        expect(t.store.lastError()).toBe('ownRequest');
        expect(t.vaultService.appendChangeApproval).toHaveBeenCalledTimes(1);
      });

      it('complete rebuilds the old key from own part + approvals and sends changeKey with the replacement', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const t = await completing(f, w, await changeApprovals(f, w));

        expect(await t.store.completeTrusteeChange('c1')).toBe(true);
        expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);
        const [r] = t.vaultService.replaceBackupKey.mock.calls[0];
        expect(r.changeKey).toBe('c1');
        expect(r.newBackupKey.trusteePersonKeys).toEqual(NEW);
        expect(r.newBackupKey.threshold).toBe(2);
        expect(Object.keys(r.trusteeShares).sort()).toEqual([...NEW].sort());
        expect(Object.keys(r.recoveryShares)).toEqual(['v9']);
        expect(r.dealerSignature).not.toBe('');
        expect(JSON.stringify(getState(t.store))).not.toMatch(/"d":|"k":/);
      });

      it('approve with a detached dealer (keys read denied) releases the part without the dealer check, never «offline»', async () => {
        const f = await fixture();
        const w = await world(f, 2);
        const t = await ready(f, w);
        w.denied.add('p2'); // the dealer left the tenant: their userKeys were detached
        t.vaultService.readTrusteeChange.mockResolvedValue(change([], { proposedBy: 'p3' }, w.backup.backupKeyId));

        expect(await t.store.approveTrusteeChange('c1')).toBe(true);
        expect(t.store.lastError()).toBeUndefined();
        const [, approval] = t.vaultService.appendChangeApproval.mock.calls[0];
        const part = await openRecoveryApproval({
          approval, me: w.keyByPerson['p3'].keyset, requestKey: 'c1', tenantId: TENANT, trusteeSigningKey: f.keyset.publicKeys.signing, purpose: 'trusteeChange',
        });
        expect(part.length).toBeGreaterThan(0);
      });

      for (const [label, gone] of [
        ['detached (keys read denied)', (w: Awaited<ReturnType<typeof world>>) => w.denied.add('p2')],
        ['erased (no keys)', (w: Awaited<ReturnType<typeof world>>) => delete w.registry['p2']],
      ] as const) {
        it(`complete with a dealer ${label} rebuilds the key and repairs it — the public-key match anchors the parts`, async () => {
          const f = await fixture();
          const w = await world(f, 3);
          const without = [ME, 'p3', 'p4']; // the dealer p2 leaves the trustees: their keys are gone
          const t = await completing(f, w, await changeApprovals(f, w), { newTrusteePersonKeys: without });
          gone(w);

          expect(await t.store.completeTrusteeChange('c1')).toBe(true);
          expect(t.store.lastError()).toBeUndefined();
          const [r] = t.vaultService.replaceBackupKey.mock.calls[0];
          expect([r.changeKey, r.newBackupKey.trusteePersonKeys]).toEqual(['c1', without]);
        });
      }

      it('complete with a detached dealer still refuses forged parts: they do not rebuild the stored key', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const forged = await createBackupKey({
          trustees: [ME, 'p3', 'p4'].map((k) => ({ personKey: k, publicKeys: w.keyByPerson[k]?.keyset.publicKeys ?? f.keyset.publicKeys })),
          threshold: 3, dealer: (await person('p9')).keyset, dealerPersonKey: 'p9', tenantId: TENANT,
        });
        const approvals = await Promise.all(['p3', 'p4'].map((k) => releaseShareTo({
          myShare: forged.trusteeShares[k], me: w.keyByPerson[k].keyset, myPersonKey: k, requester: f.keyset.publicKeys,
          dealerSigningKey: undefined, dealerKeysReplaced: true, tenantId: TENANT, requestKey: 'c1', purpose: 'trusteeChange',
        })));
        const t = await completing(f, w, approvals, { newTrusteePersonKeys: [ME, 'p3', 'p4'] });
        w.denied.add('p2');

        expect(await t.store.completeTrusteeChange('c1')).toBe(false);
        expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
      });

      it('complete: an untrusted _recovery share is dropped (§15.3 skip-and-drop), the change goes ahead', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const t = await completing(f, w, await changeApprovals(f, w));
        await withKasse(t, w, { signer: (await person('p9')).keyset });

        expect(await t.store.completeTrusteeChange('c1')).toBe(true);
        expect(t.store.lastError()).toBeUndefined();
        const [r] = t.vaultService.replaceBackupKey.mock.calls[0];
        expect(r.changeKey).toBe('c1');
        expect(Object.keys(r.recoveryShares)).toEqual(['v9']);
        expect(r.droppedRecoveryShares).toEqual(['v8']);
      });

      it('complete with too few approvals refuses notEnoughApprovals and writes nothing', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const t = await completing(f, w, await changeApprovals(f, w, ['p3']));

        expect(await t.store.completeTrusteeChange('c1')).toBe(false);
        expect(t.store.lastError()).toBe('notEnoughApprovals');
        expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
        expect(gate.openTrusteeShare).toBe(0);
      });

      it('complete: a re-sign after the proposal (updatedAt moved, the same key) does not void the change', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const t = await completing(f, w, await changeApprovals(f, w), { createdAt: '20261130000000' }); // before the key's updatedAt (DEALT_AT)

        expect(await t.store.completeTrusteeChange('c1')).toBe(true);
        expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);
        expect(t.vaultService.replaceBackupKey.mock.calls[0][0].changeKey).toBe('c1');
      });

      it('complete stops with backupRenewed when the backup key changed after the proposal', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const approvals = await changeApprovals(f, w);
        const t = await completing(f, w, approvals);
        t.vaultService.readTrusteeChange.mockResolvedValue(change(approvals, {}, 'another-key'));
        expect(await t.store.completeTrusteeChange('c1')).toBe(false);
        expect(t.store.lastError()).toBe('backupRenewed');
        expect(gate.openTrusteeShare).toBe(0);
        expect(t.vaultService.replaceBackupKey).not.toHaveBeenCalled();
      });

      it('an op refusal «backup key changed meanwhile» maps to backupRenewed', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const t = await completing(f, w, await changeApprovals(f, w));
        t.vaultService.replaceBackupKey.mockRejectedValueOnce(Object.assign(new Error('backup key changed meanwhile'), { code: 'functions/failed-precondition' }));
        expect(await t.store.completeTrusteeChange('c1')).toBe(false);
        expect(t.store.lastError()).toBe('backupRenewed');
        t.vaultService.replaceBackupKey.mockRejectedValueOnce(Object.assign(new Error('proof does not verify'), { code: 'functions/permission-denied' }));
        expect(await t.store.completeTrusteeChange('c1')).toBe(false);
        expect(t.store.lastError()).toBe('backupRenewed');
      });

      it('an invalid backup key: the ceremony repairs it — complete works when the parts combine to the stored key', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        w.backup.dealerSignature = await signBackupKeyDoc(w.keyByPerson['p3'].keyset, backupKeyDocOf(w.backup)); // not the dealer p2
        const t = await completing(f, w, await changeApprovals(f, w));
        await vi.waitFor(() => expect(t.store.backupKeyTrust()).toBe('invalid'));

        expect(await t.store.completeTrusteeChange('c1')).toBe(true);
        expect(t.vaultService.replaceBackupKey).toHaveBeenCalledTimes(1);
      });

      it('a proposer with a done-able open change sees «Treuhänder-Wechsel abschliessen» after the unlock', async () => {
        const f = await fixture();
        const w = await world(f, 3);
        const approvals = await changeApprovals(f, w);
        const t = await setup(f);
        t.userKeysService.of.mockImplementation(async (pks: string[]) => Object.fromEntries(pks.filter((pk) => w.registry[pk]).map((pk) => [pk, w.registry[pk]])));
        t.vaultService.readBackupKey.mockResolvedValue(w.backup);
        const subject = new BehaviorSubject<VaultTrusteeChangeDoc[]>([change(approvals.slice(0, 1), {}, w.backup.backupKeyId)]);
        t.vaultService.trusteeChanges.mockReturnValue(subject);
        await t.store.unlockWithPassword(PASSWORD);
        await vi.waitFor(() => expect(t.store.trusteeChanges().length).toBe(1));
        expect(t.store.trusteeChangeToComplete()).toBeUndefined();
        subject.next([change(approvals, {}, w.backup.backupKeyId)]);
        expect(t.store.trusteeChangeToComplete()?.okey).toBe('c1');
      });
    });

    it('a member sees «Wiederherstellung läuft» while a request for their vault is open', async () => {
      const f = await fixture();
      const w = await world(f, 2);
      const t = await setup(f);
      const subject = new BehaviorSubject<VaultRecoveryDoc[]>([]);
      t.vaultService.vaultRecoveries.mockReturnValue(subject);
      await t.store.unlockWithPassword(PASSWORD);
      await vi.waitFor(() => expect(t.vaultService.vaultRecoveries).toHaveBeenCalledWith(VK, TENANT));
      expect(t.store.recoveryBanners()).toEqual([]);
      subject.next([{ ...w.recovery('p2'), vaultKey: VK }]);
      expect(t.store.recoveryBanners().map((b) => [b.vaultKey, b.requestKey])).toEqual([[VK, 'r1']]);
      subject.next([{ ...w.recovery('p2'), vaultKey: VK, state: 'done' }]);
      expect(t.store.recoveryBanners()).toEqual([]);
    });
  });
});
