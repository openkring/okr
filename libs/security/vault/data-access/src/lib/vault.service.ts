import { inject, Injectable } from '@angular/core';
import { collection, doc, getDocsFromServer, limit, query, Transaction, where } from 'firebase/firestore';
import { firstValueFrom, Observable } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import {
  ResponsibilityCollection, ResponsibilityModel, VAULT_RECOVERY_SHARE_ID, VaultBackupKeyCollection, VaultBackupKeyModel, VaultCollection, VaultItemModel, VaultItemSubcollection, VaultModel, VaultShareModel, VaultShareSubcollection,
} from '@okr/shared-models';
import { addDuration, DateFormat, generateRandomString, getTodayStr } from '@okr/shared-util-core';
import type { EncryptedItem, VaultPendingMember } from '@okr/security-vault-util';

import { callVault } from './vault-callable';

export type VaultItemDoc = VaultItemModel & { okey: string };

/** How long `createVault` waits for `onVaultWritten` to list the creator of an office vault (R15/R20). */
export const VAULT_MEMBERS_WAIT_MS = 15_000;
const MEMBERS_POLL_MS = 1_000;

/** A rotation lost the race: the vault's keyEpoch is no longer the one the caller rotated from (ruling R3). */
export class VaultEpochConflictError extends Error {
  constructor(public readonly vaultKey: string, public readonly expectedEpoch: number, public readonly actualEpoch: number | undefined) {
    super(`vault ${vaultKey}: keyEpoch is ${actualEpoch}, expected ${expectedEpoch}`);
    this.name = 'VaultEpochConflictError';
  }
}

/** The office vault's member list was not filled in time; the vault doc exists, its shares do not. */
export class VaultMembersTimeoutError extends Error {
  constructor(public readonly vaultKey: string) {
    super(`vault ${vaultKey}: members were not set within ${VAULT_MEMBERS_WAIT_MS / 1000} s`);
    this.name = 'VaultMembersTimeoutError';
  }
}

/**
 * A rotation read the items, and before it committed one of them changed, was deleted or was written
 * at the old epoch: nothing was written, the caller reads again and retries.
 */
export class VaultItemsChangedError extends Error {
  constructor(public readonly vaultKey: string, public readonly itemKey: string) {
    super(`vault ${vaultKey}: item ${itemKey} changed during the rotation`);
    this.name = 'VaultItemsChangedError';
  }
}

/** A rotation does not fit into one transaction (writes or request size); nothing was written. */
export class VaultRotationTooLargeError extends Error {
  constructor(public readonly vaultKey: string) {
    super(`vault ${vaultKey}: the rotation does not fit into one transaction`);
    this.name = 'VaultRotationTooLargeError';
  }
}

/** Firestore: at most 500 writes per transaction, and a request of at most 10 MiB (we keep 1 MiB headroom). */
export const VAULT_ROTATION_MAX_WRITES = 500;
export const VAULT_ROTATION_MAX_BYTES = 9 * 1024 * 1024;

export interface VaultRotation {
  /** re-encrypted items (from rotateItems) */
  items: { okey: string; update: EncryptedItem }[];
  /**
   * itemKey → the ciphertext each item had when the rotation read it. Every item is read again inside
   * the transaction; a changed or missing one aborts it (VaultItemsChangedError).
   */
  readCiphertexts: Record<string, string>;
  /** the new shares by share id (personKey or `_recovery`), all at `expectedEpoch + 1` */
  shares: Record<string, VaultShareModel>;
  /** whether a `_recovery` share is part of `shares` */
  hasRecoveryShare: boolean;
  /**
   * The vault's `updatedAt` as the rotation read it, BEFORE it listed the items. Every item save bumps it
   * ({@link VaultService.saveItem}), so a different value inside the transaction means an item may have
   * been created that the rotation never saw: it aborts with VaultItemsChangedError and the caller retries.
   */
  expectedUpdatedAt: string | undefined;
}

export interface VaultFileUrl {
  url: string;
  expiresAt: string;
  headers?: Record<string, string>;
}

