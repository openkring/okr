import { computed, effect, inject, untracked } from '@angular/core';
import { ModalController, ToastController } from '@ionic/angular';
import type { ModalOptions } from '@ionic/angular';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { firstValueFrom, type Subscription } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { UserKeysModel, VAULT_RECOVERY_SHARE_ID, VaultBackupKeyModel, VaultModel, VaultOwnerKind, VaultShareModel, type VaultPreviousKey } from '@okr/shared-models';
import { copyToClipboardDeferred } from '@okr/shared-util-angular';
import { DateFormat, fill, getTodayStr, hasRole, parseDate } from '@okr/shared-util-core';
import {
  PasskeyPrfService, UserKeysService, VaultEpochConflictError, VaultFileService, VaultItemsChangedError, VaultMembersTimeoutError, VaultService,
  type VaultItemDoc, type VaultRecoveryDoc, type VaultTrusteeChangeDoc,
} from '@okr/security-vault-data-access';
import {
  clampAutoLockMinutes, effectiveAutoLockMinutes, isAutoLockMinutes, confirmNeedsFingerprint, keysReplacedSince, officeVaultKey, personalVaultKey, VAULT_MAX_PREVIOUS_KEYS, recoveryRequesterNewKeys, shareGranterAllowed, shareGranterNeedsTrustees, vaultKeyConfirmedByItems, createAccountKeys, fingerprint, leaverHintItems, newVaultConfirmFormModel, openPreviousKeys, reencryptItems, reencryptPlan, rotationRecipients, sealPreviousKeys, createAutoLock, createVaultKey, decryptFile, decryptItem, encryptFile, encryptItem, grantRecoveryShare, grantShare,
  approversOf, checkedRecoveryApprovers, newVaultRecoveryApproveFormModel, newVaultRecoveryRequestFormModel, newVaultTrusteeChangeApproveFormModel, trusteeChangeIsOpen, openKeyset, openShare, recoveryApprovers, recoveryIsOpen, sealKeyset, unwrapAukWithPassword, VAULT_FILE_PLAINTEXT_MAX_BYTES,
  unwrapAukWithPrf, unwrapAukWithRecovery, VAULT_CLIPBOARD_CLEAR_MS, VAULT_HIDDEN_LOCK_MS, VAULT_I18N_KEYS,
  VAULT_PRF_SALT, VaultCryptoError, wrapAukWithPassword, wrapAukWithPrf, wrapAukWithRecovery,
  type AutoLock, type BackupKeyTrust, type UnlockedKeyset, type VaultConfirmFormModel, type VaultItemFormModel, type VaultItemPayload,
  type VaultPasswordFormModel, type VaultRecoveryApproveFormModel, type VaultRecoveryRequestFormModel, type VaultTrusteeChangeApproveFormModel,
  type VaultTrusteeChangeApproveView,
} from '@okr/security-vault-util';

import {
  approveRecoveryRequest, checkBackupKey, completeRecoveryRequest, dealBackupKey, openRecoveryRequest, resignBackupKey, wrapTarget, type CheckedBackupKey, type VaultBackupContext,
} from './vault-backup';
import { VAULT_ERROR_I18N, VaultRefusal, VaultSuperseded } from './vault-error';
import { approveTrusteeChange, cancelTrusteeChange, completeTrusteeChange, proposeTrusteeChange } from './vault-trustee-ceremony';

export type VaultStatus = 'noKeys' | 'locked' | 'unlocked';
/**
 * A decrypted item, or why it is not: `stale` = a newer keyEpoch than my key, being re-read; `broken` = fails to decrypt
 * (an older epoch whose key is not in my share's chain included).
 */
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
  | 'unavailable' // the keys read was denied (an impersonated session, §11): «in dieser Sitzung nicht verfügbar»
  | 'keysExist' // setup refused: this person already has account keys
  | 'vaultExists' // one vault per owner (phase 1)
  | 'officeVaultExists' // the office already has a vault, maybe one I cannot see (R32: fixed id office_<key>)
  | 'vaultInSetup' // an unfinished personal vault younger than VAULT_UNFINISHED_AFTER_MS (maybe mid-setup elsewhere)
  | 'noBackupKey' // an admin who is no holder may create an office vault only once the backup key exists (§6.5)
  | 'membersTimeout' // the office vault exists, but its members were not listed in time
  | 'fileTooLarge' // a document file over the 25 MB cap
  | 'broken' // an item or file does not decrypt
  | 'noFingerprint' // a confirm of a person with new keys without «Ich habe den Code verglichen»
  | 'memberNoKeys' // a confirm of a person who has no account keys yet
  | 'trustees' // 2 … 10 distinct trustees and a threshold of 2 … n (R19)
  | 'backupExists' // the tenant already has a backup key (change the trustees instead)
  | 'trusteeNoKeys' // a chosen trustee has no account keys yet
  | 'notTrustee' // only a trustee may request, approve or complete a recovery
  | 'recoveryTarget' // personal vault: only its owner; office vault: a current member (§7.2)
  | 'noRecoveryShare' // the vault has no usable recovery share
  | 'ownRequest' // a trustee may not approve their own request
  | 'alreadyApproved'
  | 'recoveryClosed' // the request is done, cancelled or expired
  | 'spokeInPerson' // a personal vault's approval needs «Ich habe mit der Person gesprochen»
  | 'notEnoughApprovals' // fewer approvals than the threshold needs
  | 'notDealer' // only the dealer of the backup key, while admin, re-signs it (§15.1)
  | 'backupInvalid' // the backup key's dealer signature does not verify: nothing is wrapped to it (§15.1)
  | 'notAdmin' // only an admin who is a current trustee proposes a trustee change (§15.2)
  | 'unchanged' // the proposed trustees and threshold are the current ones
  | 'changeOpen' // a trustee change is already open
  | 'backupRenewed' // the backup key changed after the change was proposed / the request was approved: start again (§15.2, F12)
  | 'blockedVault' // a vault's `_recovery` share blocks renewing the backup key (§15.3): its name is the refusal's subject
  | 'blockedTrustee' // a trustee without keys blocks renewing the backup key (§15.3): their personKey is the subject
  | 'backupUnverified' // the backup key's dealer signature is not 'verified': a recovery waits for an admin (§15.3)
  | 'chainIncomplete' // a rotation refused: items still use an epoch this device's chain lacks, or over 20 epochs are in use (§15.6)
  | 'failed';

/** A member waiting for access (§6.2), as the pending banner shows them. */
export interface VaultPendingView {
  personKey: string;
  name: string;
  /** the person has account keys (without them nothing can be confirmed yet) */
  hasKeys: boolean;
  /** their keys are new: the confirm shows the fingerprint and needs «Ich habe den Code verglichen» */
  needsFingerprint: boolean;
  /** StoreDateTime of their outdated share in this vault, '' = none */
  lastShareAt: string;
}

/**
 * A running rotation (§6.3 «with a progress line»): reading → writing the new shares, then (§15.6) re-encrypting the
 * items in batches, `done` of `total` entries so far.
 */
export type VaultRotationProgress =
  | { phase: 'reading' | 'writing'; count: number }
  | { phase: 'reencrypting'; done: number; total: number };

/** «Passwörter ändern, die X kannte» (§6.3, §15.4): one leaver (name may be empty = unknown) and the entries they could see. */
export type VaultLeaverHintView = { personKey: string; name: string; itemKeys: string[] }[];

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

/** The pre-§15.6 localStorage key of the auto-lock minutes: read once after unlock, moved to the account, removed. */
export const vaultAutoLockStorageKey = (personKey: string) => `okr.vault.autoLockMinutes.${personKey}`;

/**
 * localStorage key that marks a recovery request whose backup key was renewed meanwhile (F12): it is shown once and
 * never completed again on this device — the requester cancels it and asks again. Holds a date only, never a secret.
 */
export const vaultBackupRenewedStorageKey = (requestKey: string) => `okr.vault.backupRenewed.${requestKey}`;

/** localStorage key of this device's auto-lock override — a number only, never anything secret (R24(5)). */
export const vaultAutoLockDeviceKey = (personKey: string) => `okr.vault.autoLockOverride.${personKey}`;

/** This device's auto-lock override of a person; undefined when there is none (or it is not 1–60 whole minutes). */
function readDeviceAutoLock(personKey: string): number | undefined {
  if (!personKey || typeof localStorage === 'undefined') return undefined;
  try {
    const raw = localStorage.getItem(vaultAutoLockDeviceKey(personKey));
    if (raw === null) return undefined;
    const n = Number(raw);
    return isAutoLockMinutes(n) ? n : undefined;
  } catch {
    return undefined;
  }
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
  /** fills `{name}` in the text of lastError: the blocking vault's or trustee's name ('blockedVault', 'blockedTrustee') */
  lastErrorName: string | undefined;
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
  /** the auto-lock time stored on the account (userKeys.autoLockMinutes), read on unlock */
  accountAutoLockMinutes: number | undefined;
  /** this device's override (localStorage), if any */
  deviceAutoLockMinutes: number | undefined;
  /** vaultKey → members waiting for access, for the vaults I can open (R25) */
  pending: Record<string, VaultPendingView[]>;
  /** vaultKey → the rotation this device is running */
  rotation: Record<string, VaultRotationProgress>;
  /** the tenant's backup key (public parts only); undefined = none or not loaded yet (see backupKeyLoaded) */
  backupKey: VaultBackupKeyModel | undefined;
  backupKeyLoaded: boolean;
  /** §15.1: whether backupKey's dealer signature verifies; undefined = no key or not checked yet */
  backupKeyTrust: BackupKeyTrust | undefined;
  /** vaultKey → its open recovery requests, for the members' «Wiederherstellung läuft» banner (R25(2)) */
  recoveries: Record<string, VaultRecoveryDoc[]>;
  /** every recovery request of the tenant (trustee view, watchTrusteeView) */
  trusteeRecoveries: VaultRecoveryDoc[];
  /** requestKey → true when the requester's keys are new (I6): the request is marked red */
  newKeyRequests: Record<string, boolean>;
  /** every vault of the tenant (trustee view: names and members for the request dialog) */
  tenantVaults: VaultModel[];
  /** the tenant's trustee changes, newest first (live for current trustees only, §15.2) */
  trusteeChanges: VaultTrusteeChangeDoc[];
  /** requestKey → true: my request whose backup key was renewed meanwhile (F12) — never completed, ask again */
  renewedRecoveries: Record<string, boolean>;
  /** requestKey → true: the trigger removed my approval of this request (wrong code or tick missing, §15.5) */
  refusedApprovals: Record<string, boolean>;
  /** the request this device is completing and renewing the backup key for (§15.3) */
  renewingRecovery: string | undefined;
};

const initialState: VaultState = {
  status: 'locked',
  isBusy: false,
  lastError: undefined,
  lastErrorName: undefined,
  vaults: [],
  vaultsLoaded: false,
  ownerNames: {},
  vaultAccess: {},
  items: new Map(),
  itemMeta: {},
  selectedVaultKey: undefined,
  selectedItemKey: undefined,
  search: '',
  accountAutoLockMinutes: undefined,
  deviceAutoLockMinutes: undefined,
  pending: {},
  rotation: {},
  backupKey: undefined,
  backupKeyLoaded: false,
  backupKeyTrust: undefined,
  recoveries: {},
  trusteeRecoveries: [],
  newKeyRequests: {},
  tenantVaults: [],
  trusteeChanges: [],
  renewedRecoveries: {},
  refusedApprovals: {},
  renewingRecovery: undefined,
};

