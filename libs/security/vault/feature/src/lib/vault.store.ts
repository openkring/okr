import { computed, effect, inject, untracked } from '@angular/core';
import { ModalController, ToastController } from '@ionic/angular';
import type { ModalOptions } from '@ionic/angular';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import type { Subscription } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { UserKeysModel, VaultModel } from '@okr/shared-models';
import { copyToClipboardDeferred } from '@okr/shared-util-angular';
import { PasskeyPrfService, UserKeysService, VaultEpochConflictError, VaultService, type VaultItemDoc } from '@okr/security-vault-data-access';
import {
  clampAutoLockMinutes, createAccountKeys, createAutoLock, decryptItem, encryptItem, openKeyset, openShare, sealKeyset, unwrapAukWithPassword,
  unwrapAukWithPrf, unwrapAukWithRecovery, VAULT_AUTO_LOCK_DEFAULT_MINUTES, VAULT_CLIPBOARD_CLEAR_MS, VAULT_HIDDEN_LOCK_MS, VAULT_I18N_KEYS,
  VAULT_PRF_SALT, VaultCryptoError, wrapAukWithPassword, wrapAukWithPrf, wrapAukWithRecovery,
  type AutoLock, type UnlockedKeyset, type VaultItemPayload,
} from '@okr/security-vault-util';

export type VaultStatus = 'noKeys' | 'locked' | 'unlocked';
/** A decrypted item, or why it is not: `stale` = other keyEpoch, being re-read; `broken` = fails to decrypt. */
export type VaultItemValue = VaultItemPayload | 'stale' | 'broken';
/** Per vault: `pending` = no share for me yet (§6.2), `stale` = share of another epoch, `broken` = share does not verify. */
export type VaultAccess = 'loading' | 'ok' | 'pending' | 'stale' | 'broken' | 'unavailable';
export type VaultError =
  | 'password' // wrong password or recovery code (Review Focus 1)
  | 'noKeys' // no account keys yet: set up first
  | 'noMethod' // this unlock method is not set up
  | 'noPrf' // the passkey gave no PRF result
  | 'cancelled' // the passkey ceremony was cancelled
  | 'conflict' // the vault was rotated meanwhile; the save was refused
  | 'notUnlocked'
  | 'offline' // keys could not be read (offline, App Check): nothing is decided from a failed read
  | 'keysExist' // setup refused: this person already has account keys
  | 'failed';

export interface VaultItemMeta {
  vaultKey: string;
  keyEpoch: number;
  updatedAt: string;
  updatedBy: string;
}

export type VaultState = {
  status: VaultStatus;
  isBusy: boolean;
  lastError: VaultError | undefined;
  vaults: VaultModel[];
  vaultAccess: Record<string, VaultAccess>;
  items: Map<string, VaultItemValue>;
  itemMeta: Record<string, VaultItemMeta>;
  selectedVaultKey: string | undefined;
  selectedItemKey: string | undefined;
  search: string;
  autoLockMinutes: number;
};

const initialState: VaultState = {
  status: 'locked',
  isBusy: false,
  lastError: undefined,
  vaults: [],
  vaultAccess: {},
  items: new Map(),
  itemMeta: {},
  selectedVaultKey: undefined,
  selectedItemKey: undefined,
  search: '',
  autoLockMinutes: VAULT_AUTO_LOCK_DEFAULT_MINUTES,
};

/** Role a vault modal is dismissed with when the vault locks underneath it (Review Focus 2). */
export const VAULT_LOCKED_ROLE = 'locked';

/** A refusal of the unlock flow that is not a crypto error. */
class VaultRefusal extends Error {
  constructor(public readonly kind: VaultError) {
    super(kind);
  }
}

function errorKind(e: unknown): VaultError {
  if (e instanceof VaultRefusal) return e.kind;
  if (e instanceof VaultEpochConflictError) return 'conflict';
  if (e instanceof VaultCryptoError) return e.kind === 'password' ? 'password' : 'failed';
  if (e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'AbortError')) return 'cancelled';
  return 'failed';
}