const nowStr = () => getTodayStr(DateFormat.StoreDateTime);
/** A StoreDateTime strictly after `prev` (now, or prev + 1 s when the clock has not passed it yet). */
export function nextUpdatedAt(prev: string | undefined, now = nowStr()): string {
  if (!prev || now > prev || !/^\d{14}$/.test(prev)) return now;
  return addDuration(prev, { seconds: 1 }, DateFormat.StoreDateTime);
}
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** The vault rules let only a member update the vault doc: the creator of a personal vault, or a holder of an office vault. */
const canMarkRecoveryLater = (v: VaultModel, shares: Record<string, VaultShareModel>) => v.ownerKind === 'person' || v.createdBy in shares;

/**
 * Firestore access of the vault (spec 1.196 §5.3–§5.4, §8): vault docs, shares and encrypted items.
 * Only ciphertext and public data pass through here. Writes reject on failure (no toast).
 */
@Injectable({ providedIn: 'root' })
export class VaultService {
  private readonly firestoreService = inject(FirestoreService);

  private ref(path: string) {
    return doc(this.firestoreService.firestore, path);
  }

  // ---------- reads ----------

  /** Vaults the person is a member of (`memberPersonKeys array-contains`). */
  public listMyVaults(personKey: string): Observable<VaultModel[]> {
    return this.firestoreService.searchData<VaultModel>(VaultCollection, [{ key: 'memberPersonKeys', operator: 'array-contains', value: personKey }], 'none');
  }

  /** One vault doc, from the server (null = does not exist). */
  public async readVault(vaultKey: string): Promise<VaultModel | null> {
    const v = await this.firestoreService.readObjectStrict<VaultModel>(`${VaultCollection}/${vaultKey}`);
    return v ? { ...v, okey: vaultKey } : null;
  }

  /** The encrypted items of a vault, live. */
  public items(vaultKey: string): Observable<VaultItemDoc[]> {
    return this.firestoreService.searchData<VaultItemDoc>(`${VaultCollection}/${vaultKey}/${VaultItemSubcollection}`, [], 'none');
  }

  /**
   * One item straight from the server — used when the cached copy carries another keyEpoch than the
   * vault key (Review Focus 3). Undefined when the item no longer exists.
   */
  public async readItemFromServer(vaultKey: string, itemKey: string): Promise<VaultItemDoc | undefined> {
    const it = await this.firestoreService.readObjectStrict<VaultItemModel>(`${VaultCollection}/${vaultKey}/${VaultItemSubcollection}/${itemKey}`);
    return it ? { ...it, okey: itemKey } : undefined;
  }

  /** The caller's own share; undefined = none (the person is pending, §6.2). */
  public myShare(vaultKey: string, personKey: string): Promise<VaultShareModel | undefined> {
    return this.readShare(vaultKey, personKey);
  }

  /** The caller's own share from the server only: null = it does not exist; any read error rejects. */
  public async myShareStrict(vaultKey: string, personKey: string): Promise<VaultShareModel | null> {
    return this.firestoreService.readObjectStrict<VaultShareModel>(`${VaultCollection}/${vaultKey}/${VaultShareSubcollection}/${personKey}`);
  }

  /** Whether the vault holds at least one item, from the server only (limit 1); any read error rejects. */
  public async hasItemsStrict(vaultKey: string): Promise<boolean> {
    const q = query(collection(this.firestoreService.firestore, `${VaultCollection}/${vaultKey}/${VaultItemSubcollection}`), limit(1));
    return !(await getDocsFromServer(q)).empty;
  }

  /**
   * Every encrypted item of a vault, from the server only (a rotation must not miss an item the local
   * cache lacks, or that item would stay at the old key forever); any read error rejects.
   */
  public async itemsStrict(vaultKey: string): Promise<VaultItemDoc[]> {
    const snap = await getDocsFromServer(collection(this.firestoreService.firestore, `${VaultCollection}/${vaultKey}/${VaultItemSubcollection}`));
    return snap.docs.map((d) => ({ ...(d.data() as VaultItemModel), okey: d.id }));
  }

