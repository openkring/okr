import { computed, effect, inject, untracked } from '@angular/core';
import { ModalController, ToastController } from '@ionic/angular';
import type { ModalOptions } from '@ionic/angular';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import type { Subscription } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { UserKeysModel, VAULT_RECOVERY_SHARE_ID, VaultModel, VaultOwnerKind, VaultShareModel } from '@okr/shared-models';
import { copyToClipboardDeferred } from '@okr/shared-util-angular';
import { DateFormat, parseDate } from '@okr/shared-util-core';
import {
  PasskeyPrfService, UserKeysService, VaultEpochConflictError, VaultFileService, VaultMembersTimeoutError, VaultService, type VaultItemDoc,
} from '@okr/security-vault-data-access';
import {
  clampAutoLockMinutes, createAccountKeys, createAutoLock, createVaultKey, decryptFile, decryptItem, encryptFile, encryptItem, grantRecoveryShare, grantShare,
  openKeyset, openShare, sealKeyset, unwrapAukWithPassword, VAULT_FILE_PLAINTEXT_MAX_BYTES,
  unwrapAukWithPrf, unwrapAukWithRecovery, VAULT_AUTO_LOCK_DEFAULT_MINUTES, VAULT_CLIPBOARD_CLEAR_MS, VAULT_HIDDEN_LOCK_MS, VAULT_I18N_KEYS,
  VAULT_PRF_SALT, VaultCryptoError, wrapAukWithPassword, wrapAukWithPrf, wrapAukWithRecovery,
  type AutoLock, type UnlockedKeyset, type VaultItemFormModel, type VaultItemPayload,
} from '@okr/security-vault-util';

import { VAULT_ERROR_I18N } from './vault-error';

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
  | 'vaultExists' // one vault per owner (phase 1)
  | 'vaultInSetup' // an unfinished personal vault younger than VAULT_UNFINISHED_AFTER_MS (maybe mid-setup elsewhere)
  | 'noBackupKey' // an admin who is no holder may create an office vault only once the backup key exists (§6.5)
  | 'membersTimeout' // the office vault exists, but its members were not listed in time
  | 'fileTooLarge' // a document file over the 25 MB cap
  | 'broken' // an item or file does not decrypt
  | 'failed';

/** What `createVault` needs; a personal vault's owner is the caller, an office vault's the responsibility. */
export interface NewVault {
  ownerKind: Extract<VaultOwnerKind, 'person' | 'responsibility'>;
  /** personKey for 'person' (must be the caller), responsibility okey for 'responsibility' */
  ownerKey: string;
  name: string;
  icon?: string;
  color?: string;
  /** office vault: the current holders who get a share now (persons without account keys stay pending) */
  holderPersonKeys?: string[];
}

/**
 * A personal vault without my share counts as unfinished (its first share write failed) only once it is
 * this old: before that, another device of mine may still be writing its shares.
 */
export const VAULT_UNFINISHED_AFTER_MS = 2 * 60_000;

/** How long `createVault` waits for the first vault list after the unlock. */
const VAULTS_LOADED_WAIT_MS = 10_000;

/** localStorage key of the person's auto-lock minutes — a number only, never anything secret (R24(5)). */
export const vaultAutoLockStorageKey = (personKey: string) => `okr.vault.autoLockMinutes.${personKey}`;