const publicKeysOf = (k: UserKeysModel) => ({ identity: k.identityPublicKey, signing: k.signingPublicKey });
const PASSWORD_WRAP = 'password';
const RECOVERY_WRAP = 'recovery';
const passkeyWrapId = (credentialId: string) => `passkey:${credentialId}`;

/**
 * Everything secret lives in this closure, never in the signal state: the AUK, the private keys and
 * the vault keys (spec 1.196 §5.6 — memory only, never IndexedDB / local storage / SW cache). The
 * decrypted payloads sit in `items` because the UI renders them; `lock()` drops both.
 */
interface Secrets {
  /** bumped by every lock: async work started before checks it and throws its result away */
  generation: number;
  personKey: string;
  tenantId: string;
  auk: Uint8Array | undefined;
  keyset: UnlockedKeyset | undefined;
  vaultKeys: Map<string, { key: Uint8Array; epoch: number }>;
  /** vaultKey → epoch whose key is being opened */
  opening: Map<string, number>;
  itemSubs: Map<string, Subscription>;
  vaultsSub: Subscription | undefined;
  lastDocs: Map<string, VaultItemDoc[]>;
  /** itemKey → the ciphertext it was decrypted from, so an unchanged item is not decrypted again */
  decrypted: Map<string, { ct: string; iv: string; epoch: number; value: VaultItemValue }>;
  /** `vault/item@epoch` already re-read from the server once */
  rereads: Set<string>;
  autoLock: AutoLock | undefined;
  detachListeners: (() => void) | undefined;
  modals: Set<HTMLIonModalElement>;
  clipboardValue: string | undefined;
  clipboardTimer: ReturnType<typeof setTimeout> | undefined;
}