  /**
   * The vaults the person is a member of, once and from the server (for `offerVaultHandover` while the
   * vault is locked); any read error rejects.
   */
  public async myVaultsOnce(personKey: string): Promise<VaultModel[]> {
    if (!personKey) return [];
    const q = query(collection(this.firestoreService.firestore, VaultCollection), where('memberPersonKeys', 'array-contains', personKey));
    const snap = await getDocsFromServer(q);
    return snap.docs.map((d) => ({ ...(d.data() as VaultModel), okey: d.id }));
  }

  /** The tenant recovery share (`_recovery`), readable by members and trustees. */
  public recoveryShare(vaultKey: string): Promise<VaultShareModel | undefined> {
    return this.readShare(vaultKey, VAULT_RECOVERY_SHARE_ID);
  }

  /**
   * The tenant's backup key (`vaultBackupKeys/{tenantId}`), a strict server read: undefined = the tenant
   * has none yet; a read error rejects (it must not look like «no backup key»).
   */
  public async readBackupKey(tenantId: string): Promise<VaultBackupKeyModel | undefined> {
    if (!tenantId) return undefined;
    const b = await this.firestoreService.readObjectStrict<VaultBackupKeyModel>(`${VaultBackupKeyCollection}/${tenantId}`);
    return b ? { ...b, okey: tenantId } : undefined;
  }

  /** Server read; offline it falls back to the local cache (a stale share fails its epoch check later). */
  private async readShare(vaultKey: string, shareId: string): Promise<VaultShareModel | undefined> {
    const path = `${VaultCollection}/${vaultKey}/${VaultShareSubcollection}/${shareId}`;
    try {
      return (await this.firestoreService.readObjectStrict<VaultShareModel>(path)) ?? undefined;
    } catch {
      return firstValueFrom(this.firestoreService.readObjectQuiet<VaultShareModel>(path));
    }
  }

  /** The name of an office (responsibility) that owns a vault; '' when it cannot be read. */
  public async readResponsibilityName(responsibilityKey: string): Promise<string> {
    if (!responsibilityKey) return '';
    try {
      const r = await this.firestoreService.readObjectStrict<ResponsibilityModel>(`${ResponsibilityCollection}/${responsibilityKey}`);
      return r?.name ?? '';
    } catch {
      return '';
    }
  }

  /**
   * The person key of an office's responsible holder ('' when there is none, it is a group, or the read
   * fails). Used only to decide who ends a handover; the `endHandover` op checks everything again.
   */
  public async readResponsibleHolder(responsibilityKey: string): Promise<string> {
    if (!responsibilityKey) return '';
    try {
      const r = await this.firestoreService.readObjectStrict<ResponsibilityModel>(`${ResponsibilityCollection}/${responsibilityKey}`);
      const a = r?.responsibleAvatar;
      return a?.modelType === 'person' ? a.key ?? '' : '';
    } catch {
      return '';
    }
  }

  // ---------- writes ----------