/** The remembered auto-lock time of a person on this device (the default when none is stored). */
export function readAutoLockMinutes(personKey: string): number {
  if (!personKey || typeof localStorage === 'undefined') return VAULT_AUTO_LOCK_DEFAULT_MINUTES;
  const raw = Number(localStorage.getItem(vaultAutoLockStorageKey(personKey)));
  return raw ? clampAutoLockMinutes(raw) : VAULT_AUTO_LOCK_DEFAULT_MINUTES;
}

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
  /** the vault list has arrived at least once since the unlock (until then «I have no vault» is unknown) */
  vaultsLoaded: boolean;
  /** names of the offices that own vaults, by responsibility key (no secret; read once) */
  ownerNames: Record<string, string>;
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
  vaultsLoaded: false,
  ownerNames: {},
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
  if (e instanceof VaultMembersTimeoutError) return 'membersTimeout';
  // Firestore / callable / fetch failures without a connection: say that the vault needs one
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 'unavailable' || code === 'functions/unavailable' || (typeof navigator !== 'undefined' && navigator.onLine === false)) return 'offline';
  if (e instanceof VaultCryptoError) return e.kind === 'password' ? 'password' : e.kind === 'decrypt' || e.kind === 'verify' ? 'broken' : 'failed';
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
    vaultFileService: inject(VaultFileService),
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
    /** the friendly text of lastError, in the user's language ('' when there is none) */
    lastErrorText: computed(() => {
      const e = store.lastError();
      return e ? store.i18n[VAULT_ERROR_I18N[e]]() : '';
    }),
    /** the caller's personal vault, if any (one per owner in phase 1) */
    personalVault: computed(() => {
      const pk = store.appStore.currentUser()?.personKey ?? '';
      return store.vaults().find((v) => v.ownerKind === 'person' && v.ownerKey === pk);
    }),
    /**
     * My personal vault when it looks unfinished: still at epoch 1 and no share for me. The UI offers
     * «Tresor fertig einrichten»; finishPersonalVault re-checks everything on the server first.
     */
    unfinishedPersonalVault: computed(() => {
      const pk = store.appStore.currentUser()?.personKey ?? '';
      const v = store.vaults().find((x) => x.ownerKind === 'person' && x.ownerKey === pk);
      return v && v.keyEpoch === 1 && store.vaultAccess()[v.okey] === 'pending' ? v : undefined;
    }),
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
        vaultsLoaded: false,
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

    const ownerNameRequests = new Set<string>();
    /** owner personKey → the personal vault doc this device wrote whose share writes then failed (ids only, no secret) */
    const ownFailedVaults = new Map<string, string>();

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
      patchState(store, { vaults, vaultsLoaded: true, vaultAccess: access });
      for (const v of vaults) void openVault(v, gen);
      for (const v of vaults) if (v.ownerKind === 'responsibility') void loadOwnerName(v.ownerKey);
    }

    /** the office name of an office vault, for the item detail (§10.2) */
    async function loadOwnerName(responsibilityKey: string): Promise<void> {
      if (!responsibilityKey || ownerNameRequests.has(responsibilityKey)) return;
      ownerNameRequests.add(responsibilityKey);
      const name = await store.vaultService.readResponsibilityName(responsibilityKey);
      if (name) patchState(store, { ownerNames: { ...store.ownerNames(), [responsibilityKey]: name } });
      else ownerNameRequests.delete(responsibilityKey); // try again with the next vault snapshot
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

    /**
     * Encrypts and uploads the file the member picked for a document item; returns the payload with its
     * new file reference (the DEK sits only inside the encrypted payload). Undefined = refused / locked.
     */
    async function uploadFile(vaultKey: string, upload: File, gen: number): Promise<VaultItemPayload['file'] | undefined> {
      if (upload.size > VAULT_FILE_PLAINTEXT_MAX_BYTES) throw new VaultRefusal('fileTooLarge');
      const fileId = store.vaultService.newItemKey();
      const plain = new Uint8Array(await upload.arrayBuffer());
      if (gen !== s.generation) return undefined;
      const { dek, cipher } = await encryptFile(plain, { tenantId: s.tenantId, vaultDocKey: vaultKey, fileId });
      plain.fill(0);
      if (gen !== s.generation) return undefined; // locked while encrypting: nothing leaves the device
      await store.vaultFileService.upload(vaultKey, fileId, new Blob([cipher as unknown as BlobPart], { type: 'application/octet-stream' }));
      return { fileId, name: upload.name, mimeType: upload.type || 'application/octet-stream', size: upload.size, dek };
    }

    /** Removes a document's encrypted file; a failure leaves an unreadable orphan (purged with the vault), never blocks. */
    function dropFile(vaultKey: string, fileId: string | undefined): void {
      if (!fileId) return;
      void store.vaultService.deleteFile(vaultKey, fileId).catch(() => undefined);
    }

    /** Saves the result of the edit modal: uploads a picked file first, then the encrypted payload. */
    async function saveFormModel(vaultKey: string, itemKey: string | undefined, data: VaultItemFormModel): Promise<string | undefined> {
      const gen = s.generation;
      const { upload, ...payload } = data;
      const previous = itemKey ? store.items().get(itemKey) : undefined;
      const oldFileId = previous && typeof previous !== 'string' ? previous.file?.fileId : undefined;
      let p: VaultItemPayload = payload;
      if (upload) {
        try {
          const file = await uploadFile(vaultKey, upload, gen);
          if (!file) return undefined;
          p = { ...payload, file };
        } catch (e) {
          patchState(store, { lastError: errorKind(e) });
          return undefined;
        }
      }
      if (p.type !== 'document') delete p.file;
      const ik = await saveItem(vaultKey, itemKey, p);
      if (!ik) {
        if (upload) dropFile(vaultKey, p.file?.fileId); // the new file belongs to nothing
        return undefined;
      }
      if (oldFileId && oldFileId !== p.file?.fileId) dropFile(vaultKey, oldFileId);
      return ik;
    }

    /**
     * Confirms on the server that a personal vault is unfinished, else refuses: it is at least
     * VAULT_UNFINISHED_AFTER_MS old (its own `createdAt`, a client StoreDateTime), my share does not
     * exist, it is still at epoch 1 and it holds no item. The age check is skipped for a vault whose
     * creation failed on this very device (`ownFailed`): no other attempt can be running for it. Any read error refuses with 'offline' — a
     * cached or failed read must never let a healthy vault's share be overwritten.
     * @returns the fresh vault doc
     */
    async function checkUnfinished(v: VaultModel, me: string, ownFailed: boolean): Promise<VaultModel> {
      const created = parseDate(v.createdAt, DateFormat.StoreDateTime, false);
      if (!ownFailed && (!created || Date.now() - created.getTime() < VAULT_UNFINISHED_AFTER_MS)) throw new VaultRefusal('vaultInSetup');
      let share: VaultShareModel | null;
      let fresh: VaultModel | null;
      let hasItems: boolean;
      try {
        [share, fresh, hasItems] = await Promise.all([
          store.vaultService.myShareStrict(v.okey, me),
          store.vaultService.readVault(v.okey),
          store.vaultService.hasItemsStrict(v.okey),
        ]);
      } catch {
        throw new VaultRefusal('offline');
      }
      if (share || !fresh || fresh.keyEpoch !== 1 || hasItems) throw new VaultRefusal('vaultExists');
      return fresh;
    }

    /** Waits (bounded) until the vault list has arrived once since the unlock; false on a timeout or a lock. */
    async function vaultsArrived(gen: number): Promise<boolean> {
      const deadline = Date.now() + VAULTS_LOADED_WAIT_MS;
      while (!store.vaultsLoaded()) {
        if (gen !== s.generation || Date.now() >= deadline) return false;
        await new Promise((r) => setTimeout(r, 50));
      }
      return gen === s.generation;
    }

    /**
     * Creates a personal or office vault (§6.5, R24(4)): reads the tenant's backup key, generates the
     * vault key, seals and signs the shares (the creator's when they are a member, the holders' who have
     * account keys) and — when a backup key exists — the `_recovery` share. The vault doc is written
     * first and the shares after (VaultService.createVault; for an office vault it waits for the members).
     * The vault key is forgotten afterwards: members open it through their share like any other vault.
     */
    async function createVault(n: NewVault): Promise<string | undefined> {
      // a second call while one runs (double tap) is refused quietly: isBusy is set before the first await
      if (store.isBusy()) return undefined;
      const gen = s.generation;
      const keyset = s.keyset;
      if (store.status() !== 'unlocked' || !keyset) {
        patchState(store, { lastError: 'notUnlocked' });
        return undefined;
      }
      const me = s.personKey;
      const tenantId = s.tenantId;
      const isPersonal = n.ownerKind === 'person';
      if ((isPersonal && n.ownerKey !== me) || !n.ownerKey) {
        patchState(store, { lastError: 'failed' });
        return undefined;
      }
      const recipients = isPersonal ? [me] : [...new Set(n.holderPersonKeys ?? [])];
      const creatorIsMember = recipients.includes(me);
      patchState(store, { isBusy: true, lastError: undefined });
      const vaultKey = createVaultKey();
      try {
        // «no vault yet» is only known once the vault list has arrived (a tap right after the unlock)
        if (!(await vaultsArrived(gen))) {
          if (gen !== s.generation) return undefined;
          throw new VaultRefusal('offline');
        }
        let existing = store.vaults().find((v) => v.ownerKind === n.ownerKind && v.ownerKey === n.ownerKey);
        // a retry right after this device's own failed attempt: its vault doc may not be in the list yet
        const failedKey = isPersonal ? ownFailedVaults.get(n.ownerKey) : undefined;
        if (!existing && failedKey) {
          try {
            existing = (await store.vaultService.readVault(failedKey)) ?? undefined;
          } catch {
            throw new VaultRefusal('offline');
          }
        }
        // A personal vault whose first share write failed is finished in place with a fresh key (the rules
        // deny deleting it) — only after strict server checks (checkUnfinished).
        const ownFailed = !!existing && existing.okey === failedKey;
        const candidate = existing && isPersonal && existing.keyEpoch === 1 && (ownFailed || store.vaultAccess()[existing.okey] === 'pending') ? existing : undefined;
        if (existing && !candidate) throw new VaultRefusal('vaultExists');
        const redo = candidate ? await checkUnfinished(candidate, me, ownFailed) : undefined;
        if (gen !== s.generation) return undefined;
        let backup: Awaited<ReturnType<VaultService['readBackupKey']>>;
        let keys: Record<string, UserKeysModel>;
        try {
          [backup, keys] = await Promise.all([
            store.vaultService.readBackupKey(tenantId),
            store.userKeysService.of(recipients.filter((k) => k !== me)),
          ]);
        } catch {
          throw new VaultRefusal('offline');
        }
        // an admin who is no holder may create an office vault only once the backup key exists (§6.5)
        if (!isPersonal && !creatorIsMember && !backup) throw new VaultRefusal('noBackupKey');
        if (gen !== s.generation) return undefined;
        const vaultDocKey = redo?.okey ?? store.vaultService.newItemKey();
        const common = { vaultKey, granter: keyset, granterPersonKey: me, tenantId, vaultDocKey, keyEpoch: 1 };
        const shares: Record<string, VaultShareModel> = {};
        for (const pk of recipients) {
          if (pk === me) {
            shares[pk] = await grantShare({ ...common, recipient: keyset.publicKeys, recipientPersonKey: pk });
          } else if (keys[pk]) {
            shares[pk] = await grantShare({ ...common, recipient: { identity: keys[pk].identityPublicKey, signing: keys[pk].signingPublicKey }, recipientPersonKey: pk });
          } // a holder without account keys stays pending (§6.2)
        }
        if (backup) {
          shares[VAULT_RECOVERY_SHARE_ID] = await grantRecoveryShare({ ...common, backupPublicKey: backup.publicKey, backupKeyId: backup.backupKeyId });
        }
        if (gen !== s.generation) return undefined;
        let key: string;
        if (redo) {
          await store.vaultService.completeVault(redo, shares, redo.hasRecoveryShare);
          key = redo.okey;
        } else {
          const v = new VaultModel(tenantId);
          v.okey = vaultDocKey;
          v.ownerKind = n.ownerKind;
          v.ownerKey = n.ownerKey;
          v.name = n.name;
          v.icon = n.icon ?? (isPersonal ? 'person' : 'people');
          v.color = n.color ?? '';
          v.createdBy = me;
          try {
            key = await store.vaultService.createVault(v, shares);
          } catch (e) {
            // this device's own attempt is over: its retry need not wait out VAULT_UNFINISHED_AFTER_MS
            if (isPersonal) ownFailedVaults.set(n.ownerKey, vaultDocKey);
            throw e;
          }
        }
        // the vault snapshot may have arrived before my share was written: open it again now
        const created = store.vaults().find((v) => v.okey === key);
        if (created && gen === s.generation && store.vaultAccess()[key] !== 'ok') void openVault(created, gen);
        if (isPersonal) ownFailedVaults.delete(n.ownerKey);
        return key;
      } catch (e) {
        patchState(store, { lastError: errorKind(e) });
        return undefined;
      } finally {
        vaultKey.fill(0);
        if (gen === s.generation) patchState(store, { isBusy: false });
      }
    }

    return {
      createVault,

      /** «Tresor fertig einrichten»: finishes my unfinished personal vault (see checkUnfinished). */
      async finishPersonalVault(): Promise<string | undefined> {
        const v = store.unfinishedPersonalVault();
        if (!v) return undefined;
        return createVault({ ownerKind: 'person', ownerKey: v.ownerKey, name: v.name, icon: v.icon, color: v.color });
      },

      /**
       * Decrypts a document item's file on the device. Undefined (with lastError) when it cannot be read
       * or does not decrypt; the plaintext Blob is the caller's to hand to the browser and drop.
       */
      async downloadFile(itemKey: string): Promise<Blob | undefined> {
        const gen = s.generation;
        const p = store.items().get(itemKey);
        const meta = store.itemMeta()[itemKey];
        if (store.status() !== 'unlocked' || !p || typeof p === 'string' || !p.file || !meta) {
          patchState(store, { lastError: 'notUnlocked' });
          return undefined;
        }
        const f = p.file;
        try {
          const cipher = new Uint8Array(await (await store.vaultFileService.download(meta.vaultKey, f.fileId)).arrayBuffer());
          if (gen !== s.generation) return undefined;
          const plain = await decryptFile(f.dek, cipher, { tenantId: s.tenantId, vaultDocKey: meta.vaultKey, fileId: f.fileId });
          if (gen !== s.generation) {
            plain.fill(0);
            return undefined;
          }
          return new Blob([plain as unknown as BlobPart], { type: f.mimeType || 'application/octet-stream' });
        } catch (e) {
          patchState(store, { lastError: errorKind(e) });
          return undefined;
        }
      },

      clearError(): void {
        patchState(store, { lastError: undefined });
      },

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

      /** Sets and remembers (per person, on this device) the auto-lock time; 1–60 minutes. */
      setAutoLockMinutes(minutes: number): void {
        const m = clampAutoLockMinutes(minutes);
        patchState(store, { autoLockMinutes: m });
        const pk = context().personKey;
        if (pk && typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(vaultAutoLockStorageKey(pk), String(m));
          } catch {
            // storage full or blocked: the setting holds for this session only
          }
        }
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
        const current = store.items().get(itemKey);
        const fileId = current && typeof current !== 'string' ? current.file?.fileId : undefined;
        try {
          await store.vaultService.deleteItem(vaultKey, itemKey);
        } catch (e) {
          patchState(store, { lastError: errorKind(e) });
          return false;
        }
        // the item doc is gone; its encrypted file goes after it (R24(3))
        dropFile(vaultKey, fileId);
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
        const toast = await store.toastController.create({ message: store.i18n.detail_copied(), duration: 3000, position: 'bottom' });
        await toast.present();
      },

      presentVaultModal,

      /**
       * Opens the edit modal for a new (`itemKey` undefined) or existing item and saves what it returns
       * on role `confirm`. When the vault locks meanwhile the modal is dismissed with role `locked`, the
       * unsaved plaintext is discarded (never written) and a toast says why (Review Focus 2).
       * @param component the edit modal; it receives `vaultKey` and `payload` and returns a VaultItemFormModel
       *   (a VaultItemPayload plus, for a document, the picked `upload` that is encrypted and uploaded here)
       * @param newPayload for a new item: the empty payload of the chosen type (from the type picker)
       */
      async editItem(vaultKey: string, itemKey: string | undefined, component: ModalOptions['component'], newPayload?: VaultItemPayload): Promise<string | undefined> {
        const current = itemKey ? store.items().get(itemKey) : newPayload;
        if (itemKey && (current === undefined || typeof current === 'string')) return undefined;
        const r = await presentVaultModal<VaultItemFormModel>({ component, componentProps: { vaultKey, payload: current } });
        if (r.role === VAULT_LOCKED_ROLE) {
          const toast = await store.toastController.create({ message: store.i18n.lockedDiscarded(), duration: 4000, position: 'middle' });
          await toast.present();
          return undefined;
        }
        if (r.role !== 'confirm' || !r.data || store.status() !== 'unlocked') return undefined;
        return saveFormModel(vaultKey, itemKey, r.data);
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
          patchState(store, { autoLockMinutes: readAutoLockMinutes(personKey) });
          if (personKey) void store.refreshKeyStatus();
        });
      });
    },
    onDestroy(): void {
      store.lock();
    },
  })),
);