export const VaultStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    vaultService: inject(VaultService),
    userKeysService: inject(UserKeysService),
    prfService: inject(PasskeyPrfService),
    modalController: inject(ModalController),
    toastController: inject(ToastController),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(VAULT_I18N_KEYS),
  })),
  withComputed((store) => ({
    isUnlocked: computed(() => store.status() === 'unlocked'),
    selectedVault: computed(() => store.vaults().find((v) => v.okey === store.selectedVaultKey())),
    /** items of the selected vault (all vaults when none is selected), filtered by the search term */
    visibleItemKeys: computed(() => {
      const vk = store.selectedVaultKey();
      const term = store.search().trim().toLowerCase();
      const meta = store.itemMeta();
      return [...store.items().entries()]
        .filter(([k]) => !vk || meta[k]?.vaultKey === vk)
        .filter(([, v]) => !term || (typeof v !== 'string' && (v.title.toLowerCase().includes(term) || v.tags.some((t) => t.toLowerCase().includes(term)))))
        .map(([k]) => k);
    }),
  })),
  withMethods((store) => {
    const s: Secrets = {
      generation: 0,
      personKey: '',
      tenantId: '',
      auk: undefined,
      keyset: undefined,
      vaultKeys: new Map(),
      opening: new Map(),
      itemSubs: new Map(),
      vaultsSub: undefined,
      lastDocs: new Map(),
      decrypted: new Map(),
      rereads: new Set(),
      autoLock: undefined,
      detachListeners: undefined,
      modals: new Set(),
      clipboardValue: undefined,
      clipboardTimer: undefined,
    };

    const context = (): { personKey: string; tenantId: string } => ({
      personKey: store.appStore.currentUser()?.personKey ?? '',
      tenantId: store.appStore.tenantId(),
    });

    // ---------- auto-lock ----------

    function startAutoLock(): void {
      s.autoLock?.dispose();
      s.autoLock = createAutoLock({ idleMs: store.autoLockMinutes() * 60_000, hiddenMs: VAULT_HIDDEN_LOCK_MS, onLock: () => lock() });
      if (s.detachListeners || typeof document === 'undefined') return;
      const touch = () => s.autoLock?.touch();
      const visibility = () => (document.visibilityState === 'hidden' ? s.autoLock?.hidden() : s.autoLock?.visible());
      const activity = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
      activity.forEach((e) => document.addEventListener(e, touch, { passive: true, capture: true }));
      document.addEventListener('visibilitychange', visibility);
      s.detachListeners = () => {
        activity.forEach((e) => document.removeEventListener(e, touch, { capture: true }));
        document.removeEventListener('visibilitychange', visibility);
      };
    }

    // ---------- clipboard ----------

    /** Clears the clipboard if it still holds what the vault copied (reading may be refused: then it stays). */
    async function clearClipboard(): Promise<void> {
      const value = s.clipboardValue;
      s.clipboardValue = undefined;
      if (s.clipboardTimer !== undefined) clearTimeout(s.clipboardTimer);
      s.clipboardTimer = undefined;
      if (value === undefined || typeof navigator === 'undefined' || !navigator.clipboard?.readText) return;
      try {
        if ((await navigator.clipboard.readText()) === value) await navigator.clipboard.writeText('');
      } catch {
        // no read permission or not focused: nothing we may do
      }
    }

    // ---------- lock ----------

    /** Drops every key reference and decrypted value, stops the listeners, dismisses open vault modals. */
    function lock(): void {
      s.generation++;
      s.autoLock?.dispose();
      s.autoLock = undefined;
      s.detachListeners?.();
      s.detachListeners = undefined;
      s.vaultsSub?.unsubscribe();
      s.vaultsSub = undefined;
      s.itemSubs.forEach((sub) => sub.unsubscribe());
      s.itemSubs.clear();
      s.vaultKeys.forEach((k) => k.key.fill(0));
      s.vaultKeys.clear();
      s.opening.clear();
      s.auk?.fill(0);
      s.auk = undefined;
      s.keyset = undefined;
      s.lastDocs.clear();
      s.decrypted.clear();
      s.rereads.clear();
      const modals = [...s.modals];
      s.modals.clear();
      for (const m of modals) void m.dismiss(undefined, VAULT_LOCKED_ROLE).catch(() => undefined);
      void clearClipboard();
      patchState(store, {
        status: store.status() === 'noKeys' ? 'noKeys' : 'locked',
        isBusy: false,
        vaults: [],
        vaultAccess: {},
        items: new Map(),
        itemMeta: {},
        selectedItemKey: undefined,
      });
    }

    // ---------- items ----------

    function setAccess(vaultKey: string, access: VaultAccess): void {
      patchState(store, { vaultAccess: { ...store.vaultAccess(), [vaultKey]: access } });
    }

    /** Merges the decrypted values of one vault into the map; items of that vault not in `values` disappear. */
    function applyItems(vaultKey: string, values: Map<string, VaultItemValue>, meta: Record<string, VaultItemMeta>): void {
      const items = new Map(store.items());
      const itemMeta = { ...store.itemMeta() };
      for (const [k, m] of Object.entries(itemMeta)) {
        if (m.vaultKey === vaultKey && !values.has(k)) {
          items.delete(k);
          delete itemMeta[k];
          s.decrypted.delete(k);
        }
      }
      values.forEach((v, k) => items.set(k, v));
      Object.assign(itemMeta, meta);
      patchState(store, { items, itemMeta });
    }

    async function decryptOne(vaultKey: string, doc: VaultItemDoc, key: { key: Uint8Array; epoch: number }, gen: number): Promise<VaultItemValue> {
      const cached = s.decrypted.get(doc.okey);
      if (cached && cached.ct === doc.ciphertext && cached.iv === doc.iv && cached.epoch === doc.keyEpoch && doc.keyEpoch === key.epoch) return cached.value;
      if (doc.keyEpoch !== key.epoch) return 'stale';
      let value: VaultItemValue;
      try {
        value = await decryptItem(key.key, doc, { tenantId: s.tenantId, vaultDocKey: vaultKey, itemKey: doc.okey, keyEpoch: key.epoch });
      } catch {
        value = 'broken';
      }
      // locked while decrypting: the plaintext is neither cached nor returned
      if (gen !== s.generation) return 'broken';
      s.decrypted.set(doc.okey, { ct: doc.ciphertext, iv: doc.iv, epoch: doc.keyEpoch, value });
      return value;
    }

    async function decryptVault(vaultKey: string, gen: number): Promise<void> {
      const key = s.vaultKeys.get(vaultKey);
      const docs = s.lastDocs.get(vaultKey);
      if (!key || !docs) return;
      const values = new Map<string, VaultItemValue>();
      const meta: Record<string, VaultItemMeta> = {};
      await Promise.all(
        docs.map(async (d) => {
          values.set(d.okey, await decryptOne(vaultKey, d, key, gen));
          meta[d.okey] = { vaultKey, keyEpoch: d.keyEpoch, updatedAt: d.updatedAt, updatedBy: d.updatedBy };
        }),
      );
      if (gen !== s.generation) return;
      applyItems(vaultKey, values, meta);
      for (const d of docs) if (values.get(d.okey) === 'stale') void reread(vaultKey, d, gen);
    }

    /**
     * An item at another epoch than the vault key (Review Focus 3): the offline cache may hold the
     * copy from before a rotation. Re-read it once from the server; if it is newer than our key, the
     * vault key itself is outdated and is opened again.
     */
    async function reread(vaultKey: string, d: VaultItemDoc, gen: number): Promise<void> {
      const tag = `${vaultKey}/${d.okey}@${d.keyEpoch}`;
      if (s.rereads.has(tag)) return;
      s.rereads.add(tag);
      let fresh: VaultItemDoc | undefined;
      try {
        fresh = await store.vaultService.readItemFromServer(vaultKey, d.okey);
      } catch {
        return; // offline: stays «wird aktualisiert» until the listener delivers
      }
      const key = s.vaultKeys.get(vaultKey);
      if (gen !== s.generation || !key || !fresh) return;
      if (fresh.keyEpoch === key.epoch) {
        const docs = s.lastDocs.get(vaultKey) ?? [];
        s.lastDocs.set(vaultKey, docs.map((x) => (x.okey === fresh.okey ? fresh : x)));
        await decryptVault(vaultKey, gen);
      } else if (fresh.keyEpoch > key.epoch) {
        const v = await store.vaultService.readVault(vaultKey).catch(() => null);
        if (v && gen === s.generation) await openVault(v, gen);
      }
    }

    // ---------- vault keys ----------

    async function openVault(vault: VaultModel, gen: number): Promise<void> {
      const vk = vault.okey;
      const have = s.vaultKeys.get(vk);
      if (have?.epoch === vault.keyEpoch || s.opening.get(vk) === vault.keyEpoch || !s.keyset) return;
      s.opening.set(vk, vault.keyEpoch);
      if (!have) setAccess(vk, 'loading');
      let access: VaultAccess = 'broken';
      let key: Uint8Array | undefined;
      try {
        const share = await store.vaultService.myShare(vk, s.personKey);
        if (!share) access = 'pending';
        else if (share.keyEpoch !== vault.keyEpoch) access = 'stale';
        else {
          let granters: Record<string, UserKeysModel>;
          try {
            granters = await store.userKeysService.of([share.grantedBy]);
          } catch {
            throw new VaultRefusal('offline');
          }
          const granter = granters[share.grantedBy];
          if (granter && s.keyset && gen === s.generation) {
            key = await openShare({
              share, me: s.keyset, myPersonKey: s.personKey, granterSigningKey: granter.signingPublicKey,
              tenantId: s.tenantId, vaultDocKey: vk, expectedEpoch: vault.keyEpoch,
            });
            access = 'ok';
          }
        }
      } catch (e) {
        // a failed read is not a broken share: shown as unavailable, retried on the next vault snapshot or unlock
        access = e instanceof VaultRefusal && e.kind === 'offline' ? 'unavailable' : 'broken';
      } finally {
        if (s.opening.get(vk) === vault.keyEpoch) s.opening.delete(vk);
      }
      if (gen !== s.generation) {
        key?.fill(0);
        return;
      }
      if (key) {
        s.vaultKeys.get(vk)?.key.fill(0);
        s.vaultKeys.set(vk, { key, epoch: vault.keyEpoch });
      }
      setAccess(vk, key ? 'ok' : have ? 'stale' : access);
      if (!key) return;
      if (!s.itemSubs.has(vk)) {
        s.itemSubs.set(vk, store.vaultService.items(vk).subscribe((docs) => {
          if (gen !== s.generation) return;
          s.lastDocs.set(vk, docs);
          void decryptVault(vk, gen);
        }));
      } else {
        await decryptVault(vk, gen);
      }
    }

    function onVaults(vaults: VaultModel[], gen: number): void {
      if (gen !== s.generation) return;
      const keys = new Set(vaults.map((v) => v.okey));
      // a vault I am no longer a member of: forget its key and items
      for (const vk of [...s.itemSubs.keys(), ...s.vaultKeys.keys()]) {
        if (keys.has(vk)) continue;
        s.itemSubs.get(vk)?.unsubscribe();
        s.itemSubs.delete(vk);
        s.vaultKeys.get(vk)?.key.fill(0);
        s.vaultKeys.delete(vk);
        s.lastDocs.delete(vk);
        applyItems(vk, new Map(), {});
      }
      const access = Object.fromEntries(Object.entries(store.vaultAccess()).filter(([k]) => keys.has(k)));
      patchState(store, { vaults, vaultAccess: access });
      for (const v of vaults) void openVault(v, gen);
    }

    function enterUnlocked(keyset: UnlockedKeyset, auk: Uint8Array, personKey: string, tenantId: string): void {
      lock(); // drops anything left from a previous session
      s.keyset = keyset;
      s.auk = auk;
      s.personKey = personKey;
      s.tenantId = tenantId;
      const gen = s.generation;
      patchState(store, { status: 'unlocked', lastError: undefined });
      startAutoLock();
      s.vaultsSub = store.vaultService.listMyVaults(personKey).subscribe((vs) => onVaults(vs, gen));
    }

    // ---------- unlock ----------

    /** Thrown when a lock or another person's sign-in overtook a running unlock / setup. */
    class Superseded extends Error {}

    /** Reads the person's keys strictly; a read error becomes the refusal 'offline'. */
    async function readMine(personKey: string): Promise<UserKeysModel | undefined> {
      try {
        return await store.userKeysService.mine(personKey);
      } catch {
        throw new VaultRefusal('offline');
      }
    }

    async function unlock(getAuk: (k: UserKeysModel, tenantId: string) => Promise<Uint8Array>): Promise<boolean> {
      if (store.status() === 'unlocked') return true;
      const gen = s.generation;
      const { personKey, tenantId } = context();
      // a lock (sign-out, auto-lock, another unlock that won) or a person change since the start voids this unlock
      const check = () => {
        if (gen !== s.generation || context().personKey !== personKey) throw new Superseded();
      };
      patchState(store, { isBusy: true, lastError: undefined });
      let superseded = false;
      try {
        if (!personKey) throw new VaultRefusal('noKeys');
        const keys = await readMine(personKey);
        check();
        if (!keys) {
          patchState(store, { status: 'noKeys' });
          throw new VaultRefusal('noKeys');
        }
        const auk = await getAuk(keys, tenantId);
        let keyset: UnlockedKeyset;
        try {
          check();
          keyset = await openKeyset(keys.keyset, auk, publicKeysOf(keys));
          check();
        } catch (e) {
          auk.fill(0);
          throw e;
        }
        enterUnlocked(keyset, auk, personKey, tenantId);
        return true;
      } catch (e) {
        if (e instanceof Superseded) {
          superseded = true;
          return false;
        }
        // never log the error object of a crypto failure in detail: it is enough to know the kind
        patchState(store, { lastError: errorKind(e) });
        return false;
      } finally {
        if (!superseded) patchState(store, { isBusy: false });
      }
    }

    const wrapOf = (k: UserKeysModel, id: string, method: 'password' | 'recovery') => {
      const w = k.aukWraps?.[id] ?? Object.values(k.aukWraps ?? {}).find((x) => x.method === method);
      if (!w) throw new VaultRefusal('noMethod');
      return w;
    };

    // ---------- modals ----------

    /**
     * Presents a vault modal so that `lock()` can dismiss it with role {@link VAULT_LOCKED_ROLE}. Every
     * modal that shows or edits vault plaintext must go through here.
     */
    async function presentVaultModal<T>(options: ModalOptions): Promise<{ data?: T; role?: string }> {
      if (store.status() !== 'unlocked') return { role: VAULT_LOCKED_ROLE };
      const gen = s.generation;
      const modal = await store.modalController.create(options);
      if (gen !== s.generation) {
        void modal.dismiss(undefined, VAULT_LOCKED_ROLE).catch(() => undefined);
        return { role: VAULT_LOCKED_ROLE };
      }
      s.modals.add(modal);
      try {
        await modal.present();
        return await modal.onWillDismiss<T>();
      } finally {
        s.modals.delete(modal);
      }
    }

    async function saveItem(vaultKey: string, itemKey: string | undefined, p: VaultItemPayload): Promise<string | undefined> {
      const gen = s.generation;
      const key = s.vaultKeys.get(vaultKey);
      if (store.status() !== 'unlocked' || !key) {
        patchState(store, { lastError: 'notUnlocked' });
        return undefined;
      }
      const isNew = !itemKey;
      const ik = itemKey ?? store.vaultService.newItemKey();
      try {
        const enc = await encryptItem(key.key, p, { tenantId: s.tenantId, vaultDocKey: vaultKey, itemKey: ik, keyEpoch: key.epoch });
        if (gen !== s.generation) return undefined; // locked while encrypting: the plaintext is discarded
        await store.vaultService.saveItem(vaultKey, ik, enc, s.personKey, isNew);
        if (gen !== s.generation) return ik;
        s.decrypted.set(ik, { ct: enc.ciphertext, iv: enc.iv, epoch: enc.keyEpoch, value: p });
        const items = new Map(store.items());
        items.set(ik, p);
        const prev = store.itemMeta()[ik];
        patchState(store, {
          items,
          itemMeta: { ...store.itemMeta(), [ik]: { vaultKey, keyEpoch: key.epoch, updatedAt: prev?.updatedAt ?? '', updatedBy: s.personKey } },
          lastError: undefined,
        });
        return ik;
      } catch (e) {
        patchState(store, { lastError: errorKind(e) });
        return undefined;
      }
    }

    return {
      unlockWithPassword: (pw: string) => unlock((k) => unwrapAukWithPassword(wrapOf(k, PASSWORD_WRAP, 'password'), pw)),

      unlockWithRecovery: (code: string) => unlock((k) => unwrapAukWithRecovery(wrapOf(k, RECOVERY_WRAP, 'recovery'), code)),

      unlockWithPasskey: () =>
        unlock(async (k, tenantId) => {
          const wraps = Object.values(k.aukWraps ?? {}).filter((w) => w.method === 'passkey' && w.credentialId);
          if (wraps.length === 0) throw new VaultRefusal('noMethod');
          const r = await store.prfService.evaluate(wraps.map((w) => w.credentialId as string), await VAULT_PRF_SALT(tenantId));
          if (!r) throw new VaultRefusal('noPrf');
          try {
            const w = k.aukWraps[passkeyWrapId(r.credentialId)] ?? wraps.find((x) => x.credentialId === r.credentialId);
            if (!w) throw new VaultRefusal('noMethod');
            return await unwrapAukWithPrf(w, r.output);
          } finally {
            new Uint8Array(r.output).fill(0);
          }
        }),

      /**
       * First use (§10.2 Setup): fresh account keys, wrapped for the vault password and the recovery
       * code, written to userKeys; the vault is unlocked afterwards. The caller validated both secrets.
       */
      async setupKeys(password: string, recoveryCode: string): Promise<boolean> {
        const gen = s.generation;
        const { personKey, tenantId } = context();
        if (!personKey) return false;
        const check = () => {
          if (gen !== s.generation || context().personKey !== personKey) throw new Superseded();
        };
        patchState(store, { isBusy: true, lastError: undefined });
        let auk: Uint8Array | undefined;
        let superseded = false;
        try {
          // never overwrite existing keys: every share wrapped to them would become unopenable
          if (await readMine(personKey)) {
            patchState(store, { status: store.status() === 'unlocked' ? 'unlocked' : 'locked' });
            throw new VaultRefusal('keysExist');
          }
          check();
          const created = await createAccountKeys();
          auk = created.auk;
          const [keyset, pw, rc] = await Promise.all([
            sealKeyset(created.keyset, auk),
            wrapAukWithPassword(auk, password),
            wrapAukWithRecovery(auk, recoveryCode),
          ]);
          check();
          const k = new UserKeysModel(tenantId);
          k.okey = personKey;
          k.identityPublicKey = created.keyset.publicKeys.identity;
          k.signingPublicKey = created.keyset.publicKeys.signing;
          k.keyset = keyset;
          k.aukWraps = { [PASSWORD_WRAP]: pw, [RECOVERY_WRAP]: rc };
          await store.userKeysService.create(k);
          check();
          enterUnlocked(created.keyset, auk, personKey, tenantId);
          return true;
        } catch (e) {
          auk?.fill(0);
          if (e instanceof Superseded) {
            superseded = true;
            return false;
          }
          patchState(store, { lastError: errorKind(e) });
          return false;
        } finally {
          if (!superseded) patchState(store, { isBusy: false });
        }
      },

      /** Adds a passkey unlock (PRF) for the unlocked vault; false when the passkey has no PRF. */
      async addPasskey(): Promise<boolean> {
        if (store.status() !== 'unlocked' || !s.auk) {
          patchState(store, { lastError: 'notUnlocked' });
          return false;
        }
        const gen = s.generation;
        try {
          const r = await store.prfService.evaluate(undefined, await VAULT_PRF_SALT(s.tenantId));
          if (!r) throw new VaultRefusal('noPrf');
          try {
            // locked during the ceremony: wrap nothing
            if (gen !== s.generation || !s.auk) throw new VaultRefusal('notUnlocked');
            const w = await wrapAukWithPrf(s.auk, r.output, r.credentialId);
            await store.userKeysService.addWrap(s.personKey, passkeyWrapId(r.credentialId), w);
          } finally {
            new Uint8Array(r.output).fill(0);
          }
          return true;
        } catch (e) {
          patchState(store, { lastError: errorKind(e) });
          return false;
        }
      },

      /** Reads whether the person has account keys yet (`noKeys` vs `locked`); no effect while unlocked. */
      async refreshKeyStatus(): Promise<void> {
        const gen = s.generation;
        const { personKey } = context();
        if (store.status() === 'unlocked') return;
        if (!personKey) {
          patchState(store, { status: 'noKeys' });
          return;
        }
        let keys: UserKeysModel | undefined;
        try {
          keys = await store.userKeysService.mine(personKey);
        } catch {
          // a failed read decides nothing: the status stays as it is
          patchState(store, { lastError: 'offline' });
          return;
        }
        if (gen === s.generation && context().personKey === personKey && store.status() !== 'unlocked') {
          patchState(store, { status: keys ? 'locked' : 'noKeys' });
        }
      },

      /**
       * How many secrets the store still holds — counts only, never values. For tests and diagnostics:
       * after lock() everything is 0 / false.
       */
      heldSecrets(): { decrypted: number; vaultKeys: number; auk: boolean; keyset: boolean; modals: number } {
        return { decrypted: s.decrypted.size, vaultKeys: s.vaultKeys.size, auk: !!s.auk, keyset: !!s.keyset, modals: s.modals.size };
      },

      lock,

      /** Activity from the UI (e.g. scrolling inside the vault page); document-level input is caught already. */
      touch(): void {
        s.autoLock?.touch();
      },

      setAutoLockMinutes(minutes: number): void {
        patchState(store, { autoLockMinutes: clampAutoLockMinutes(minutes) });
        if (store.status() === 'unlocked') startAutoLock();
      },

      setSearch(search: string): void {
        patchState(store, { search });
      },

      selectVault(vaultKey: string | undefined): void {
        patchState(store, { selectedVaultKey: vaultKey, selectedItemKey: undefined });
      },

      selectItem(itemKey: string | undefined): void {
        patchState(store, { selectedItemKey: itemKey });
      },

      saveItem,

      async deleteItem(vaultKey: string, itemKey: string): Promise<boolean> {
        if (store.status() !== 'unlocked') return false;
        try {
          await store.vaultService.deleteItem(vaultKey, itemKey);
        } catch (e) {
          patchState(store, { lastError: errorKind(e) });
          return false;
        }
        s.decrypted.delete(itemKey);
        const items = new Map(store.items());
        items.delete(itemKey);
        const itemMeta = { ...store.itemMeta() };
        delete itemMeta[itemKey];
        patchState(store, { items, itemMeta, selectedItemKey: store.selectedItemKey() === itemKey ? undefined : store.selectedItemKey() });
        return true;
      },

      /** Copies a secret; the clipboard is cleared after 90 s if it still holds it (§5.6). */
      async copy(value: string): Promise<void> {
        await copyToClipboardDeferred(Promise.resolve(value));
        if (s.clipboardTimer !== undefined) clearTimeout(s.clipboardTimer);
        s.clipboardValue = value;
        s.clipboardTimer = setTimeout(() => void clearClipboard(), VAULT_CLIPBOARD_CLEAR_MS);
      },

      presentVaultModal,

      /**
       * Opens the edit modal for a new (`itemKey` undefined) or existing item and saves what it returns
       * on role `confirm`. When the vault locks meanwhile the modal is dismissed with role `locked`, the
       * unsaved plaintext is discarded (never written) and a toast says why (Review Focus 2).
       * @param component the edit modal; it receives `vaultKey` and `payload` and returns a VaultItemPayload
       */
      async editItem(vaultKey: string, itemKey: string | undefined, component: ModalOptions['component']): Promise<string | undefined> {
        const current = itemKey ? store.items().get(itemKey) : undefined;
        if (itemKey && (current === undefined || typeof current === 'string')) return undefined;
        const r = await presentVaultModal<VaultItemPayload>({ component, componentProps: { vaultKey, payload: current } });
        if (r.role === VAULT_LOCKED_ROLE) {
          const toast = await store.toastController.create({ message: store.i18n.lockedDiscarded(), duration: 4000, position: 'middle' });
          await toast.present();
          return undefined;
        }
        if (r.role !== 'confirm' || !r.data || store.status() !== 'unlocked') return undefined;
        return saveItem(vaultKey, itemKey, r.data);
      },
    };
  }),
  withHooks((store) => ({
    onInit(): void {
      // sign-out or another person: lock at once, then learn whether the (new) person has keys
      let lastPersonKey: string | undefined;
      effect(() => {
        const personKey = store.appStore.currentUser()?.personKey ?? '';
        untracked(() => {
          if (personKey === lastPersonKey) return;
          const changed = lastPersonKey !== undefined;
          lastPersonKey = personKey;
          if (changed) store.lock();
          if (personKey) void store.refreshKeyStatus();
        });
      });
    },
    onDestroy(): void {
      store.lock();
    },
  })),
);