  /**
   * Creates a vault and its first shares. The rules evaluate get() against the state before a batch,
   * so the vault doc is written FIRST and the shares AFTER, one by one ({@link completeVault}). A personal
   * vault is created with `memberPersonKeys == [creator]`, an office vault with `[]`; for an office vault
   * the holders' shares can only be written once `onVaultWritten` has filled the members — so when the
   * creator is among the share recipients, this waits (bounded) until the vault lists them.
   * `hasRecoveryShare` is only claimed once the `_recovery` share is written (see completeVault).
   * @param v the vault (okey optional; a random key is used when empty)
   * @param shares share id (personKey or `_recovery`) → share at keyEpoch 1
   * @returns the vault key
   */
  public async createVault(v: VaultModel, shares: Record<string, VaultShareModel>): Promise<string> {
    const vaultKey = v.okey || generateRandomString(20);
    const now = nowStr();
    // a creator who is (or becomes) a member sets the flag after the share; an admin who is no member cannot
    // update the vault doc, so for them the flag goes in up front (the recovery share is written first)
    const flagUpFront = VAULT_RECOVERY_SHARE_ID in shares && !canMarkRecoveryLater(v, shares);
    const data: Record<string, unknown> = {
      tenants: v.tenants,
      isArchived: false,
      index: v.index,
      notes: v.notes,
      ownerKind: v.ownerKind,
      ownerKey: v.ownerKey,
      name: v.name,
      icon: v.icon,
      color: v.color,
      memberPersonKeys: v.ownerKind === 'person' ? [v.createdBy] : [],
      keyEpoch: 1,
      needsRotation: false,
      hasRecoveryShare: flagUpFront,
      createdBy: v.createdBy,
      createdAt: now,
      updatedAt: now,
    };
    await this.firestoreService.commitBatch(`VaultService.createVault(${vaultKey})`, (batch) => {
      batch.set(this.ref(`${VaultCollection}/${vaultKey}`), data);
    });
    await this.completeVault({ ...v, okey: vaultKey } as VaultModel, shares, flagUpFront);
    return vaultKey;
  }

  /**
   * Writes the epoch-1 shares of a vault whose doc exists — right after {@link createVault}, or again for
   * a personal vault whose first share write failed (the store re-creates it with a fresh key). The
   * recovery share goes first; once all shares are in, `hasRecoveryShare` is set to whether a `_recovery`
   * share was written (when the caller may update the vault doc).
   * @param v the vault (okey, ownerKind, createdBy)
   * @param hasRecoveryShareNow what the vault doc says right now
   */
  public async completeVault(v: VaultModel, shares: Record<string, VaultShareModel>, hasRecoveryShareNow: boolean): Promise<void> {
    const vaultKey = v.okey;
    // An office vault: shares to persons need them in memberPersonKeys (the creator's own epoch-1 path
    // covers the admin who is no member, but the share target must still be a member).
    const personShares = Object.keys(shares).filter((id) => id !== VAULT_RECOVERY_SHARE_ID);
    if (v.ownerKind !== 'person' && personShares.length > 0) {
      await this.waitForMembers(vaultKey, personShares);
    }
    // recovery share first: it is the one that makes the vault recoverable
    const order = [...Object.keys(shares)].sort((a, b) => (a === VAULT_RECOVERY_SHARE_ID ? -1 : b === VAULT_RECOVERY_SHARE_ID ? 1 : 0));
    for (const id of order) {
      await this.writeShare(vaultKey, id, shares[id]);
    }
    const hasRecovery = VAULT_RECOVERY_SHARE_ID in shares;
    if (hasRecovery !== hasRecoveryShareNow && canMarkRecoveryLater(v, shares)) {
      await this.firestoreService.commitBatch(`VaultService.completeVault(${vaultKey})`, (batch) => {
        batch.update(this.ref(`${VaultCollection}/${vaultKey}`), { hasRecoveryShare: hasRecovery, updatedAt: nowStr() });
      });
    }
  }

  /** Polls the vault doc from the server until every person in `personKeys` is a member. */
  private async waitForMembers(vaultKey: string, personKeys: string[]): Promise<void> {
    const deadline = Date.now() + VAULT_MEMBERS_WAIT_MS;
    for (;;) {
      const v = await this.readVault(vaultKey).catch(() => null);
      const members = v?.memberPersonKeys ?? [];
      if (personKeys.every((k) => members.includes(k))) return;
      if (Date.now() >= deadline) throw new VaultMembersTimeoutError(vaultKey);
      await new Promise((r) => setTimeout(r, MEMBERS_POLL_MS));
    }
  }

  /** Writes (creates or replaces) one share. */
  public async writeShare(vaultKey: string, shareId: string, share: VaultShareModel): Promise<void> {
    await this.firestoreService.commitBatch(`VaultService.writeShare(${vaultKey}/${shareId})`, (batch) => {
      batch.set(this.ref(`${VaultCollection}/${vaultKey}/${VaultShareSubcollection}/${shareId}`), plain(share));
    });
  }