/** Role a vault modal is dismissed with when the vault locks underneath it (Review Focus 2). */
export const VAULT_LOCKED_ROLE = 'locked';

/** A Firestore / callable permission denial. */
function isDenied(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return code === 'permission-denied' || code === 'firestore/permission-denied';
}

function errorKind(e: unknown): VaultError {
  if (e instanceof VaultRefusal) return e.kind;
  if (e instanceof VaultEpochConflictError || e instanceof VaultItemsChangedError) return 'conflict';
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

/** A vault key I hold, with the chain of earlier keys (§15.6); `lock()` zeroes all of them. */
interface HeldVaultKey {
  key: Uint8Array;
  epoch: number;
  previous: Map<number, Uint8Array>;
}

/** Zeroes a held vault key and its whole chain. */
function zeroHeld(k: HeldVaultKey | undefined): void {
  if (!k) return;
  k.key.fill(0);
  k.previous.forEach((p) => p.fill(0));
  k.previous.clear();
}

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
  /** vaultKey → my vault key at `epoch` and the opened keys of earlier epochs (§15.6 chain, from my share's `previousKeys`) */
  vaultKeys: Map<string, HeldVaultKey>;
  /** vaultKey → my share's sealed `previousKeys` at the held epoch (copied onto a share I grant, §15.6) */
  sealedChains: Map<string, VaultPreviousKey[]>;
  /** vaultKeys whose re-encryption runs on this device (§15.6) */
  reencrypting: Set<string>;
  /**
   * `vaultKey|epoch` whose re-encryption is settled for this session: finished (chain dropped), or left items it cannot
   * move (damaged, too large). Not run again until the next unlock.
   */
  reencryptSettled: Set<string>;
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
  /** vaultKey → who granted my share at the opened epoch (decides whether I may end a handover) */
  shareGranters: Map<string, string>;
  /** vaultKey → `keyEpoch|members` the pending list was loaded for */
  pendingLoadedFor: Map<string, string>;
  /** vaultKeys with a rotation running on this device */
  rotating: Set<string>;
  /** `vaultKey|handoverFrom` for which this session already tried to end the handover */
  handoverTried: Set<string>;
  /** `vaultKey/personKey` confirms in flight (double tap) */
  confirming: Set<string>;
  /** vaultKey → live recovery requests of a vault I am a member of */
  recoverySubs: Map<string, Subscription>;
  /** the trustee view's live recovery requests */
  trusteeSub: Subscription | undefined;
  /** the live trustee changes (current trustees, §15.2) */
  changeSub: Subscription | undefined;
  /** `vaultKey|keyEpoch` whose missing recovery share this session tried to add once */
  recoveryShareTried: Set<string>;
  /** requestKeys resumeRecoveries already tried to complete this session (§15.3) */
  recoveryTried: Set<string>;
  /** requestKeys I approved this session — an approval that disappears from one was refused by the trigger (§15.5) */
  myApprovals: Set<string>;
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
    /** the minutes in force: the device override, else the account value, else 10; always 1–60 */
    autoLockMinutes: computed(() => effectiveAutoLockMinutes({ device: store.deviceAutoLockMinutes(), account: store.accountAutoLockMinutes() })),
    /** which setting is in force */
    autoLockSource: computed(() => (store.deviceAutoLockMinutes() !== undefined ? 'device' : 'account')),
    /**
     * §15.1: the backup key a `_recovery` share may be wrapped to — signed by its dealer ('verified') or dealt
     * before signatures ('unsigned'). Nothing is wrapped to an invalid one; requesting and approving a recovery, the
     * trustee views and the trustee-change ceremony (anchored by the rebuilt public key) stay open under 'invalid'.
     * Completing a recovery needs 'verified'.
     */
    usableBackupKey: computed(() => {
      const t = store.backupKeyTrust();
      return t === 'verified' || t === 'unsigned' ? store.backupKey() : undefined;
    }),
    /** admins see «Backup-Schlüssel noch nicht bestätigt» until the dealer re-signs (§15.1) */
    backupUnconfirmed: computed(() => store.backupKeyTrust() === 'unsigned' && !!store.backupKey() && hasRole('admin', store.appStore.currentUser())),
    /**
     * The re-sign is offered only for a key without any signature (the rules allow it only then). A signed key whose
     * dealer replaced their keys is 'invalid', not 'unsigned'; the trustee-change ceremony renews it.
     */
    canResignBackupKey: computed(() => {
      const b = store.backupKey();
      return !!b && !b.dealerSignature && store.backupKeyTrust() === 'unsigned' && hasRole('admin', store.appStore.currentUser());
    }),
    /** the backup key does not verify: «Backup-Schlüssel ungültig» (nothing is wrapped to it; the trustee-change ceremony repairs it, support removal is the last resort) */
    backupInvalid: computed(() => store.backupKeyTrust() === 'invalid'),
    /** the open, unexpired trustee change of the tenant, if any (§15.2: at most one at a time) */
    openTrusteeChange: computed(() => {
      const now = getTodayStr(DateFormat.StoreDateTime);
      return store.trusteeChanges().find((c) => trusteeChangeIsOpen(c, now));
    }),
    /**
     * «Treuhänder-Wechsel abschliessen» (§15.2): my open change for the current backup key that has its `threshold - 1`
     * approvals of other current trustees. Shown after the unlock; the device rebuilds the old key on completion.
     */
    trusteeChangeToComplete: computed(() => {
      const me = store.appStore.currentUser()?.personKey ?? '';
      const b = store.backupKey();
      const now = getTodayStr(DateFormat.StoreDateTime);
      if (!me || !b) return undefined;
      return store.trusteeChanges().find((c) => c.proposedBy === me && trusteeChangeIsOpen(c, now) && c.oldBackupKeyId === b.backupKeyId
        && approversOf(c.approvals, me, b.trusteePersonKeys ?? []).length >= b.threshold - 1);
    }),
    /** an admin who is a current trustee may propose a new list while no change is open (the flow checks again) */
    canProposeTrusteeChange: computed(() => {
      const me = store.appStore.currentUser()?.personKey ?? '';
      const now = getTodayStr(DateFormat.StoreDateTime);
      return !!me && !!store.backupKey()?.trusteePersonKeys.includes(me) && hasRole('admin', store.appStore.currentUser())
        && !store.trusteeChanges().some((c) => trusteeChangeIsOpen(c, now));
    }),
    /** the friendly text of lastError, in the user's language ('' when there is none) */
    lastErrorText: computed(() => {
      const e = store.lastError();
      return e ? fill(store.i18n[VAULT_ERROR_I18N[e]](), { name: store.lastErrorName() ?? '' }) : '';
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
    /**
     * §15.4 «Passwörter ändern, die X kannte»: built from `vault.leavers` and the entries' epoch and last edit, so it
     * survives a reload and every member sees it until one of them dismisses it. A leaver without entries is left out.
     */
    leaverHints: computed(() => {
      const me = store.appStore.currentUser()?.personKey;
      const meta = Object.entries(store.itemMeta());
      const out: Record<string, VaultLeaverHintView> = {};
      for (const v of store.vaults()) {
        const leavers = (v.leavers ?? []).filter((l) => l.personKey !== me);
        if (!leavers.length) continue;
        const items = meta.filter(([, m]) => m.vaultKey === v.okey).map(([okey, m]) => ({ okey, keyEpoch: m.keyEpoch, updatedAt: m.updatedAt }));
        const byPerson = leaverHintItems(leavers, items);
        const view = leavers.filter((l) => byPerson[l.personKey]).map((l) => {
          const p = store.appStore.getPerson(l.personKey);
          return { personKey: l.personKey, name: p ? `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() : '', itemKeys: byPerson[l.personKey] };
        });
        if (view.length) out[v.okey] = view;
      }
      return out;
    }),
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
    /** R25(2): «Wiederherstellung läuft» for every vault of mine with an open recovery request */
    recoveryBanners: computed(() => {
      const name = (k: string) => {
        const p = store.appStore.getPerson(k);
        return (p ? `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() : '') || k;
      };
      const recoveries = store.recoveries();
      return store.vaults().flatMap((v) => (recoveries[v.okey] ?? []).map((r) => ({
        vaultKey: v.okey,
        requestKey: r.okey,
        vaultName: v.name,
        text: fill(store.i18n.recovery_banner(), { requester: name(r.requestedBy), target: name(r.targetPersonKey) }),
      })));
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
      sealedChains: new Map(),
      reencrypting: new Set(),
      reencryptSettled: new Set(),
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
      shareGranters: new Map(),
      pendingLoadedFor: new Map(),
      rotating: new Set(),
      handoverTried: new Set(),
      confirming: new Set(),
      recoverySubs: new Map(),
      trusteeSub: undefined,
      changeSub: undefined,
      recoveryShareTried: new Set(),
      recoveryTried: new Set(),
      myApprovals: new Set(),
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
      s.vaultKeys.forEach(zeroHeld);
      s.vaultKeys.clear();
      s.sealedChains.clear();
      s.reencrypting.clear();
      s.reencryptSettled.clear();
      s.opening.clear();
      s.auk?.fill(0);
      s.auk = undefined;
      s.keyset = undefined;
      s.lastDocs.clear();
      s.decrypted.clear();
      s.rereads.clear();
      s.shareGranters.clear();
      s.pendingLoadedFor.clear();
      s.rotating.clear();
      s.handoverTried.clear();
      s.confirming.clear();
      s.recoverySubs.forEach((sub) => sub.unsubscribe());
      s.recoverySubs.clear();
      s.trusteeSub?.unsubscribe();
      s.trusteeSub = undefined;
      s.changeSub?.unsubscribe();
      s.changeSub = undefined;
      s.recoveryShareTried.clear();
      s.recoveryTried.clear();
      s.myApprovals.clear();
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
        pending: {},
        rotation: {},
              recoveries: {},
        trusteeRecoveries: [],
        newKeyRequests: {},
        tenantVaults: [],
        trusteeChanges: [],
        refusedApprovals: {},
        renewingRecovery: undefined,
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

    /** The key an item of `epoch` decrypts with: my key at its epoch, else the chain's (§15.6); undefined = none held. */
    const keyFor = (key: HeldVaultKey, epoch: number): Uint8Array | undefined => (epoch === key.epoch ? key.key : epoch < key.epoch ? key.previous.get(epoch) : undefined);

    /**
     * An item of my key's epoch, or of an older one whose key my share's chain holds (§15.6), decrypts; only a NEWER
     * epoch is 'stale' (my key is outdated, re-read); an older epoch without its chain key is 'broken'.
     */
    async function decryptOne(vaultKey: string, doc: VaultItemDoc, key: HeldVaultKey, gen: number): Promise<VaultItemValue> {
      if (doc.keyEpoch > key.epoch) return 'stale';
      const k = keyFor(key, doc.keyEpoch);
      if (!k) return 'broken';
      const cached = s.decrypted.get(doc.okey);
      if (cached && cached.ct === doc.ciphertext && cached.iv === doc.iv && cached.epoch === doc.keyEpoch) return cached.value;
      let value: VaultItemValue;
      try {
        value = await decryptItem(k, doc, { tenantId: s.tenantId, vaultDocKey: vaultKey, itemKey: doc.okey, keyEpoch: doc.keyEpoch });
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
      // a newer epoch, or an older one my chain cannot open (perhaps a cached pre-rotation copy): re-read once
      for (const d of docs) if (values.get(d.okey) === 'stale' || !keyFor(key, d.keyEpoch)) void reread(vaultKey, d, gen);
    }

    /**
     * An item at a newer epoch than the vault key, or an older one without its chain key (Review Focus 3): the
     * offline cache may hold the copy from before a rotation. Re-read it once from the server; if it is newer than our key, the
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
      if (fresh.keyEpoch <= key.epoch) {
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
      let previous = new Map<number, Uint8Array>();
      let sealedChain: VaultPreviousKey[] | undefined;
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
          // C1: a share counts only from someone who may grant it — me, a member, the outgoing holder of a
          // handover, the creator of epoch 1 while nobody left (R37), or a trustee (recovery). While the vault awaits
          // its rotation, a share at the current epoch from a leaver counts too (R36: the successor of an ended
          // handover must open it to rotate; the rules let only confirmed members write shares). Else: broken.
          const who = { granter: share.grantedBy, me: s.personKey, vault, shareEpoch: share.keyEpoch };
          let trustees: string[] = [];
          if (shareGranterNeedsTrustees(who)) {
            try {
              // the stored trustees (also under 'invalid'): a share a recovery wrote is granted by a trustee, and
              // recovery stays open under 'invalid' (§15.1 ruling) — only wrapping to the key's public key is blocked
              trustees = (await readUsableBackupKey(s.tenantId)).backup?.trusteePersonKeys ?? [];
            } catch {
              throw new VaultRefusal('offline');
            }
          }
          if (!shareGranterAllowed({ ...who, trustees })) throw new VaultRefusal('broken');
          if (granter && s.keyset && gen === s.generation) {
            // I1 (R28 for member shares): a granter who replaced their keys after the vault was created can no
            // longer have signed with the key we read now; such a share counts when its key opens an item at
            // this epoch (a failed read or an empty vault confirms nothing).
            const confirmUnsigned = keysReplacedSince(granter, vault.createdAt)
              ? async (k: Uint8Array) => {
                  const items = await store.vaultService.itemsStrict(vk).catch(() => []);
                  return vaultKeyConfirmedByItems(k, items, { tenantId: s.tenantId, vaultDocKey: vk, keyEpoch: vault.keyEpoch });
                }
              : undefined;
            key = await openShare({
              share, me: s.keyset, myPersonKey: s.personKey, granterSigningKey: granter.signingPublicKey,
              tenantId: s.tenantId, vaultDocKey: vk, expectedEpoch: vault.keyEpoch, confirmUnsigned,
            });
            // §15.6: the keys of earlier epochs, for the items not re-encrypted yet (a damaged entry is skipped)
            previous = await openPreviousKeys({ vaultKey: key, keyEpoch: vault.keyEpoch, chain: share.previousKeys, tenantId: s.tenantId, vaultDocKey: vk });
            sealedChain = share.previousKeys?.length ? share.previousKeys : undefined;
            access = 'ok';
            s.shareGranters.set(vk, share.grantedBy);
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
        previous.forEach((p) => p.fill(0));
        return;
      }
      if (key) {
        zeroHeld(s.vaultKeys.get(vk));
        s.vaultKeys.set(vk, { key, epoch: vault.keyEpoch, previous });
        if (sealedChain) s.sealedChains.set(vk, sealedChain);
        else s.sealedChains.delete(vk);
      } else {
        previous.forEach((p) => p.fill(0));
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
    /** vault doc keys this device wrote whose share writes then failed (ids only, no secret) */
    const ownFailedVaults = new Set<string>();

    function onVaults(vaults: VaultModel[], gen: number): void {
      if (gen !== s.generation) return;
      const keys = new Set(vaults.map((v) => v.okey));
      // a vault I am no longer a member of: forget its key and items
      for (const vk of [...s.itemSubs.keys(), ...s.vaultKeys.keys()]) {
        if (keys.has(vk)) continue;
        s.itemSubs.get(vk)?.unsubscribe();
        s.itemSubs.delete(vk);
        zeroHeld(s.vaultKeys.get(vk));
        s.vaultKeys.delete(vk);
        s.sealedChains.delete(vk);
        s.lastDocs.delete(vk);
        applyItems(vk, new Map(), {});
      }
      for (const [vk, sub] of [...s.recoverySubs]) {
        if (keys.has(vk)) continue;
        sub.unsubscribe();
        s.recoverySubs.delete(vk);
      }
      const access = Object.fromEntries(Object.entries(store.vaultAccess()).filter(([k]) => keys.has(k)));
      patchState(store, { vaults, vaultsLoaded: true, vaultAccess: access });
      for (const v of vaults) void openVault(v, gen).then(() => afterOpen(v.okey, gen)).catch(() => undefined);
      for (const v of vaults) if (v.ownerKind === 'responsibility') void loadOwnerName(v.ownerKey);
      for (const v of vaults) watchRecoveries(v.okey, gen);
    }

    /** The open recovery requests of a vault I am a member of (R25(2): «Wiederherstellung läuft»). */
    function watchRecoveries(vaultKey: string, gen: number): void {
      if (s.recoverySubs.has(vaultKey)) return;
      s.recoverySubs.set(vaultKey, store.vaultService.vaultRecoveries(vaultKey, s.tenantId).subscribe((rs) => {
        if (gen !== s.generation) return;
        const now = getTodayStr(DateFormat.StoreDateTime);
        const recoveries = { ...store.recoveries(), [vaultKey]: rs.filter((r) => recoveryIsOpen(r, now)) };
        patchState(store, { recoveries });
      }));
    }

    /** the office name of an office vault, for the item detail (§10.2) */
    async function loadOwnerName(responsibilityKey: string): Promise<void> {
      if (!responsibilityKey || ownerNameRequests.has(responsibilityKey)) return;
      ownerNameRequests.add(responsibilityKey);
      const name = await store.vaultService.readResponsibilityName(responsibilityKey);
      if (name) patchState(store, { ownerNames: { ...store.ownerNames(), [responsibilityKey]: name } });
      else ownerNameRequests.delete(responsibilityKey); // try again with the next vault snapshot
    }

    function enterUnlocked(keyset: UnlockedKeyset, auk: Uint8Array, personKey: string, tenantId: string, keys?: UserKeysModel): void {
      lock(); // drops anything left from a previous session
      s.keyset = keyset;
      s.auk = auk;
      s.personKey = personKey;
      s.tenantId = tenantId;
      const gen = s.generation;
      patchState(store, { status: 'unlocked', lastError: undefined, accountAutoLockMinutes: keys?.autoLockMinutes });
      startAutoLock();
      s.vaultsSub = store.vaultService.listMyVaults(personKey).subscribe((vs) => onVaults(vs, gen));
      void watchTrusteeChanges(gen);
      void resumeRecoveries();
      void migrateAutoLock(gen, personKey, keys);
    }

    /**
     * §15.6: the old per-device auto-lock key is read once after the unlock; when the account has no value yet it
     * becomes the account's, and the old key is removed either way. Quiet: a failed write changes nothing else.
     */
    async function migrateAutoLock(gen: number, personKey: string, keys: UserKeysModel | undefined): Promise<void> {
      if (typeof localStorage === 'undefined') return;
      let old: string | null;
      try {
        old = localStorage.getItem(vaultAutoLockStorageKey(personKey));
        if (old === null) return;
        localStorage.removeItem(vaultAutoLockStorageKey(personKey));
      } catch {
        return;
      }
      const minutes = clampAutoLockMinutes(Number(old));
      if (!keys || keys.autoLockMinutes !== undefined || !Number(old)) return;
      try {
        await store.userKeysService.setAutoLockMinutes(personKey, minutes);
      } catch {
        return;
      }
      if (gen !== s.generation) return;
      patchState(store, { accountAutoLockMinutes: minutes });
      startAutoLock();
    }

    /**
     * After the unlock (§15.2): a current trustee watches the tenant's trustee changes — the proposer of a done-able
     * change then sees «Treuhänder-Wechsel abschliessen». Quiet: a failed read decides nothing and shows nothing.
     */
    async function watchTrusteeChanges(gen: number): Promise<void> {
      if (s.changeSub) return;
      let backup: VaultBackupKeyModel | undefined;
      try {
        backup = (await readUsableBackupKey(s.tenantId)).backup;
      } catch {
        return;
      }
      if (gen !== s.generation) return;
      subscribeTrusteeChanges(backup, gen);
    }

    /** Subscribes the live trustee changes once, for a current trustee only (the list query is denied to anyone else). */
    function subscribeTrusteeChanges(backup: VaultBackupKeyModel | undefined, gen: number): void {
      if (s.changeSub || gen !== s.generation || !backup?.trusteePersonKeys?.includes(s.personKey)) return;
      s.changeSub = store.vaultService.trusteeChanges(s.tenantId).subscribe((cs) => {
        if (gen !== s.generation) return;
        patchState(store, { trusteeChanges: [...cs].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')) });
      });
    }

    // ---------- unlock ----------

    /** Thrown when a lock or another person's sign-in overtook a running unlock / setup. */
    const Superseded = VaultSuperseded;

    /**
     * Reads the person's keys strictly; a denied read becomes the refusal 'unavailable' (an impersonated
     * session, §11: the rules deny it on purpose), any other read error 'offline'.
     */
    async function readMine(personKey: string): Promise<UserKeysModel | undefined> {
      try {
        return await store.userKeysService.mine(personKey);
      } catch (e) {
        throw new VaultRefusal(isDenied(e) ? 'unavailable' : 'offline');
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
        enterUnlocked(keyset, auk, personKey, tenantId, keys);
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
     * «Tresor-Passwort ändern» (§5.2, §10.1): wraps the account key for the new password (Argon2id, like the
     * setup) and replaces the `password` wrap — from then on only the new password unlocks with a password.
     * The recovery kit, the passkeys and every share stay as they are.
     */
    async function changePassword(password: string): Promise<boolean> {
      if (store.status() !== 'unlocked' || !s.auk) {
        patchState(store, { lastError: 'notUnlocked' });
        return false;
      }
      const gen = s.generation;
      const personKey = s.personKey;
      patchState(store, { isBusy: true, lastError: undefined });
      try {
        const w = await wrapAukWithPassword(s.auk, password);
        if (gen !== s.generation) throw new VaultRefusal('notUnlocked');
        await store.userKeysService.addWrap(personKey, PASSWORD_WRAP, w);
        return true;
      } catch (e) {
        patchState(store, { lastError: errorKind(e) });
        return false;
      } finally {
        if (gen === s.generation) patchState(store, { isBusy: false });
      }
    }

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
     * exist and it is still at epoch 1 (so it holds no item: items need a confirmed member). The age check is skipped for a vault whose
     * creation failed on this very device (`ownFailed`): no other attempt can be running for it. Any read error refuses with 'offline' — a
     * cached or failed read must never let a healthy vault's share be overwritten.
     * @returns the fresh vault doc
     */
    async function checkUnfinished(v: VaultModel, me: string, ownFailed: boolean): Promise<VaultModel> {
      const created = parseDate(v.createdAt, DateFormat.StoreDateTime, false);
      if (!ownFailed && (!created || Date.now() - created.getTime() < VAULT_UNFINISHED_AFTER_MS)) throw new VaultRefusal('vaultInSetup');
      let share: VaultShareModel | null;
      let fresh: VaultModel | null;
      try {
        [share, fresh] = await Promise.all([
          store.vaultService.myShareStrict(v.okey, me),
          store.vaultService.readVault(v.okey),
        ]);
      } catch {
        throw new VaultRefusal('offline');
      }
      // no item check: items need a confirmed member (C1), and without my share the only member has none —
      // the items read would be denied, and no item can exist
      // the recovery flag closes the rules' creator path: it is set only once every share is in (I2)
      if (share || !fresh || fresh.keyEpoch !== 1 || fresh.hasRecoveryShare) throw new VaultRefusal('vaultExists');
      return fresh;
    }

    /**
     * I2: the same for an office vault whose first share writes failed. Only its creator finishes it, and only
     * while it is at epoch 1 without the recovery flag (the rules' creator path) and NO member holds a share
     * (so no item can exist: items need a confirmed member). The members are asked through `pendingMembers`
     * (the creator may ask while the vault is unfinished). Any read error refuses with 'offline'.
     */
    async function checkUnfinishedOffice(v: VaultModel, me: string, ownFailed: boolean): Promise<VaultModel> {
      const created = parseDate(v.createdAt, DateFormat.StoreDateTime, false);
      if (!ownFailed && (!created || Date.now() - created.getTime() < VAULT_UNFINISHED_AFTER_MS)) throw new VaultRefusal('vaultInSetup');
      let fresh: VaultModel | null;
      let pending: { personKey: string; lastShareAt: string }[];
      try {
        [fresh, pending] = await Promise.all([store.vaultService.readVault(v.okey), store.vaultService.pendingMembers(v.okey)]);
      } catch {
        throw new VaultRefusal('offline');
      }
      if (!fresh || fresh.createdBy !== me || fresh.keyEpoch !== 1 || fresh.hasRecoveryShare) throw new VaultRefusal('officeVaultExists');
      const members = [...new Set(fresh.memberPersonKeys ?? [])];
      const without = new Set(pending.filter((p) => p.lastShareAt === '').map((p) => p.personKey));
      if (!members.every((k) => without.has(k))) throw new VaultRefusal('officeVaultExists');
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
    /** After a denied create: whether someone else's office vault now holds that id (unreadable = not mine). */
    async function officeVaultTaken(officeKey: string, me: string): Promise<boolean> {
      try {
        const v = await store.vaultService.readVault(officeKey);
        return !!v && v.createdBy !== me;
      } catch (e) {
        return isDenied(e);
      }
    }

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
      // fixed ids (R32, I3): office_<responsibilityKey> and person_<personKey> — a second create is denied by the rules
      const docKey = isPersonal ? personalVaultKey(me) : officeVaultKey(n.ownerKey);
      if (!docKey) {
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
        if (!existing) {
          // not in my list: read the fixed id. The read rule lets a missing doc through and an existing one only
          // for its members, trustees and its creator while unfinished — so «denied» means «exists, not mine».
          try {
            existing = (await store.vaultService.readVault(docKey)) ?? undefined;
          } catch (e) {
            throw new VaultRefusal(isDenied(e) ? (isPersonal ? 'vaultExists' : 'officeVaultExists') : 'offline');
          }
        }
        // A vault whose first share writes failed is finished in place with a fresh key (the rules deny deleting
        // it) — only after strict server checks (checkUnfinished / checkUnfinishedOffice, I2).
        const ownFailed = !!existing && ownFailedVaults.has(existing.okey);
        const candidate = !existing || existing.keyEpoch !== 1 ? undefined
          : isPersonal ? (ownFailed || store.vaultAccess()[existing.okey] === 'pending' ? existing : undefined)
          : existing.createdBy === me && !existing.hasRecoveryShare ? existing : undefined;
        if (existing && !candidate) throw new VaultRefusal(isPersonal ? 'vaultExists' : 'officeVaultExists');
        const redo = !candidate ? undefined
          : isPersonal ? await checkUnfinished(candidate, me, ownFailed) : await checkUnfinishedOffice(candidate, me, ownFailed);
        if (gen !== s.generation) return undefined;
        let checked: CheckedBackupKey;
        let keys: Record<string, UserKeysModel>;
        try {
          [checked, keys] = await Promise.all([
            readUsableBackupKey(tenantId),
            store.userKeysService.of(recipients.filter((k) => k !== me)),
          ]);
        } catch {
          throw new VaultRefusal('offline');
        }
        // §15.1: a backup key that does not verify counts as none — nothing is wrapped to it
        const backup = wrapTarget(checked);
        // an admin who is no holder may create an office vault only once the backup key exists (§6.5)
        if (!isPersonal && !creatorIsMember && !backup) throw new VaultRefusal(checked.trust === 'invalid' ? 'backupInvalid' : 'noBackupKey');
        if (gen !== s.generation) return undefined;
        const vaultDocKey = redo?.okey ?? docKey;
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
          try {
            await store.vaultService.completeVault(redo, shares, redo.hasRecoveryShare);
          } catch (e) {
            ownFailedVaults.add(redo.okey);
            throw e;
          }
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
            ownFailedVaults.add(vaultDocKey);
            // the doc was created meanwhile by someone else: the set became an update, which the rules deny
            if (isDenied(e) && (await officeVaultTaken(vaultDocKey, me))) throw new VaultRefusal(isPersonal ? 'vaultExists' : 'officeVaultExists');
            throw e;
          }
        }
        // the vault snapshot may have arrived before my share was written: open it again now
        const created = store.vaults().find((v) => v.okey === key);
        if (created && gen === s.generation && store.vaultAccess()[key] !== 'ok') void openVault(created, gen);
        ownFailedVaults.delete(key);
        return key;
      } catch (e) {
        patchState(store, { lastError: errorKind(e) });
        return undefined;
      } finally {
        vaultKey.fill(0);
        if (gen === s.generation) patchState(store, { isBusy: false });
      }
    }

    // ---------- pending members, confirm, handover (§6.2, §6.4) ----------

    function personName(personKey: string): string {
      const p = store.appStore.getPerson(personKey);
      const name = p ? `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() : '';
      return name || personKey;
    }

    const freshVault = (vaultKey: string) => store.vaults().find((v) => v.okey === vaultKey);

    /** I6: marks the requests whose requester has new keys (red in the trustee list); a failed read marks nothing. */
    async function markNewKeyRequests(rs: VaultRecoveryDoc[], gen: number): Promise<void> {
      const requesters = [...new Set(rs.map((r) => r.requestedBy).filter(Boolean))];
      if (requesters.length === 0) {
        patchState(store, { newKeyRequests: {} });
        return;
      }
      let keys: Record<string, UserKeysModel>;
      try {
        keys = await store.userKeysService.of(requesters);
      } catch {
        return;
      }
      if (gen !== s.generation) return;
      const today = getTodayStr(DateFormat.StoreDate);
      patchState(store, { newKeyRequests: Object.fromEntries(rs.map((r) => [r.okey, recoveryRequesterNewKeys(keys[r.requestedBy], r.createdAt, today)])) });
    }

    function setPending(vaultKey: string, list: VaultPendingView[]): void {
      patchState(store, { pending: { ...store.pending(), [vaultKey]: list } });
    }

    /**
     * Loads the members of a vault I can open who are waiting for access (R25), through the callable op
     * `pendingMembers` (members cannot read each other's shares). Once per keyEpoch and member list unless
     * `force`; a failed read leaves the list as it was and is retried with the next snapshot.
     */
    async function loadPending(vault: VaultModel, gen: number, force = false): Promise<void> {
      const vk = vault.okey;
      const tag = `${vault.keyEpoch}|${[...(vault.memberPersonKeys ?? [])].sort().join(',')}`;
      if (!force && s.pendingLoadedFor.get(vk) === tag) return;
      s.pendingLoadedFor.set(vk, tag);
      const me = s.personKey;
      if (!(vault.memberPersonKeys ?? []).some((k) => k !== me)) {
        setPending(vk, []);
        return;
      }
      let list: Awaited<ReturnType<VaultService['pendingMembers']>>;
      let keys: Record<string, UserKeysModel>;
      try {
        list = (await store.vaultService.pendingMembers(vk)).filter((p) => p.personKey !== me);
        keys = list.length ? await store.userKeysService.of(list.map((p) => p.personKey)) : {};
      } catch {
        if (gen === s.generation && s.pendingLoadedFor.get(vk) === tag) s.pendingLoadedFor.delete(vk);
        return;
      }
      if (gen !== s.generation) return;
      const today = getTodayStr(DateFormat.StoreDate);
      setPending(vk, list.map((p) => ({
        personKey: p.personKey,
        name: personName(p.personKey),
        hasKeys: !!keys[p.personKey],
        needsFingerprint: keys[p.personKey] ? confirmNeedsFingerprint(keys[p.personKey], p.lastShareAt || undefined, today) : false,
        lastShareAt: p.lastShareAt,
      })));
    }

    /**
     * Ends an open handover window with the callable op `endHandover` (rules forbid clients writing
     * handoverFrom/handoverUntil/memberPersonKeys). Called by the successor's client after its unlock:
     * only when I am not the outgoing holder, I am the office's responsible holder now, and my share at
     * the current epoch was granted by someone else — i.e. a member confirmed me. A delegate never ends
     * the window on their own, so the outgoing holder keeps access until the successor is in. Tried once
     * per session and window; the op re-checks every condition (R23).
     */
    async function finishHandover(vault: VaultModel, gen: number): Promise<void> {
      const vk = vault.okey;
      const me = s.personKey;
      if (!vault.handoverFrom || vault.handoverFrom === me || vault.ownerKind !== 'responsibility') return;
      const tag = `${vk}|${vault.handoverFrom}`;
      const granter = s.shareGranters.get(vk);
      if (s.handoverTried.has(tag) || !granter || granter === me) return;
      s.handoverTried.add(tag);
      const holder = await store.vaultService.readResponsibleHolder(vault.ownerKey);
      if (gen !== s.generation || holder !== me) return;
      await store.vaultService.endHandover(vk).catch(() => undefined); // retried after the next unlock
    }

    /**
     * After a vault opened (or its snapshot changed): rotation, re-encryption (§15.6, on its own: never awaited, so
     * nothing below waits for it), pending list, handover — for a vault I can open only.
     */
    async function afterOpen(vaultKey: string, gen: number): Promise<void> {
      const v = freshVault(vaultKey);
      if (gen !== s.generation || !v || store.vaultAccess()[vaultKey] !== 'ok') return;
      if (v.needsRotation) await rotateIfNeeded(vaultKey);
      if (gen !== s.generation) return;
      void reencryptIfNeeded(vaultKey);
      const latest = freshVault(vaultKey);
      if (gen !== s.generation || !latest || store.vaultAccess()[vaultKey] !== 'ok') return;
      await loadPending(latest, gen);
      if (gen !== s.generation) return;
      await finishHandover(latest, gen);
      if (gen !== s.generation) return;
      const now = freshVault(vaultKey);
      if (now && !now.hasRecoveryShare) await addRecoveryShareFor(now, gen);
    }

    // ---------- backup key, recovery, trustees (§7) ----------

    /**
     * A vault I can open that has no recovery share yet (created before the backup key existed): seal its
     * key to the tenant's backup key and write `_recovery` + `hasRecoveryShare` in one transaction (§7.1).
     * Never while a rotation is due or running; once per vault and epoch per session; failures stay quiet
     * (retried after the next unlock).
     * @returns true when this call wrote the share
     */
    async function addRecoveryShareFor(vault: VaultModel, gen: number): Promise<boolean> {
      const vk = vault.okey;
      const keyset = s.keyset;
      const have = s.vaultKeys.get(vk);
      if (vault.hasRecoveryShare || vault.needsRotation || s.rotating.has(vk) || !keyset || have?.epoch !== vault.keyEpoch) return false;
      const tag = `${vk}|${vault.keyEpoch}`;
      if (s.recoveryShareTried.has(tag)) return false;
      s.recoveryShareTried.add(tag);
      try {
        const backup = wrapTarget(await readUsableBackupKey(s.tenantId)); // §15.1: never to an invalid key
        const key = s.vaultKeys.get(vk);
        if (gen !== s.generation || !backup || !key || key.epoch !== vault.keyEpoch || s.rotating.has(vk)) return false;
        const share = await grantRecoveryShare({
          vaultKey: key.key, granter: keyset, granterPersonKey: s.personKey, tenantId: s.tenantId, vaultDocKey: vk,
          keyEpoch: key.epoch, backupPublicKey: backup.publicKey, backupKeyId: backup.backupKeyId,
          previousKeys: s.sealedChains.get(vk), // §15.6: older items stay recoverable while they wait for re-encryption
        });
        if (gen !== s.generation) return false;
        return await store.vaultService.addRecoveryShare(vk, share);
      } catch {
        return false;
      }
    }

    /** What the backup / recovery flows need from the unlocked store; `check` throws when a lock overtook them. */
    function backupContext(gen: number): VaultBackupContext {
      const keyset = s.keyset;
      const personKey = s.personKey;
      if (store.status() !== 'unlocked' || !keyset || !personKey) throw new VaultRefusal('notUnlocked');
      return {
        vaultService: store.vaultService,
        userKeysService: store.userKeysService,
        keyset,
        me: personKey,
        tenantId: s.tenantId,
        now: () => getTodayStr(DateFormat.StoreDateTime),
        check: () => {
          if (gen !== s.generation || context().personKey !== personKey) throw new Superseded();
        },
        isAdmin: hasRole('admin', store.appStore.currentUser()),
      };
    }

    /**
     * Runs one backup / recovery flow: refused quietly while another runs (isBusy is set before the first
     * await), errors land in lastError, a toast says when it worked. Any backup private key the flow rebuilt
     * lives only inside it (vault-backup.ts) — nothing of it reaches this store.
     */
    async function runBackupFlow<T>(fn: (ctx: VaultBackupContext) => Promise<T>, doneText?: () => string): Promise<T | undefined> {
      if (store.isBusy()) return undefined;
      const gen = s.generation;
      let ctx: VaultBackupContext;
      try {
        ctx = backupContext(gen);
      } catch (e) {
        patchState(store, { lastError: errorKind(e) });
        return undefined;
      }
      patchState(store, { isBusy: true, lastError: undefined, lastErrorName: undefined });
      try {
        const r = await fn(ctx);
        if (doneText && gen === s.generation) {
          const toast = await store.toastController.create({ message: doneText(), duration: 3000, position: 'bottom' });
          await toast.present();
        }
        return r;
      } catch (e) {
        if (!(e instanceof Superseded) && gen === s.generation) patchState(store, { lastError: errorKind(e), lastErrorName: refusalName(e) });
        return undefined;
      } finally {
        if (gen === s.generation) patchState(store, { isBusy: false });
      }
    }

    /** The name a refusal blames (§15.3): a vault's name as it is, a trustee's personKey as their name. */
    function refusalName(e: unknown): string | undefined {
      if (!(e instanceof VaultRefusal) || !e.subject) return undefined;
      return e.kind === 'blockedTrustee' ? personName(e.subject) : e.subject;
    }

    /** F12: whether this device already learned that the backup key of my request was renewed meanwhile. */
    function isBackupRenewed(requestKey: string): boolean {
      try {
        return typeof localStorage !== 'undefined' && localStorage.getItem(vaultBackupRenewedStorageKey(requestKey)) !== null;
      } catch {
        return false;
      }
    }

    /** F12: remembers a renewed backup key for this request on this device (a date only) — never completed again. */
    function markBackupRenewed(requestKey: string): void {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(vaultBackupRenewedStorageKey(requestKey), getTodayStr(DateFormat.StoreDateTime));
      } catch {
        // storage full or blocked: the request is still shown as renewed for this session
      }
      patchState(store, { renewedRecoveries: { ...store.renewedRecoveries(), [requestKey]: true } });
    }

    /**
     * The requester completes a request with enough server-checked approvals (§7.2 step 4, §15.3): the backup key is
     * rebuilt in memory, the target gets one share and the backup key is renewed for the same trustees, all in one op
     * (see completeRecoveryRequest). A failure leaves the request open. 'backupRenewed' (F12) is remembered for the
     * request on this device and shown once; the request is never completed again.
     */
    async function completeRecovery(requestKey: string): Promise<boolean> {
      if (store.isBusy()) return false;
      patchState(store, { renewingRecovery: requestKey });
      const r = await runBackupFlow(async (ctx) => {
        try {
          await completeRecoveryRequest(ctx, requestKey);
        } catch (e) {
          if (e instanceof VaultRefusal && e.kind === 'backupRenewed') markBackupRenewed(requestKey);
          throw e;
        }
        return true;
      }, () => store.i18n.recovery_completeDone());
      if (store.renewingRecovery() === requestKey) patchState(store, { renewingRecovery: undefined });
      if (r === true) await loadBackupKey();
      return r === true;
    }

    /**
     * After the unlock (§15.3): every open, unexpired request of mine with enough server-checked approvals and no
     * 'backupRenewed' mark is completed — once per session, so a failed renewal is retried on the next unlock and
     * never loops. A failed read decides nothing and shows nothing. While the backup key is not 'verified' nothing is
     * tried and nothing is marked: the requests resume once a re-sign or a trustee change verified it. A completion
     * that fails shows its error like the «Abschliessen» button (e.g. 'blockedVault' names the vault to fix).
     */
    async function resumeRecoveries(): Promise<void> {
      const gen = s.generation;
      if (store.status() !== 'unlocked') return;
      const me = s.personKey;
      let backup: VaultBackupKeyModel | undefined;
      let requests: VaultRecoveryDoc[];
      try {
        // completion needs a 'verified' key (its trustees and threshold are dealt again): wait quietly, mark nothing
        const checked = await readUsableBackupKey(s.tenantId);
        backup = checked.backup;
        if (gen !== s.generation || checked.trust !== 'verified' || !backup?.trusteePersonKeys?.includes(me)) return;
        requests = await firstValueFrom(store.vaultService.tenantRecoveries(s.tenantId));
      } catch {
        return;
      }
      if (gen !== s.generation) return;
      const trustees = backup.trusteePersonKeys;
      const now = getTodayStr(DateFormat.StoreDateTime);
      const due = requests.filter((r) => r.requestedBy === me && recoveryIsOpen(r, now)
        // the same count as completeRecoveryRequest: my own approval never counts
        && checkedRecoveryApprovers(r, trustees).filter((k) => k !== me).length >= backup.threshold - 1);
      for (const r of due) {
        if (gen !== s.generation) return;
        if (isBackupRenewed(r.okey)) {
          patchState(store, { renewedRecoveries: { ...store.renewedRecoveries(), [r.okey]: true } });
          continue;
        }
        // another flow running: not tried yet, the next unlock (or «Abschliessen») does it
        if (s.recoveryTried.has(r.okey) || store.isBusy()) continue;
        s.recoveryTried.add(r.okey);
        await completeRecovery(r.okey);
      }
    }

    /** §15.5: my approvals of this session that the trigger removed again (another code, tick missing). */
    function noteRefusedApprovals(rs: VaultRecoveryDoc[]): void {
      const refused = { ...store.refusedApprovals() };
      for (const r of rs) {
        if (!s.myApprovals.has(r.okey)) continue;
        if ((r.approvals ?? []).some((a) => a.trusteePersonKey === s.personKey)) delete refused[r.okey];
        else refused[r.okey] = true;
      }
      const renewed = Object.fromEntries(rs.filter((r) => r.requestedBy === s.personKey && isBackupRenewed(r.okey)).map((r) => [r.okey, true]));
      patchState(store, { refusedApprovals: refused, renewedRecoveries: { ...store.renewedRecoveries(), ...renewed } });
    }

    /** Remembers my approval of a request for this session (see noteRefusedApprovals). */
    function noteApproved(requestKey: string): void {
      s.myApprovals.add(requestKey);
      const refused = { ...store.refusedApprovals() };
      delete refused[requestKey];
      patchState(store, { refusedApprovals: refused });
    }

    /**
     * Reads the tenant's backup key strictly and checks its dealer signature (§15.1, checkBackupKey); the result
     * goes into the state. `usable` is what may be wrapped to. Any failed read rejects (callers: 'offline').
     */
    async function readUsableBackupKey(tenantId: string): Promise<CheckedBackupKey> {
      const checked = await checkBackupKey(store.userKeysService, await store.vaultService.readBackupKey(tenantId));
      if (tenantId === (s.tenantId || store.appStore.tenantId())) {
        patchState(store, { backupKey: checked.backup, backupKeyTrust: checked.trust, backupKeyLoaded: true });
      }
      return checked;
    }

    /** Reads the tenant's backup key (public parts) and its trust into the state; a failed read leaves them as they were. */
    async function loadBackupKey(): Promise<VaultBackupKeyModel | undefined> {
      const tenantId = s.tenantId || store.appStore.tenantId();
      try {
        return (await readUsableBackupKey(tenantId)).backup;
      } catch {
        patchState(store, { lastError: 'offline' });
        return store.backupKey();
      }
    }

    /**
     * Writes one signed share of the current vault key for a pending member (§6.2). Their keys are read
     * strictly; when they are new (confirmNeedsFingerprint) the confirm is refused unless the fingerprint
     * was compared — and when `shownFingerprint` is given (the dialog's), the fresh keys must still have
     * exactly that fingerprint, or the confirm is refused with `conflict` (the keys were replaced while the
     * dialog was open). Confirming the office's new responsible holder while a handover window is open ends
     * the window (endHandover) — unless I am the outgoing holder myself: then the successor's client
     * ends it after their next unlock (finishHandover).
     * @returns true when the share was written
     */
    async function confirmMember(vaultKey: string, personKey: string, fingerprintCompared = false, shownFingerprint?: string): Promise<boolean> {
      const gen = s.generation;
      const keyset = s.keyset;
      const vault = freshVault(vaultKey);
      const me = s.personKey;
      if (store.status() !== 'unlocked' || !keyset || !s.vaultKeys.get(vaultKey) || !vault) {
        patchState(store, { lastError: 'notUnlocked' });
        return false;
      }
      if (!personKey || personKey === me || !(vault.memberPersonKeys ?? []).includes(personKey)) {
        patchState(store, { lastError: 'failed' });
        return false;
      }
      const tag = `${vaultKey}/${personKey}`;
      if (s.confirming.has(tag)) return false;
      s.confirming.add(tag);
      try {
        let keys: Record<string, UserKeysModel>;
        try {
          keys = await store.userKeysService.of([personKey]);
        } catch {
          throw new VaultRefusal('offline');
        }
        if (gen !== s.generation) return false;
        const k = keys[personKey];
        if (!k) throw new VaultRefusal('memberNoKeys');
        const lastShareAt = store.pending()[vaultKey]?.find((p) => p.personKey === personKey)?.lastShareAt || undefined;
        const needs = confirmNeedsFingerprint(k, lastShareAt, getTodayStr(DateFormat.StoreDate));
        if (needs && !fingerprintCompared) throw new VaultRefusal('noFingerprint');
        // what was compared must be what gets the share: refuse keys that changed since the dialog showed them
        if (needs || shownFingerprint !== undefined) {
          const fp = await fingerprint(personKey, k.identityPublicKey, k.signingPublicKey);
          if (gen !== s.generation) return false;
          if (fp !== shownFingerprint) throw new VaultRefusal(shownFingerprint === undefined ? 'noFingerprint' : 'conflict');
        }
        const key = s.vaultKeys.get(vaultKey);
        if (!key) throw new VaultRefusal('notUnlocked');
        // §15.6: while items below the epoch remain, the new member needs my chain to read them
        // my share's chain travels on whenever it has one (§15.6): a cached item list may be empty or stale
        const previousKeys = s.sealedChains.get(vaultKey);
        const share = await grantShare({
          vaultKey: key.key, granter: keyset, granterPersonKey: me, tenantId: s.tenantId, vaultDocKey: vaultKey,
          keyEpoch: key.epoch, recipient: publicKeysOf(k), recipientPersonKey: personKey, previousKeys,
        });
        if (gen !== s.generation) return false;
        await store.vaultService.writeShare(vaultKey, personKey, share);
        if (gen !== s.generation) return true;
        patchState(store, { lastError: undefined, pending: { ...store.pending(), [vaultKey]: (store.pending()[vaultKey] ?? []).filter((p) => p.personKey !== personKey) } });
        const latest = freshVault(vaultKey) ?? vault;
        void loadPending(latest, gen, true);
        if (latest.handoverFrom && latest.handoverFrom !== me && latest.handoverFrom !== personKey && latest.ownerKind === 'responsibility') {
          const holder = await store.vaultService.readResponsibleHolder(latest.ownerKey);
          if (gen === s.generation && holder === personKey) await store.vaultService.endHandover(vaultKey).catch(() => undefined);
        }
        return true;
      } catch (e) {
        if (gen === s.generation) patchState(store, { lastError: errorKind(e) });
        return false;
      } finally {
        s.confirming.delete(tag);
      }
    }

    /** Opens the confirm dialog for a pending member (fingerprint, checkbox) and confirms on role 'confirm'. */
    async function openConfirmMember(vaultKey: string, personKey: string): Promise<boolean> {
      const gen = s.generation;
      if (store.status() !== 'unlocked') return false;
      const view = store.pending()[vaultKey]?.find((p) => p.personKey === personKey);
      const name = view?.name ?? personName(personKey);
      let k: UserKeysModel | undefined;
      try {
        k = (await store.userKeysService.of([personKey]))[personKey];
      } catch {
        patchState(store, { lastError: 'offline' });
        return false;
      }
      const needs = k ? confirmNeedsFingerprint(k, view?.lastShareAt || undefined, getTodayStr(DateFormat.StoreDate)) : false;
      const fp = k ? await fingerprint(personKey, k.identityPublicKey, k.signingPublicKey) : '';
      if (gen !== s.generation) return false;
      const { VaultConfirmModal } = await import('./vault-confirm.modal');
      const r = await presentVaultModal<VaultConfirmFormModel>({
        component: VaultConfirmModal,
        componentProps: { model: newVaultConfirmFormModel(name, !!k, needs, fp) },
      });
      if (r.role !== 'confirm' || !r.data || gen !== s.generation) return false;
      const ok = await confirmMember(vaultKey, personKey, r.data.compared === true, fp);
      if (ok && gen === s.generation) {
        const toast = await store.toastController.create({ message: fill(store.i18n.confirm_done(), { name }), duration: 3000, position: 'bottom' });
        await toast.present();
      }
      return ok;
    }

    // ---------- key rotation (§5.3, §6.3) ----------

    function setRotation(vaultKey: string, p: VaultRotationProgress | undefined): void {
      const rotation = { ...store.rotation() };
      if (p) rotation[vaultKey] = p;
      else delete rotation[vaultKey];
      patchState(store, { rotation });
    }

    type RotationOutcome = 'done' | 'noop';

    /**
     * One rotation attempt (§15.6): a new vault key; the old key and the held chain sealed under it
     * (`sealPreviousKeys`) go onto every new share, so the items stay readable at their old epochs; then ONE
     * transaction raises the epoch and writes the shares (`rotateShares`), no items. The items follow in
     * {@link reencryptIfNeeded}.
     */
    async function rotateOnce(vaultKey: string, gen: number): Promise<RotationOutcome> {
      const keyset = s.keyset;
      const me = s.personKey;
      const tenantId = s.tenantId;
      if (!keyset) throw new VaultRefusal('notUnlocked');
      setRotation(vaultKey, { phase: 'reading', count: 0 });
      // strict reads: a cached «no pending member» or «no backup key» would lose access
      let vault: VaultModel | null;
      let docs: VaultItemDoc[];
      let pending: Awaited<ReturnType<VaultService['pendingMembers']>>;
      let checked: CheckedBackupKey;
      try {
        vault = await store.vaultService.readVault(vaultKey);
        [docs, pending, checked] = await Promise.all([
          store.vaultService.itemsStrict(vaultKey),
          store.vaultService.pendingMembers(vaultKey),
          readUsableBackupKey(tenantId),
        ]);
      } catch {
        throw new VaultRefusal('offline');
      }
      const backup = wrapTarget(checked); // §15.1: an invalid backup key gets no `_recovery` share
      if (gen !== s.generation || !vault?.needsRotation) return 'noop';
      const held = s.vaultKeys.get(vaultKey);
      if (!held || held.epoch !== vault.keyEpoch) return 'noop'; // my key is outdated: the next snapshot opens the new one
      const recipients = rotationRecipients(vault, pending.map((p) => p.personKey), getTodayStr(DateFormat.StoreDate));
      if (!recipients.includes(me)) return 'noop'; // I would lock myself out (outgoing holder after the window)
      let keys: Record<string, UserKeysModel>;
      try {
        keys = await store.userKeysService.of(recipients.filter((k) => k !== me));
      } catch {
        throw new VaultRefusal('offline');
      }
      if (gen !== s.generation) return 'noop';
      const oldEpoch = vault.keyEpoch;
      const newEpoch = oldEpoch + 1;
      // §15.6: the new shares replace every share and `_recovery`. An item at an older epoch whose key my chain lacks
      // would be lost for good, and a chain over VAULT_MAX_PREVIOUS_KEYS cannot be sealed: refuse before any write.
      // `docs` is the strict read above (a failed read already refused), never a cache.
      const usedBelow = [...new Set(docs.map((d) => d.keyEpoch))].filter((e) => e < oldEpoch);
      if (usedBelow.some((e) => !held.previous.has(e)) || usedBelow.length + 1 > VAULT_MAX_PREVIOUS_KEYS) {
        throw new VaultRefusal('chainIncomplete');
      }
      // own copies: openVault may replace (and zero) the held key and chain while this runs. Only the chain keys
      // some item still uses travel on (no item is ever written below the current epoch, saveItem refuses it).
      const oldKey = held.key.slice();
      const usedEpochs = new Set(usedBelow);
      const oldChain = new Map([...held.previous].filter(([e]) => usedEpochs.has(e)).map(([e, k]) => [e, k.slice()] as [number, Uint8Array]));
      const newKey = createVaultKey();
      try {
        const previousKeys = await sealPreviousKeys({ newKey, newEpoch, oldKey, oldEpoch, oldChain, tenantId, vaultDocKey: vaultKey });
        if (gen !== s.generation) return 'noop';
        const common = { vaultKey: newKey, granter: keyset, granterPersonKey: me, tenantId, vaultDocKey: vaultKey, keyEpoch: newEpoch, previousKeys };
        const shares: Record<string, VaultShareModel> = {};
        for (const pk of recipients) {
          const recipient = pk === me ? keyset.publicKeys : keys[pk] ? publicKeysOf(keys[pk]) : undefined;
          if (recipient) shares[pk] = await grantShare({ ...common, recipient, recipientPersonKey: pk });
        }
        if (backup) shares[VAULT_RECOVERY_SHARE_ID] = await grantRecoveryShare({ ...common, backupPublicKey: backup.publicKey, backupKeyId: backup.backupKeyId });
        if (gen !== s.generation) return 'noop';
        setRotation(vaultKey, { phase: 'writing', count: docs.length });
        try {
          await store.vaultService.rotateShares(vaultKey, oldEpoch, { shares, hasRecoveryShare: !!backup });
        } catch (e) {
          if (e instanceof VaultEpochConflictError) {
            // another member rotated first (R3): nothing of mine was written; open their new key
            const fresh = await store.vaultService.readVault(vaultKey).catch(() => null);
            if (fresh && gen === s.generation) await openVault(fresh, gen);
            return 'noop';
          }
          throw e;
        }
        if (gen !== s.generation) return 'done';
        // install the new key and its chain before the snapshot does, so nothing shows as «wird aktualisiert»
        if (s.vaultKeys.get(vaultKey)?.epoch !== newEpoch) {
          const previous = new Map(oldChain);
          previous.set(oldEpoch, oldKey.slice());
          oldChain.clear(); // handed over to `previous`: not zeroed below
          zeroHeld(s.vaultKeys.get(vaultKey));
          s.vaultKeys.set(vaultKey, { key: newKey.slice(), epoch: newEpoch, previous });
          s.sealedChains.set(vaultKey, previousKeys);
        }
        return 'done';
      } finally {
        oldKey.fill(0);
        newKey.fill(0);
        oldChain.forEach((k) => k.fill(0));
      }
    }

    /**
     * Rotates the vault key when the vault is marked needsRotation (§5.3, §15.6): new signed shares carrying the
     * previous-key chain for the members who held one (rotationRecipients), a new `_recovery` share when the tenant
     * has a usable backup key — in one transaction (VaultService.rotateShares) with the epoch raise and the cleared
     * flag. A concurrent rotation by another member wins (R3): this one is aborted, nothing is written, the new key
     * is opened. The items are re-encrypted afterwards ({@link reencryptIfNeeded}).
     * Runs once per vault at a time on this device; called after the vault opened.
     * @returns true when this device rotated the vault
     */
    async function rotateIfNeeded(vaultKey: string): Promise<boolean> {
      const gen = s.generation;
      if (store.status() !== 'unlocked' || !s.keyset || s.rotating.has(vaultKey)) return false;
      s.rotating.add(vaultKey);
      let rotated = false;
      try {
        rotated = (await rotateOnce(vaultKey, gen)) === 'done';
      } catch (e) {
        if (gen === s.generation) patchState(store, { lastError: errorKind(e) });
      } finally {
        if (gen === s.generation) {
          s.rotating.delete(vaultKey);
          setRotation(vaultKey, undefined);
        }
      }
      if (rotated && gen === s.generation) void reencryptIfNeeded(vaultKey);
      return rotated;
    }

    /**
     * §15.6 resumable re-encryption: moves every item below the current epoch to the current key, in batches of at
     * most 400, newest first (reencryptPlan → reencryptItems → VaultService.reencryptBatch), each item decrypted with
     * its epoch's key from my chain. Stops on lock, on an epoch conflict (a newer rotation: the next open resumes),
     * when a batch wrote nothing, or when only items it cannot move are left (damaged, too large; the chain then
     * stays). Once no item is below the epoch, drops the chain from my share and `_recovery`. Runs only while I hold a
     * chain, once per vault at a time on this device; an interrupted run resumes after the next unlock. Quiet: a
     * failure shows nothing.
     * @returns the number of items this run wrote
     */
    async function reencryptIfNeeded(vaultKey: string): Promise<number> {
      const gen = s.generation;
      const start = s.vaultKeys.get(vaultKey);
      if (store.status() !== 'unlocked' || !start?.previous.size || s.reencrypting.has(vaultKey) || s.rotating.has(vaultKey)) return 0;
      const epoch = start.epoch;
      const settledTag = `${vaultKey}|${epoch}`;
      if (s.reencryptSettled.has(settledTag)) return 0;
      s.reencrypting.add(vaultKey);
      /** items this run already offered to a batch (written, skipped, failed or too large): never offered twice */
      const handled = new Set<string>();
      let done = 0;
      try {
        for (;;) {
          const docs = await store.vaultService.itemsStrict(vaultKey);
          const held = s.vaultKeys.get(vaultKey);
          if (gen !== s.generation || held?.epoch !== epoch) return done;
          const below = docs.filter((d) => d.keyEpoch < epoch);
          if (!below.length) {
            await store.vaultService.dropPreviousKeys(vaultKey, epoch, [s.personKey, VAULT_RECOVERY_SHARE_ID]);
            if (gen === s.generation) {
              // the held chain stays until lock (a listener snapshot may still show an old copy); no share I grant gets it
              s.sealedChains.delete(vaultKey);
              s.reencryptSettled.add(settledTag);
            }
            return done;
          }
          const plan = reencryptPlan(below.filter((d) => !handled.has(d.okey)), epoch);
          if (!plan.length) {
            s.reencryptSettled.add(settledTag);
            return done;
          }
          setRotation(vaultKey, { phase: 'reencrypting', done, total: done + below.length });
          const byKey = new Map(below.map((d) => [d.okey, d]));
          // own copies: a lock or a newer open zeroes the held keys while this batch is encrypted
          const newKey = held.key.slice();
          const keys = new Map([...held.previous].map(([e, k]) => [e, k.slice()] as [number, Uint8Array]));
          let r: Awaited<ReturnType<typeof reencryptItems>>;
          try {
            r = await reencryptItems({ keys, newKey, newEpoch: epoch, items: plan.map((k) => byKey.get(k) as VaultItemDoc), tenantId: s.tenantId, vaultDocKey: vaultKey });
          } finally {
            newKey.fill(0);
            keys.forEach((k) => k.fill(0));
          }
          if (gen !== s.generation) return done;
          plan.forEach((k) => handled.add(k));
          if (!r.updates.length) continue; // every planned item failed: they are handled, try the rest
          const res = await store.vaultService.reencryptBatch(vaultKey, epoch, r.updates);
          res.deferred.forEach((k) => handled.delete(k)); // did not fit: offered again with the next batch
          done += res.written;
          if (gen !== s.generation) return done;
          if (res.written === 0) {
            s.reencryptSettled.add(settledTag); // nothing moved: not again this session, the next unlock retries
            return done;
          }
        }
      } catch (e) {
        // offline, or a newer epoch (VaultEpochConflictError): the next open or unlock resumes. Anything else would
        // fail the same way on every snapshot: settled until the next unlock.
        if (!(e instanceof VaultEpochConflictError) && errorKind(e) !== 'offline' && gen === s.generation) s.reencryptSettled.add(settledTag);
        return done;
      } finally {
        if (gen === s.generation) {
          s.reencrypting.delete(vaultKey);
          if (store.rotation()[vaultKey]?.phase === 'reencrypting') setRotation(vaultKey, undefined);
          // a rotation overtook this run (its own start was refused while this one ran): continue at the new epoch
          const now = s.vaultKeys.get(vaultKey)?.epoch;
          if (now !== undefined && now !== epoch) void reencryptIfNeeded(vaultKey);
        }
      }
    }


    return {
      createVault,
      confirmMember,
      openConfirmMember,
      rotateIfNeeded,
      reencryptIfNeeded,

      /** «Erledigt» on one leaver of a vault: removes the entry from the vault document (§15.4); a no-op when it is gone. */
      async dismissLeaver(vaultKey: string, personKey: string): Promise<boolean> {
        if (store.status() !== 'unlocked') return false;
        try {
          await store.vaultService.removeLeaver(vaultKey, personKey);
          return true;
        } catch (e) {
          patchState(store, { lastError: errorKind(e) });
          return false;
        }
      },

      // ---------- backup key, recovery, trustees (§7) ----------

      loadBackupKey,

      /**
       * «Backup-Schlüssel einrichten» (§7.1, admin): this device is the dealer — it creates the backup key,
       * splits it among the trustees (each part sealed to that trustee and signed by me) and forgets the
       * private key. Refused with 'trustees' / 'backupExists' / 'trusteeNoKeys' before anything is written.
       */
      async setupBackupKey(trustees: string[], threshold: number): Promise<boolean> {
        const b = await runBackupFlow((ctx) => dealBackupKey(ctx, trustees, threshold), () => store.i18n.trustees_done());
        if (b) patchState(store, { backupKey: b, backupKeyLoaded: true, backupKeyTrust: 'verified' });
        return !!b;
      },

      /**
       * «Backup-Schlüssel bestätigen» (§15.1, the dealer while admin): signs a backup key dealt before signatures
       * existed, after every stored trustee share verified (see resignBackupKey in vault-backup.ts).
       */
      async resignBackupKey(): Promise<boolean> {
        // a signed key is never re-signed here (rules: only while dealerSignature is empty) — not even when it is
        // 'invalid' because the dealer replaced their keys; the trustee-change ceremony renews it
        await loadBackupKey();
        if (store.backupKey()?.dealerSignature) return false;
        const b = await runBackupFlow((ctx) => resignBackupKey(ctx), () => store.i18n.backup_resignDone());
        if (b) patchState(store, { backupKey: b, backupKeyTrust: 'verified', backupKeyLoaded: true });
        return !!b;
      },

      /** «Tresor wiederherstellen» (§7.2 step 1–2, trustee): opens a request; returns its key. */
      requestRecovery(vaultKey: string, targetPersonKey: string): Promise<string | undefined> {
        return runBackupFlow((ctx) => openRecoveryRequest(ctx, vaultKey, targetPersonKey), () => store.i18n.recovery_requestDone());
      },

      /**
       * A trustee approves a request (§7.2 step 3). Never their own; for a personal vault only with
       * `spokeInPerson` («Ich habe mit der Person gesprochen») — refused before anything is written. A requester
       * with new keys needs `compared` and the `shownFingerprint` the approval is bound to (I6).
       */
      async approveRecovery(requestKey: string, spokeInPerson: boolean, compared = false, shownFingerprint?: string): Promise<boolean> {
        const r = await runBackupFlow(async (ctx) => {
          await approveRecoveryRequest(ctx, requestKey, spokeInPerson, compared, shownFingerprint);
          return true;
        }, () => store.i18n.recovery_approveDone());
        if (r === true) noteApproved(requestKey);
        return r === true;
      },

      completeRecovery,

      resumeRecoveries,

      /** The requester withdraws an open request. */
      async cancelRecovery(requestKey: string): Promise<boolean> {
        const r = await runBackupFlow(async (ctx) => {
          const rec = await ctx.vaultService.readRecovery(requestKey).catch(() => {
            throw new VaultRefusal('offline');
          });
          ctx.check();
          if (!rec || rec.requestedBy !== ctx.me) throw new VaultRefusal('failed');
          if (!recoveryIsOpen(rec, ctx.now())) throw new VaultRefusal('recoveryClosed');
          await ctx.vaultService.cancelRecovery(requestKey);
          return true;
        }, () => store.i18n.recovery_cancelDone());
        return r === true;
      },

      // ---------- trustee change (§15.2) ----------

      /**
       * «Treuhänder-Wechsel beantragen» (admin and current trustee): refused on the device first ('notAdmin',
       * 'notTrustee', 'trustees', 'unchanged', 'changeOpen', 'trusteeNoKeys'), then the op writes the change.
       */
      async proposeTrusteeChange(trustees: string[], threshold: number): Promise<boolean> {
        const key = await runBackupFlow((ctx) => proposeTrusteeChange(ctx, trustees, threshold), () => store.i18n.change_proposeDone());
        return !!key;
      },

      /**
       * A current trustee approves another trustee's change: their part is re-wrapped to the proposer, bound to the
       * change. A proposer with new keys needs `compared` and the fingerprint the dialog showed (I6).
       */
      async approveTrusteeChange(changeKey: string, compared = false, shownFingerprint?: string): Promise<boolean> {
        const r = await runBackupFlow(async (ctx) => {
          await approveTrusteeChange(ctx, changeKey, compared, shownFingerprint);
          return true;
        }, () => store.i18n.change_approveDone());
        return r === true;
      },

      /**
       * The proposer completes the change: the old backup key is rebuilt in memory, a new one is dealt to the new list,
       * every recovery share moves over, and the old key is forgotten (see completeTrusteeChange). Works for a backup key
       * whose signature is invalid too: the ceremony is its repair (§15.1).
       */
      async completeTrusteeChange(changeKey: string): Promise<boolean> {
        const r = await runBackupFlow(async (ctx) => {
          await completeTrusteeChange(ctx, changeKey);
          return true;
        }, () => store.i18n.change_done());
        if (r === true) await loadBackupKey();
        return r === true;
      },

      /** The proposer withdraws their open change. */
      async cancelTrusteeChange(changeKey: string): Promise<boolean> {
        const r = await runBackupFlow(async (ctx) => {
          await cancelTrusteeChange(ctx, changeKey);
          return true;
        }, () => store.i18n.change_cancelDone());
        return r === true;
      },

      /**
       * Opens «Treuhänder-Wechsel freigeben»: the old and the new list with their thresholds, read only, and the
       * proposer's security code. When their keys are new (§6.2) the approval is gated like a recovery approval (I6):
       * «Ich habe den Code verglichen» is required, and the part is released only to keys with exactly the fingerprint
       * this dialog showed (else 'noFingerprint' / 'conflict'). Approves on role 'confirm' with «Ich habe die neue Liste
       * geprüft» ticked.
       */
      async openApproveTrusteeChange(changeKey: string): Promise<boolean> {
        const gen = s.generation;
        const change = store.trusteeChanges().find((c) => c.okey === changeKey);
        const backup = store.backupKey();
        if (store.status() !== 'unlocked' || !change || !backup) return false;
        if (change.proposedBy === s.personKey) {
          patchState(store, { lastError: 'ownRequest' });
          return false;
        }
        let k: UserKeysModel | undefined;
        try {
          k = (await store.userKeysService.of([change.proposedBy]))[change.proposedBy];
        } catch {
          patchState(store, { lastError: 'offline' });
          return false;
        }
        const proposerNewKeys = recoveryRequesterNewKeys(k, change.createdAt, getTodayStr(DateFormat.StoreDate));
        const proposerFingerprint = k ? await fingerprint(change.proposedBy, k.identityPublicKey, k.signingPublicKey) : '';
        if (gen !== s.generation) return false;
        const view: VaultTrusteeChangeApproveView = {
          proposerName: personName(change.proposedBy),
          oldNames: (backup.trusteePersonKeys ?? []).map(personName), oldThreshold: backup.threshold,
          newNames: (change.newTrusteePersonKeys ?? []).map(personName), newThreshold: change.newThreshold,
        };
        const { VaultTrusteeChangeApproveModal } = await import('./vault-trustee-change-approve.modal');
        const r = await presentVaultModal<VaultTrusteeChangeApproveFormModel>({
          component: VaultTrusteeChangeApproveModal,
          componentProps: { model: newVaultTrusteeChangeApproveFormModel(changeKey, proposerNewKeys, proposerFingerprint), view },
        });
        if (r.role !== 'confirm' || r.data?.confirmed !== true || r.data.changeKey !== changeKey || gen !== s.generation) return false;
        const compared = r.data.compared === true;
        const ok = await runBackupFlow(async (ctx) => {
          // bound to the fingerprint this dialog showed, not to whatever the form returns
          await approveTrusteeChange(ctx, changeKey, compared, proposerFingerprint || undefined);
          return true;
        }, () => store.i18n.change_approveDone());
        return ok === true;
      },

      /**
       * Adds the missing recovery share of every vault I can open that has none (§7.1); also runs on its own
       * after each vault opens. @returns how many shares this call wrote
       */
      async addMissingRecoveryShares(): Promise<number> {
        const gen = s.generation;
        if (store.status() !== 'unlocked') return 0;
        let n = 0;
        for (const v of store.vaults()) {
          if (v.hasRecoveryShare || store.vaultAccess()[v.okey] !== 'ok') continue;
          if (await addRecoveryShareFor(v, gen)) n++;
          if (gen !== s.generation) return n;
        }
        return n;
      },

      /**
       * The trustee view (§7.2): the tenant's recovery requests (live), its vaults and the backup key. The
       * rules let trustees only; for anybody else the lists stay empty.
       */
      async watchTrusteeView(): Promise<void> {
        const gen = s.generation;
        if (store.status() !== 'unlocked') return;
        const backup = await loadBackupKey();
        if (gen !== s.generation || !backup?.trusteePersonKeys.includes(s.personKey)) return;
        subscribeTrusteeChanges(backup, gen);
        if (!s.trusteeSub) {
          s.trusteeSub = store.vaultService.tenantRecoveries(s.tenantId).subscribe((rs) => {
            if (gen !== s.generation) return;
            patchState(store, { trusteeRecoveries: [...rs].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')) });
            noteRefusedApprovals(rs);
            void markNewKeyRequests(rs, gen);
          });
        }
        try {
          const tenantVaults = await store.vaultService.tenantVaultsStrict(s.tenantId);
          if (gen === s.generation) patchState(store, { tenantVaults });
        } catch {
          if (gen === s.generation) patchState(store, { lastError: 'offline' });
        }
      },

      /** How many distinct trustees (not the requester) approved a request so far and the server accepted (§15.5). */
      approvalCount(r: VaultRecoveryDoc): number {
        return checkedRecoveryApprovers(r, store.backupKey()?.trusteePersonKeys ?? []).length;
      },

      /** The trustees whose approval of a request the server has not checked yet («wird geprüft», §15.5). */
      uncheckedApprovers(r: VaultRecoveryDoc): string[] {
        const trustees = store.backupKey()?.trusteePersonKeys ?? [];
        const checked = new Set(checkedRecoveryApprovers(r, trustees));
        return recoveryApprovers(r, trustees).filter((k) => !checked.has(k));
      },

      /** Opens «Tresor wiederherstellen» (vault + target) and sends the request on role 'confirm'. */
      async openRequestRecovery(): Promise<string | undefined> {
        const gen = s.generation;
        if (store.status() !== 'unlocked') return undefined;
        const vaults = store.tenantVaults().map((v) => ({
          key: v.okey,
          name: v.ownerKind === 'person' ? `${v.name} (${personName(v.ownerKey)})` : v.name,
          targets: (v.ownerKind === 'person' ? [v.ownerKey] : v.memberPersonKeys ?? []).map((k) => ({ key: k, name: personName(k) })),
        }));
        const { VaultRecoveryRequestModal } = await import('./vault-recovery-request.modal');
        const r = await presentVaultModal<VaultRecoveryRequestFormModel>({
          component: VaultRecoveryRequestModal,
          componentProps: { model: newVaultRecoveryRequestFormModel(), vaults },
        });
        if (r.role !== 'confirm' || !r.data || gen !== s.generation) return undefined;
        const { vaultKey, targetPersonKey } = r.data;
        return runBackupFlow((ctx) => openRecoveryRequest(ctx, vaultKey, targetPersonKey), () => store.i18n.recovery_requestDone());
      },

      /**
       * Opens the approval dialog of a request and approves on role 'confirm'. I6: the dialog shows the
       * requester's fingerprint (red, with «Ich habe den Code verglichen», when their keys are new) and the
       * approval is bound to exactly that fingerprint.
       */
      async openApproveRecovery(requestKey: string): Promise<boolean> {
        const gen = s.generation;
        const rec = store.trusteeRecoveries().find((x) => x.okey === requestKey);
        if (store.status() !== 'unlocked' || !rec) return false;
        if (rec.requestedBy === s.personKey) {
          patchState(store, { lastError: 'ownRequest' });
          return false;
        }
        let k: UserKeysModel | undefined;
        try {
          k = (await store.userKeysService.of([rec.requestedBy]))[rec.requestedBy];
        } catch {
          patchState(store, { lastError: 'offline' });
          return false;
        }
        const newKeys = recoveryRequesterNewKeys(k, rec.createdAt, getTodayStr(DateFormat.StoreDate));
        const fp = k ? await fingerprint(rec.requestedBy, k.identityPublicKey, k.signingPublicKey) : '';
        if (gen !== s.generation) return false;
        const v = store.tenantVaults().find((x) => x.okey === rec.vaultKey);
        const { VaultRecoveryApproveModal } = await import('./vault-recovery-approve.modal');
        const r = await presentVaultModal<VaultRecoveryApproveFormModel>({
          component: VaultRecoveryApproveModal,
          componentProps: {
            model: newVaultRecoveryApproveFormModel(
              v?.name ?? rec.vaultKey, personName(rec.targetPersonKey), personName(rec.requestedBy), v?.ownerKind === 'person', newKeys, fp,
            ),
          },
        });
        if (r.role !== 'confirm' || !r.data || gen !== s.generation) return false;
        const spoke = r.data.spokeInPerson === true;
        const compared = r.data.compared === true;
        const ok = await runBackupFlow(async (ctx) => {
          // bound to the fingerprint this dialog showed, not to whatever the form returns
          await approveRecoveryRequest(ctx, requestKey, spoke, compared, fp || undefined);
          return true;
        }, () => store.i18n.recovery_approveDone());
        if (ok === true) noteApproved(requestKey);
        return ok === true;
      },

      personName,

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

      /**
       * «Neues Notfall-Kit» (Profil › Sicherheit): wraps the account key for a new recovery code and
       * replaces the `recovery` wrap — from then on only the new kit unlocks. The caller shows and prints
       * the code first; nothing else changes (password, passkeys and shares stay as they are).
       */
      async replaceRecoveryCode(code: string): Promise<boolean> {
        if (store.status() !== 'unlocked' || !s.auk) {
          patchState(store, { lastError: 'notUnlocked' });
          return false;
        }
        const gen = s.generation;
        const personKey = s.personKey;
        try {
          const w = await wrapAukWithRecovery(s.auk, code);
          if (gen !== s.generation) throw new VaultRefusal('notUnlocked');
          await store.userKeysService.addWrap(personKey, RECOVERY_WRAP, w);
          return true;
        } catch (e) {
          patchState(store, { lastError: errorKind(e) });
          return false;
        }
      },

      changePassword,

      /** Opens «Tresor-Passwort ändern» and changes the password on role 'confirm'; a toast confirms it. */
      async openChangePassword(): Promise<boolean> {
        const gen = s.generation;
        if (store.status() !== 'unlocked') {
          patchState(store, { lastError: 'notUnlocked' });
          return false;
        }
        const { VaultPasswordModal } = await import('./vault-password.modal');
        const r = await presentVaultModal<VaultPasswordFormModel>({ component: VaultPasswordModal });
        if (r.role !== 'confirm' || !r.data?.password || gen !== s.generation) return false;
        const ok = await changePassword(r.data.password);
        if (ok && gen === s.generation) {
          const toast = await store.toastController.create({ message: store.i18n.password_done(), duration: 3000, position: 'bottom' });
          await toast.present();
        }
        return ok;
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
        } catch (e) {
          // a failed read decides nothing: the status stays as it is
          patchState(store, { lastError: isDenied(e) ? 'unavailable' : 'offline' });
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

      /**
       * Sets the auto-lock time, 1–60 minutes: on the account (all devices; a device override still wins) or as this
       * device's override. Re-arms the running timer. A refused account write leaves everything as it was.
       */
      async setAutoLockMinutes(minutes: number, scope: 'account' | 'device'): Promise<void> {
        const m = clampAutoLockMinutes(minutes);
        const pk = context().personKey;
        if (scope === 'account') {
          if (!pk) return;
          try {
            await store.userKeysService.setAutoLockMinutes(pk, m);
          } catch (e) {
            patchState(store, { lastError: errorKind(e) });
            return;
          }
          patchState(store, { accountAutoLockMinutes: m });
        } else {
          if (pk && typeof localStorage !== 'undefined') {
            try {
              localStorage.setItem(vaultAutoLockDeviceKey(pk), String(m));
            } catch {
              // storage full or blocked: the setting holds for this session only
            }
          }
          patchState(store, { deviceAutoLockMinutes: m });
        }
        if (store.status() === 'unlocked') startAutoLock();
      },

      /** Drops this device's override: the account value applies again at once. */
      clearDeviceAutoLock(): void {
        const pk = context().personKey;
        if (pk && typeof localStorage !== 'undefined') {
          try {
            localStorage.removeItem(vaultAutoLockDeviceKey(pk));
          } catch {
            // blocked storage: the override is gone for this session
          }
        }
        patchState(store, { deviceAutoLockMinutes: undefined });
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
          patchState(store, { deviceAutoLockMinutes: readDeviceAutoLock(personKey), accountAutoLockMinutes: undefined });
          if (personKey) void store.refreshKeyStatus();
        });
      });
    },
    onDestroy(): void {
      store.lock();
    },
  })),
);