  /**
   * Writes an encrypted item. The item key is part of the AAD, so a new item's key is chosen by the
   * caller BEFORE encrypting ({@link newItemKey}). Runs as a transaction that refuses the write when the
   * vault was rotated meanwhile (the ciphertext would be at an old epoch), with VaultEpochConflictError.
   * It also bumps the vault's `updatedAt` (strictly increasing): a rotation that read the vault before
   * this save then fails its `expectedUpdatedAt` check and retries with this item, instead of committing
   * a new epoch while this item stays at the old key (it would be lost).
   */
  public async saveItem(vaultKey: string, itemKey: string, enc: EncryptedItem, personKey: string, isNew: boolean): Promise<void> {
    const vaultRef = this.ref(`${VaultCollection}/${vaultKey}`);
    const itemRef = this.ref(`${VaultCollection}/${vaultKey}/${VaultItemSubcollection}/${itemKey}`);
    await this.firestoreService.runTransactionWithRetry(`VaultService.saveItem(${vaultKey}/${itemKey})`, async (tx: Transaction) => {
      const v = await tx.get(vaultRef);
      const vault = v.data() as VaultModel | undefined;
      if (vault?.keyEpoch !== enc.keyEpoch) throw new VaultEpochConflictError(vaultKey, enc.keyEpoch, vault?.keyEpoch);
      const now = nowStr();
      const fields = { ciphertext: enc.ciphertext, iv: enc.iv, keyEpoch: enc.keyEpoch, updatedAt: now, updatedBy: personKey };
      tx.update(vaultRef, { updatedAt: nextUpdatedAt(vault.updatedAt, now) });
      if (isNew) {
        tx.set(itemRef, { ...fields, createdAt: now, tenants: vault.tenants, isArchived: false });
      } else {
        tx.update(itemRef, fields);
      }
    });
  }

  /** A fresh random item key (needed before encryption, see saveItem). */
  public newItemKey(): string {
    return generateRandomString(20);
  }

  /** Deletes an item for good (its ciphertext is useless without the vault key anyway). */
  public async deleteItem(vaultKey: string, itemKey: string): Promise<void> {
    await this.firestoreService.commitBatch(`VaultService.deleteItem(${vaultKey}/${itemKey})`, (batch) => {
      batch.delete(this.ref(`${VaultCollection}/${vaultKey}/${VaultItemSubcollection}/${itemKey}`));
    });
  }

  /**
   * Rotates a vault in ONE transaction: aborts with VaultEpochConflictError when the vault's keyEpoch
   * is no longer `expectedEpoch` (another member rotated first, ruling R3), and with
   * VaultItemsChangedError when an item changed since the caller read it, or the vault's `updatedAt` is no
   * longer `r.expectedUpdatedAt` (an item was saved, maybe a new one); otherwise raises the epoch,
   * clears needsRotation, writes the new shares and the re-encrypted items. All or nothing: an
   * interrupted rotation leaves the vault at its old epoch, still readable with the old shares. Old
   * shares of leavers are deleted by the Cloud Function, never here. A rotation larger than one
   * transaction (500 writes, 10 MiB) is refused up front with VaultRotationTooLargeError.
   */
  public async rotate(vaultKey: string, expectedEpoch: number, r: VaultRotation): Promise<void> {
    const vaultRef = this.ref(`${VaultCollection}/${vaultKey}`);
    const newEpoch = expectedEpoch + 1;
    for (const [id, s] of Object.entries(r.shares)) {
      if (s.keyEpoch !== newEpoch) throw new Error(`VaultService.rotate: share ${id} is not at epoch ${newEpoch}`);
    }
    for (const it of r.items) {
      if (it.update.keyEpoch !== newEpoch) throw new Error(`VaultService.rotate: item ${it.okey} is not at epoch ${newEpoch}`);
      if (r.readCiphertexts[it.okey] === undefined) throw new Error(`VaultService.rotate: item ${it.okey} has no read ciphertext`);
    }
    if (Object.keys(r.readCiphertexts).length !== r.items.length) throw new Error('VaultService.rotate: every read item must be rotated');
    const writes = 1 + Object.keys(r.shares).length + r.items.length;
    const bytes = JSON.stringify(r.shares).length + r.items.reduce((n, it) => n + it.update.ciphertext.length + it.update.iv.length + 200, 0);
    if (writes > VAULT_ROTATION_MAX_WRITES || bytes > VAULT_ROTATION_MAX_BYTES) throw new VaultRotationTooLargeError(vaultKey);
    await this.firestoreService.runTransactionWithRetry(`VaultService.rotate(${vaultKey})`, async (tx: Transaction) => {
      // all reads first (a Firestore transaction must read before it writes)
      const v = await tx.get(vaultRef);
      const cur = v.data() as VaultModel | undefined;
      const actual = cur?.keyEpoch;
      if (actual !== expectedEpoch) throw new VaultEpochConflictError(vaultKey, expectedEpoch, actual);
      // an item saved since the caller read the vault (perhaps a new one it never listed): read again
      if (cur?.updatedAt !== r.expectedUpdatedAt) throw new VaultItemsChangedError(vaultKey, '(vault updated)');
      const current = await Promise.all(r.items.map((it) => tx.get(this.ref(`${VaultCollection}/${vaultKey}/${VaultItemSubcollection}/${it.okey}`))));
      r.items.forEach((it, i) => {
        const cur = current[i].data() as VaultItemModel | undefined;
        if (!cur || cur.ciphertext !== r.readCiphertexts[it.okey] || cur.keyEpoch !== expectedEpoch) throw new VaultItemsChangedError(vaultKey, it.okey);
      });
      const now = nowStr();
      tx.update(vaultRef, { keyEpoch: newEpoch, needsRotation: false, hasRecoveryShare: r.hasRecoveryShare, updatedAt: now });
      for (const [id, s] of Object.entries(r.shares)) {
        tx.set(this.ref(`${VaultCollection}/${vaultKey}/${VaultShareSubcollection}/${id}`), plain(s));
      }
      for (const it of r.items) {
        tx.update(this.ref(`${VaultCollection}/${vaultKey}/${VaultItemSubcollection}/${it.okey}`), {
          ciphertext: it.update.ciphertext, iv: it.update.iv, keyEpoch: it.update.keyEpoch, updatedAt: now,
        });
      }
    });
  }

  // ---------- callable `vault` ----------

  /** A 5-minute signed URL for one encrypted file; a PUT must send exactly the returned headers. */
  public fileUrl(vaultKey: string, fileId: string, mode: 'put' | 'get', size?: number): Promise<VaultFileUrl> {
    return callVault<VaultFileUrl>('fileUrl', { vaultKey, fileId, mode, ...(size !== undefined ? { size } : {}) });
  }

  /** Deletes the encrypted file of a document item from the private bucket (member only, R24(3)). */
  public deleteFile(vaultKey: string, fileId: string): Promise<{ ok: true }> {
    return callVault<{ ok: true }>('deleteFile', { vaultKey, fileId });
  }

  /** A member other than the outgoing holder confirms the handover (§6.4). */
  public endHandover(vaultKey: string): Promise<{ ok: true }> {
    return callVault<{ ok: true }>('endHandover', { vaultKey });
  }

  /**
   * The members of a vault who have no usable share (§6.2): no share at the current epoch, or one older
   * than their replaced keys. Only a member may ask; the shares themselves stay unreadable to others.
   */
  public async pendingMembers(vaultKey: string): Promise<VaultPendingMember[]> {
    const r = await callVault<{ pending: VaultPendingMember[] }>('pendingMembers', { vaultKey });
    return Array.isArray(r?.pending) ? r.pending : [];
  }

  /** The requesting trustee writes the recovered share and closes the recovery (§7.2 step 4, R17). */
  public writeRecoveredShare(recoveryKey: string, share: VaultShareModel): Promise<{ ok: true }> {
    return callVault<{ ok: true }>('recoveryShare', { recoveryKey, share: plain(share) });
  }
}

