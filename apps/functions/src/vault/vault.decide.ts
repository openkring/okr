// apps/functions/src/vault/vault.decide.ts
//
// The pure decisions of the vault functions (spec 1.196 §6, §7, §9.1). No Firebase here, so every rule that
// decides who keeps a key is unit-tested. No function ever receives key material: shares are ciphertext, and
// nothing below logs them.
import type {
  RecoveryApproval, ResponsibilityModel, VaultBackupKeyModel, VaultLeaver, VaultModel, VaultPreviousKey, VaultRecoveryModel, VaultTrusteeChangeModel, WrappedKey,
} from '@okr/shared-models';
import { VAULT_RECOVERY_SHARE_ID } from '@okr/shared-models';
import { DateFormat, addDuration } from '@okr/shared-util-core';
import {
  approvalTickRefusal, approversOf, endHandover, planMembershipChange, pruneLeavers, shareSigningBytes, trusteeChangeProposalRefusal, VAULT_MAX_PREVIOUS_KEYS, VAULT_TRUSTEE_CHANGE_DAYS,
  verifyBackupKeyDoc, verifyBackupKeyProof, verifyBytes,
} from '@okr/security-vault-util';
import type { BackupKeyDocToSign, MembershipPlan } from '@okr/security-vault-util';

/** Document files cap (§5.4). */
export const VAULT_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** Signed URL lifetime (§5.4). */
export const VAULT_FILE_URL_TTL_MS = 5 * 60 * 1000;
/** A recovery request expires after 7 days (§7.2). */
export const RECOVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** A trustee change expires after 7 days (§15.2). */
export const TRUSTEE_CHANGE_TTL_MS = VAULT_TRUSTEE_CHANGE_DAYS * 24 * 60 * 60 * 1000;
/** Trustee list bound (ruling R19, same as the rules). */
export const MAX_TRUSTEES = 10;
/** The content type every vault file is uploaded with: the file is ciphertext. */
export const VAULT_FILE_CONTENT_TYPE = 'application/octet-stream';

export type RefusalCode = 'failed-precondition' | 'permission-denied' | 'invalid-argument' | 'not-found';
export interface Refusal {
  code: RefusalCode;
  message: string;
}
const refuse = (code: RefusalCode, message: string): Refusal => ({ code, message });

/** The caller as the callable sees it: impersonation flag, the one tenant, person and admin role of `users/{uid}`. */
export interface VaultCaller {
  impersonated: boolean;
  /** `users/{uid}.roles.admin === true` (role claims are never minted) */
  isAdmin: boolean;
  tenantId: string;
  personKey: string;
}

// ---------------------------------------------------------------------------------------------
// dates (ruling R21: a malformed date is NOT valid — fail closed)

/** A real calendar day as StoreDate `yyyyMMdd`. */
export function isStoreDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{8}$/.test(s)) return false;
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(4, 6));
  const d = Number(s.slice(6, 8));
  const date = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** An optional date field: empty is open, anything else must be a StoreDate. */
const okOptionalDate = (s: unknown): boolean => s === undefined || s === null || s === '' || isStoreDate(s);

export const addDays = (d: string, n: number): string => addDuration(d, { days: n }, DateFormat.StoreDate);

/**
 * The responsibility as membership may read it. Fail closed (R21): malformed office dates → no holder at
 * all (no members, and no named successor, so no handover window either); malformed delegate dates → no
 * delegate. An archived office has no members. `problems` names what was dropped, for the log.
 */
export function sanitizeResponsibility(r: ResponsibilityModel | undefined): { r: ResponsibilityModel | undefined; problems: string[] } {
  if (!r) return { r, problems: [] };
  const problems: string[] = [];
  const out = { ...r } as ResponsibilityModel;
  if (!okOptionalDate(r.validFrom) || !okOptionalDate(r.validTo)) {
    problems.push('validFrom/validTo malformed');
    out.responsibleAvatar = undefined;
    out.delegateAvatar = undefined;
  } else if (r.isArchived) {
    out.responsibleAvatar = undefined;
    out.delegateAvatar = undefined;
  }
  if (out.delegateAvatar && (!okOptionalDate(r.delegateValidFrom) || !okOptionalDate(r.delegateValidTo))) {
    problems.push('delegateValidFrom/delegateValidTo malformed');
    out.delegateAvatar = undefined;
  }
  return { r: out, problems };
}

/** The vault as membership may read it: a malformed `handoverUntil` is an expired window (R21). */
export function handoverExpired(vault: Pick<VaultModel, 'handoverFrom' | 'handoverUntil'>, today: string): boolean {
  if (!vault.handoverFrom) return false;
  if (!isStoreDate(vault.handoverUntil)) return true;
  return today > vault.handoverUntil; // the window includes its last day
}

/** The membership plan of an office vault for a responsibility change, fail-closed on malformed dates. */
export function membershipPlanFor(
  vault: VaultModel,
  before: ResponsibilityModel | undefined,
  after: ResponsibilityModel | undefined,
  today: string,
): { plan: MembershipPlan; problems: string[] } {
  // An owner of another tenant counts as a deleted owner: every member goes (fail closed, Task 9 fix 2).
  const foreign = (r: ResponsibilityModel | undefined) => !!r && !sameTenant(vault.tenants, r.tenants);
  const b = sanitizeResponsibility(foreign(before) ? undefined : before);
  const a = sanitizeResponsibility(foreign(after) ? undefined : after);
  let v = { ...vault, memberPersonKeys: [...(vault.memberPersonKeys ?? [])], handoverFrom: vault.handoverFrom ?? '', handoverUntil: vault.handoverUntil ?? '' } as VaultModel;
  const problems = [...a.problems, ...(foreign(after) ? ['responsibility of another tenant'] : [])];
  const ended: string[] = [];
  if (v.handoverFrom && !isStoreDate(v.handoverUntil)) {
    // fail closed: a window without a readable end is over now
    problems.push('handoverUntil malformed');
    const e = endHandover(v, 'expired');
    ended.push(...e.deleteShares);
    v = { ...v, memberPersonKeys: e.memberPersonKeys, handoverFrom: '', handoverUntil: '' } as VaultModel;
  }
  const plan = planMembershipChange({ vault: v, before: b.r, after: a.r, today, addDays });
  const deleteShares = [...new Set([...ended.filter((k) => !plan.memberPersonKeys.includes(k)), ...plan.deleteShares])];
  return { plan: { ...plan, deleteShares, needsRotation: plan.needsRotation || deleteShares.length > 0 }, problems };
}

/** The fields a membership plan writes on the vault doc, or `undefined` when nothing changes. */
export interface VaultMembershipWrite {
  memberPersonKeys: string[];
  handoverFrom: string;
  handoverUntil: string;
  deleteShares: string[];
  /** §15.4 (F8): the leaver list as the plan leaves it; `applyMembership` appends the persons whose share it deletes. */
  leavers: VaultLeaver[];
}

/**
 * I4 (§6.4): who is told that a handover window just opened — `handoverFrom` went from empty to set. The outgoing
 * holder is asked to confirm their successor; the successor (the office's new responsible holder, when the
 * write lists them) learns that they wait for that confirm. Nobody when no window opened.
 */
export function handoverOpenedRecipients(
  before: Pick<VaultModel, 'handoverFrom'>,
  written: Pick<VaultMembershipWrite, 'handoverFrom' | 'memberPersonKeys'>,
  successor: string | undefined,
): { outgoing: string[]; successor: string[] } {
  if (before.handoverFrom || !written.handoverFrom) return { outgoing: [], successor: [] };
  const s = successor && successor !== written.handoverFrom && written.memberPersonKeys.includes(successor) ? [successor] : [];
  return { outgoing: [written.handoverFrom], successor: s };
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((k) => b.includes(k));

const sameLeavers = (a: VaultLeaver[], b: VaultLeaver[]) => a.length === b.length
  && a.every((l, i) => l?.personKey === b[i]?.personKey && l?.leftAt === b[i]?.leftAt && l?.keyEpoch === b[i]?.keyEpoch);

/** The plan as `membershipWrite` reads it; `leavers` defaults to the vault's own list (F8). */
export type MembershipWritePlan = Pick<MembershipPlan, 'memberPersonKeys' | 'deleteShares' | 'handoverFrom' | 'handoverUntil'> & { leavers?: VaultLeaver[] };

/**
 * Pure (F7): the fields a plan writes on the vault doc, or `undefined` when nothing changes. A plan whose only change
 * is the (pruned) leaver list is a write (F8). The recovery share is never deleted here.
 */
export function membershipWrite(vault: VaultModel, plan: MembershipWritePlan): VaultMembershipWrite | undefined {
  const deleteShares = plan.deleteShares.filter((k) => k !== VAULT_RECOVERY_SHARE_ID);
  const leavers = plan.leavers ?? vault.leavers ?? [];
  const unchanged = sameSet(vault.memberPersonKeys ?? [], plan.memberPersonKeys)
    && (vault.handoverFrom ?? '') === plan.handoverFrom
    && (vault.handoverUntil ?? '') === plan.handoverUntil
    && deleteShares.length === 0
    && sameLeavers(vault.leavers ?? [], leavers);
  if (unchanged) return undefined;
  return { memberPersonKeys: plan.memberPersonKeys, handoverFrom: plan.handoverFrom, handoverUntil: plan.handoverUntil, deleteShares, leavers };
}

/**
 * The nightly decision for one vault (§9.1 `vaultDelegateWindow`): end an expired handover window, then — for
 * an office vault — recompute members by today's validity (delegate and office windows, a successor whose
 * office starts today). `r` is the owning responsibility (undefined = deleted).
 */
export function nightlyVaultPlan(
  vault: VaultModel,
  r: ResponsibilityModel | undefined,
  today: string,
): { write: VaultMembershipWrite | undefined; expired: boolean; problems: string[] } {
  let work = { ...vault, memberPersonKeys: [...(vault.memberPersonKeys ?? [])], handoverFrom: vault.handoverFrom ?? '', handoverUntil: vault.handoverUntil ?? '' } as VaultModel;
  const expired = handoverExpired(work, today);
  const deleted = new Set<string>();
  const problems: string[] = [];
  if (expired) {
    if (!isStoreDate(work.handoverUntil)) problems.push('handoverUntil malformed');
    const e = endHandover(work, 'expired');
    e.deleteShares.forEach((k) => deleted.add(k));
    work = { ...work, memberPersonKeys: e.memberPersonKeys, handoverFrom: e.handoverFrom, handoverUntil: e.handoverUntil } as VaultModel;
  }
  let plan: Pick<MembershipPlan, 'memberPersonKeys' | 'deleteShares' | 'handoverFrom' | 'handoverUntil'> = {
    memberPersonKeys: work.memberPersonKeys, deleteShares: [], handoverFrom: work.handoverFrom, handoverUntil: work.handoverUntil,
  };
  if (vault.ownerKind === 'responsibility') {
    const p = membershipPlanFor(work, r, r, today);
    problems.push(...p.problems.filter((x) => !problems.includes(x)));
    plan = p.plan;
  }
  plan.deleteShares.forEach((k) => deleted.add(k));
  // §15.4 (F8): leavers older than 180 days go; a vault whose only change is that is still written
  return { write: membershipWrite(vault, { ...plan, deleteShares: [...deleted], leavers: pruneLeavers(vault.leavers, today) }), expired, problems };
}

/** R20: the members an office vault gets when it is created (clients create it with an empty list). */
export function initialMembers(vault: VaultModel, r: ResponsibilityModel | undefined, today: string): { members: string[]; problems: string[] } {
  if (vault.ownerKind !== 'responsibility') return { members: [], problems: [] };
  if (!r || !sameTenant(vault.tenants, r.tenants)) return { members: [], problems: r ? ['responsibility of another tenant'] : [] };
  const { plan, problems } = membershipPlanFor({ ...vault, memberPersonKeys: [], handoverFrom: '', handoverUntil: '' } as VaultModel, r, r, today);
  return { members: plan.memberPersonKeys, problems };
}

/** The vault's tenant (vaults carry exactly one) is one of `tenants`. */
export function sameTenant(vaultTenants: string[] | undefined, tenants: string[] | undefined): boolean {
  const t = vaultTenants?.[0];
  return !!t && (vaultTenants?.length ?? 0) === 1 && (tenants ?? []).includes(t);
}

// ---------------------------------------------------------------------------------------------
// userKeys

const jwkId = (k: JsonWebKey | undefined) => `${k?.crv ?? ''}|${k?.x ?? ''}|${k?.y ?? ''}`;

/** True when an UPDATE replaced the identity or the signing public key (§6.2 «neue Schlüssel»). */
export function publicKeysChanged(
  before: { identityPublicKey?: JsonWebKey; signingPublicKey?: JsonWebKey } | undefined,
  after: { identityPublicKey?: JsonWebKey; signingPublicKey?: JsonWebKey } | undefined,
): boolean {
  if (!before || !after) return false;
  return jwkId(before.identityPublicKey) !== jwkId(after.identityPublicKey) || jwkId(before.signingPublicKey) !== jwkId(after.signingPublicKey);
}

// ---------------------------------------------------------------------------------------------
// recoveries

/** The request moved out of `open` (done / expired / cancelled). */
export function recoveryClosed(before: { state?: string } | undefined, after: { state?: string } | undefined): boolean {
  return !!before && !!after && before.state === 'open' && after.state !== 'open';
}

export function recoveryTooOld(createdMs: number, nowMs: number): boolean {
  return !Number.isFinite(createdMs) || nowMs - createdMs >= RECOVERY_TTL_MS;
}

/** Why the server took an approval back (§15.5). */
export interface RefusedApproval {
  trusteePersonKey: string;
  reason: 'spokeInPerson' | 'fingerprint';
}

/**
 * §15.5: the server check of recovery approvals. Only entries without `checkedAt` are judged: an accepted one is
 * stamped `checkedAt = now`, a refused one (missing in-person tick, wrong fingerprint) is removed and named.
 * `changed` is false when no entry was judged.
 */
export function checkApprovals(a: { approvals: RecoveryApproval[]; needsTick: boolean; requesterFingerprint: string; now: string }): {
  approvals: RecoveryApproval[];
  refused: RefusedApproval[];
  changed: boolean;
} {
  const approvals: RecoveryApproval[] = [];
  const refused: RefusedApproval[] = [];
  let changed = false;
  for (const approval of a.approvals ?? []) {
    if (approval?.checkedAt) {
      approvals.push(approval);
      continue;
    }
    changed = true;
    const reason = approvalTickRefusal({ approval, needsTick: a.needsTick, requesterFingerprint: a.requesterFingerprint });
    if (reason) refused.push({ trusteePersonKey: approval?.trusteePersonKey ?? '', reason });
    else approvals.push({ ...approval, checkedAt: a.now });
  }
  return { approvals, refused, changed };
}

/** True when an approval still waits for the server check. */
export const hasUncheckedApproval = (approvals: unknown): boolean =>
  Array.isArray(approvals) && approvals.some((x) => !x || typeof x !== 'object' || !(x as RecoveryApproval).checkedAt);

/**
 * §15.2, nightly: how an open trustee change ends. A change of a backup key that is no longer the current one is
 * `cancelled` (it can never finish and would block new proposals); one older than 7 days by its server create time
 * is `expired`. `undefined` = it stays open.
 */
export function trusteeChangeNightlyEnd(
  change: Pick<VaultTrusteeChangeModel, 'state' | 'oldBackupKeyId'>,
  createdMs: number,
  nowMs: number,
  currentBackupKeyId: string | undefined,
): 'expired' | 'cancelled' | undefined {
  if (change.state !== 'open') return undefined;
  if (!currentBackupKeyId || change.oldBackupKeyId !== currentBackupKeyId) return 'cancelled';
  if (!Number.isFinite(createdMs) || nowMs - createdMs >= TRUSTEE_CHANGE_TTL_MS) return 'expired';
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// input shapes (never logged)

const B64URL = /^[A-Za-z0-9_-]+$/;
const b64 = (s: unknown, max = 8192): s is string => typeof s === 'string' && s.length > 0 && s.length <= max && B64URL.test(s);
const DOC_KEY = /^[A-Za-z0-9_-]{1,128}$/;
export const isDocKey = (s: unknown): s is string => typeof s === 'string' && DOC_KEY.test(s);

export function parseWrapped(raw: unknown): WrappedKey | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const w = raw as Record<string, unknown>;
  const epk = w['epk'] as Record<string, unknown> | undefined;
  if (!epk || typeof epk !== 'object' || epk['kty'] !== 'EC' || epk['crv'] !== 'P-256' || !b64(epk['x'], 64) || !b64(epk['y'], 64)) return undefined;
  if (!b64(w['iv'], 64) || !b64(w['ct'])) return undefined;
  return { epk: { kty: 'EC', crv: 'P-256', x: epk['x'] as string, y: epk['y'] as string }, iv: w['iv'] as string, ct: w['ct'] as string };
}

export interface ParsedShare {
  wrapped: WrappedKey;
  keyEpoch: number;
  signature: string;
  backupKeyId?: string;
  /** §15.6: the earlier vault keys, sealed under this one (not signed: AES-GCM under the vault key binds them) */
  previousKeys?: VaultPreviousKey[];
}

/**
 * A share's `previousKeys` chain (§15.6): at most 20 entries, each an integer epoch 1 … `belowEpoch - 1` (no
 * duplicates) with a base64url sealed box. Anything else in an entry is dropped; a broken chain is `undefined`.
 */
export function parsePreviousKeys(raw: unknown, belowEpoch: number): VaultPreviousKey[] | undefined {
  if (!Array.isArray(raw) || raw.length > VAULT_MAX_PREVIOUS_KEYS) return undefined;
  const out: VaultPreviousKey[] = [];
  for (const e of raw) {
    if (!e || typeof e !== 'object') return undefined;
    const r = e as Record<string, unknown>;
    const k = r['keyEpoch'];
    const box = r['box'] as Record<string, unknown> | undefined;
    if (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || k >= belowEpoch || out.some((p) => p.keyEpoch === k)) return undefined;
    if (!box || typeof box !== 'object' || !b64(box['iv'], 64) || !b64(box['ct'])) return undefined;
    out.push({ keyEpoch: k, box: { iv: box['iv'] as string, ct: box['ct'] as string } });
  }
  return out;
}

/** A share as a client sends it; anything else in the object is dropped. A present but broken `previousKeys` refuses it. */
export function parseShare(raw: unknown, withBackupKeyId = false): ParsedShare | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Record<string, unknown>;
  const wrapped = parseWrapped(s['wrapped']);
  const keyEpoch = s['keyEpoch'];
  if (!wrapped || typeof keyEpoch !== 'number' || !Number.isInteger(keyEpoch) || keyEpoch < 1 || !b64(s['signature'], 256)) return undefined;
  if (withBackupKeyId && !b64(s['backupKeyId'], 128)) return undefined;
  const previousKeys = s['previousKeys'] === undefined ? undefined : parsePreviousKeys(s['previousKeys'], keyEpoch);
  if (s['previousKeys'] !== undefined && !previousKeys) return undefined;
  return {
    wrapped, keyEpoch, signature: s['signature'] as string,
    ...(withBackupKeyId ? { backupKeyId: s['backupKeyId'] as string } : {}),
    ...(previousKeys ? { previousKeys } : {}),
  };
}

export function parseTrusteeShare(raw: unknown): { wrapped: WrappedKey; signature: string; backupKeyId: string } | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as Record<string, unknown>;
  const wrapped = parseWrapped(s['wrapped']);
  if (!wrapped || !b64(s['signature'], 256) || !b64(s['backupKeyId'], 128)) return undefined;
  return { wrapped, signature: s['signature'] as string, backupKeyId: s['backupKeyId'] as string };
}

// ---------------------------------------------------------------------------------------------
// callable guards

/** Every op: no impersonation, a person, the caller's tenant on the document. */
export function callerRefusal(c: VaultCaller, docTenants: string[] | undefined): Refusal | undefined {
  if (c.impersonated) return refuse('failed-precondition', 'impersonated');
  if (!c.personKey || !c.tenantId) return refuse('permission-denied', 'no person linked to this account');
  if (!sameTenant(docTenants, [c.tenantId])) return refuse('permission-denied', 'other tenant');
  return undefined;
}

export interface FileUrlInput {
  vaultKey?: unknown;
  fileId?: unknown;
  mode?: unknown;
  size?: unknown;
}

/**
 * C1 (R35): a confirmed member — listed in memberPersonKeys AND holding a share at the vault's current keyEpoch.
 * A pending person (listed by the trigger, no share yet) is not; nor is a member whose share is outdated.
 */
export function isConfirmedMember(c: VaultCaller, vault: VaultModel, callerShare: CallerShareInfo | undefined): boolean {
  return (vault.memberPersonKeys ?? []).includes(c.personKey) && !!callerShare && callerShare.keyEpoch === vault.keyEpoch;
}

/**
 * `fileUrl`: a member asks for a 5-min PUT (size ≤ 25 MB) or GET URL of one encrypted file. A PUT writes into the
 * vault, so it needs a confirmed member (C1: `callerShare` = the caller's own share doc, undefined = none).
 */
export function fileUrlRefusal(c: VaultCaller, input: FileUrlInput, vault: VaultModel | undefined, callerShare?: CallerShareInfo): Refusal | undefined {
  if (c.impersonated) return refuse('failed-precondition', 'impersonated');
  if (!isDocKey(input.vaultKey) || !isDocKey(input.fileId)) return refuse('invalid-argument', 'vaultKey and fileId are required');
  if (input.mode !== 'put' && input.mode !== 'get') return refuse('invalid-argument', "mode must be 'put' or 'get'");
  if (input.mode === 'put') {
    const size = input.size;
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 0) return refuse('invalid-argument', 'size is required');
    if (size > VAULT_FILE_MAX_BYTES) return refuse('invalid-argument', 'file larger than 25 MB');
  }
  if (!vault) return refuse('not-found', 'vault not found');
  const base = callerRefusal(c, vault.tenants);
  if (base) return base;
  if (!(vault.memberPersonKeys ?? []).includes(c.personKey)) return refuse('permission-denied', 'not a member');
  if (input.mode === 'put' && !isConfirmedMember(c, vault, callerShare)) return refuse('permission-denied', 'no share at the current key');
  return undefined;
}

/**
 * `deleteFile` (R24(3)): a confirmed member of the vault (C1), in the caller's tenant, removes one encrypted file of
 * that vault. `callerShare` = the caller's own share doc (undefined = none).
 */
export function deleteFileRefusal(c: VaultCaller, input: Pick<FileUrlInput, 'vaultKey' | 'fileId'>, vault: VaultModel | undefined, callerShare?: CallerShareInfo): Refusal | undefined {
  if (c.impersonated) return refuse('failed-precondition', 'impersonated');
  if (!isDocKey(input.vaultKey) || !isDocKey(input.fileId)) return refuse('invalid-argument', 'vaultKey and fileId are required');
  if (!vault) return refuse('not-found', 'vault not found');
  const base = callerRefusal(c, vault.tenants);
  if (base) return base;
  if (!(vault.memberPersonKeys ?? []).includes(c.personKey)) return refuse('permission-denied', 'not a member');
  if (!isConfirmedMember(c, vault, callerShare)) return refuse('permission-denied', 'no share at the current key');
  return undefined;
}

/**
 * `pendingMembers` (§6.2): only a member of the vault, in the caller's tenant, learns who is waiting for access.
 * I2: also the creator of a vault still at its first key — an admin who created an office vault is no member, and
 * needs to know that no holder holds a share yet before finishing the vault with a fresh key.
 */
export function pendingMembersRefusal(c: VaultCaller, input: Pick<FileUrlInput, 'vaultKey'>, vault: VaultModel | undefined): Refusal | undefined {
  if (c.impersonated) return refuse('failed-precondition', 'impersonated');
  if (!isDocKey(input.vaultKey)) return refuse('invalid-argument', 'vaultKey is required');
  if (!vault) return refuse('not-found', 'vault not found');
  const base = callerRefusal(c, vault.tenants);
  if (base) return base;
  // I2: the creator of a still unfinished vault (epoch 1, no recovery flag) checks which shares are missing
  const isCreatorAtFirstKey = !!c.personKey && vault.createdBy === c.personKey && vault.keyEpoch === 1 && vault.hasRecoveryShare !== true
    && vault.needsRotation !== true; // R37: closed once a member left, like the rules
  if (!(vault.memberPersonKeys ?? []).includes(c.personKey) && !isCreatorAtFirstKey) return refuse('permission-denied', 'not a member');
  return undefined;
}

/** Private bucket path of a vault file (§5.4). */
export function vaultFilePath(tenantId: string, vaultKey: string, fileId: string): string {
  return `tenant/${tenantId}/vault/${vaultKey}/${fileId}`;
}

/** Prefix of every file of a vault, for the clean-up when the vault is deleted. */
export function vaultFilePrefix(tenantId: string, vaultKey: string): string {
  return `tenant/${tenantId}/vault/${vaultKey}/`;
}

/** The caller's own share as `endHandover` reads it (only the fields it checks). */
export interface CallerShareInfo {
  keyEpoch?: unknown;
  grantedBy?: unknown;
}

/**
 * `endHandover` (R2, Task 9 fix 1): a member other than the outgoing holder, holding a share at the current epoch
 * that SOMEONE ELSE granted — a current member or the outgoing holder. Members may write shares themselves
 * (rotation, R23), so a self-made share proves nothing; the signature is checked by `shareSignatureValid`.
 */
export function endHandoverRefusal(c: VaultCaller, vault: VaultModel | undefined, callerShare: CallerShareInfo | undefined): Refusal | undefined {
  if (c.impersonated) return refuse('failed-precondition', 'impersonated');
  if (!vault) return refuse('not-found', 'vault not found');
  const base = callerRefusal(c, vault.tenants);
  if (base) return base;
  if (!(vault.memberPersonKeys ?? []).includes(c.personKey)) return refuse('permission-denied', 'not a member');
  if (!vault.handoverFrom) return refuse('failed-precondition', 'no handover');
  if (vault.handoverFrom === c.personKey) return refuse('permission-denied', 'the outgoing holder cannot end the handover');
  if (!callerShare || callerShare.keyEpoch !== vault.keyEpoch) return refuse('permission-denied', 'no share at the current key');
  const granter = callerShare.grantedBy;
  if (typeof granter !== 'string' || !granter) return refuse('permission-denied', 'share has no granter');
  if (granter === c.personKey) return refuse('permission-denied', 'a share you granted yourself does not confirm the handover');
  if (granter !== vault.handoverFrom && !(vault.memberPersonKeys ?? []).includes(granter)) return refuse('permission-denied', 'share granted by a non-member');
  return undefined;
}

/**
 * True when `raw` (a share doc as stored or sent) carries a valid signature by `signingKey` over
 * `shareSigningBytes` for this recipient at `keyEpoch`. Never throws; never logs the share.
 */
export async function shareSignatureValid(
  signingKey: JsonWebKey | undefined,
  a: { tenantId: string; vaultKey: string; recipientPersonKey: string; keyEpoch: number; backupKeyId?: string },
  raw: unknown,
): Promise<boolean> {
  if (!signingKey || !raw || typeof raw !== 'object') return false;
  const s = raw as Record<string, unknown>;
  const wrapped = parseWrapped(s['wrapped']);
  const signature = s['signature'];
  if (!wrapped || typeof signature !== 'string' || !signature) return false;
  try {
    return await verifyBytes(signingKey, shareSigningBytes({
      tenantId: a.tenantId, vaultDocKey: a.vaultKey, recipientPersonKey: a.recipientPersonKey, keyEpoch: a.keyEpoch, wrapped,
      ...(a.backupKeyId ? { backupKeyId: a.backupKeyId } : {}),
    }), signature);
  } catch {
    return false;
  }
}

/**
 * Writing the target's share of a recovery (R17): everything but the signature, which needs WebCrypto. With
 * `checkedOnly` only approvals the function stamped with `checkedAt` count (§15.5, used by the renewal).
 */
export function recoveryShareRefusal(a: {
  caller: VaultCaller;
  recovery: VaultRecoveryModel | undefined;
  recoveryCreatedMs: number;
  nowMs: number;
  backup: VaultBackupKeyModel | undefined;
  vault: VaultModel | undefined;
  share: ParsedShare | undefined;
  checkedOnly?: boolean;
}): Refusal | undefined {
  const { caller: c, recovery, backup, vault, share } = a;
  if (c.impersonated) return refuse('failed-precondition', 'impersonated');
  if (!recovery) return refuse('not-found', 'recovery not found');
  const base = callerRefusal(c, recovery.tenants);
  if (base) return base;
  if (!backup || !sameTenant(recovery.tenants, backup.tenants)) return refuse('failed-precondition', 'no backup key');
  const trustees = backup.trusteePersonKeys ?? [];
  if (!trustees.includes(c.personKey)) return refuse('permission-denied', 'not a trustee');
  if (recovery.requestedBy !== c.personKey) return refuse('permission-denied', 'not the requester');
  if (recovery.state !== 'open') return refuse('failed-precondition', 'recovery not open');
  if (recoveryTooOld(a.recoveryCreatedMs, a.nowMs)) return refuse('failed-precondition', 'recovery expired');
  const threshold = Number.isInteger(backup.threshold) && backup.threshold >= 1 ? backup.threshold : Number.POSITIVE_INFINITY;
  if (approversOf(recovery.approvals, recovery.requestedBy, trustees, a.checkedOnly === true).length < threshold - 1) {
    return refuse('failed-precondition', 'not enough approvals');
  }
  if (!vault || vault.okey !== recovery.vaultKey) return refuse('not-found', 'vault not found');
  if (!sameTenant(vault.tenants, recovery.tenants)) return refuse('permission-denied', 'other tenant');
  const target = recovery.targetPersonKey;
  if (!isDocKey(target) || target === VAULT_RECOVERY_SHARE_ID || !(vault.memberPersonKeys ?? []).includes(target)) return refuse('failed-precondition', 'target is not a member');
  if (!share) return refuse('invalid-argument', 'share is malformed');
  if (share.keyEpoch !== vault.keyEpoch) return refuse('failed-precondition', 'share is not for the current key');
  return undefined;
}

export interface NewBackupKey {
  backupKeyId: string;
  publicKey: JsonWebKey;
  threshold: number;
  trusteePersonKeys: string[];
}

export function parseNewBackupKey(raw: unknown): NewBackupKey | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const d = raw as Record<string, unknown>;
  const pk = d['publicKey'] as Record<string, unknown> | undefined;
  const trustees = d['trusteePersonKeys'];
  if (!b64(d['backupKeyId'], 128) || !pk || typeof pk !== 'object' || pk['kty'] !== 'EC' || pk['crv'] !== 'P-256' || !b64(pk['x'], 64) || !b64(pk['y'], 64)) return undefined;
  if (typeof d['threshold'] !== 'number' || !Array.isArray(trustees) || !trustees.every(isDocKey)) return undefined;
  return {
    backupKeyId: d['backupKeyId'] as string,
    publicKey: { kty: 'EC', crv: 'P-256', x: pk['x'] as string, y: pk['y'] as string },
    threshold: d['threshold'],
    trusteePersonKeys: trustees as string[],
  };
}

/**
 * `replaceBackupKey` (R18, R19): a current trustee replaces the backup key. Pure checks only; the proof
 * signature and the recovery-share signatures are verified by the caller of this function.
 * `vaultsWithRecovery` = the tenant's vaults that hold a recovery share now, with its epoch.
 */
export function replaceBackupKeyRefusal(a: {
  caller: VaultCaller;
  old: VaultBackupKeyModel | undefined;
  next: NewBackupKey | undefined;
  trusteeShares: Record<string, unknown>;
  recoveryShares: Record<string, unknown>;
  vaultsWithRecovery: Map<string, number>;
  /**
   * §15.3 skip-and-drop: vaults whose `_recovery` share the renewing device could not trust or open. Each vault that
   * holds a share is either re-wrapped (`recoveryShares`) or dropped here, never both; the function deletes a dropped
   * share and clears `hasRecoveryShare`, and the next member who opens the vault writes a fresh one.
   */
  droppedRecoveryShares?: unknown;
  /** the vault a recovery is for: its share was just opened, so it is never dropped */
  keepVaultKey?: string;
}): Refusal | undefined {
  const { caller: c, old, next } = a;
  if (c.impersonated) return refuse('failed-precondition', 'impersonated');
  if (!old) return refuse('failed-precondition', 'no backup key');
  const base = callerRefusal(c, old.tenants);
  if (base) return base;
  if (!(old.trusteePersonKeys ?? []).includes(c.personKey)) return refuse('permission-denied', 'not a trustee');
  if (!next) return refuse('invalid-argument', 'newBackupKey is malformed');
  const n = next.trusteePersonKeys.length;
  if (n < 1 || n > MAX_TRUSTEES || new Set(next.trusteePersonKeys).size !== n) return refuse('invalid-argument', `1 to ${MAX_TRUSTEES} distinct trustees`);
  if (!Number.isInteger(next.threshold) || next.threshold < 2 || next.threshold > n) return refuse('invalid-argument', 'threshold out of range');
  if (next.backupKeyId === old.backupKeyId) return refuse('invalid-argument', 'the new backup key needs a new id');
  const shareKeys = Object.keys(a.trusteeShares ?? {});
  if (shareKeys.length !== n || !next.trusteePersonKeys.every((k) => shareKeys.includes(k))) return refuse('invalid-argument', 'one trustee share per new trustee');
  for (const k of shareKeys) {
    const s = parseTrusteeShare(a.trusteeShares[k]);
    if (!s || s.backupKeyId !== next.backupKeyId) return refuse('invalid-argument', 'trustee share malformed');
  }
  const recKeys = Object.keys(a.recoveryShares ?? {});
  const dropped = droppedVaultKeys(a.droppedRecoveryShares);
  if (!dropped) return refuse('invalid-argument', 'dropped recovery shares malformed');
  if (a.keepVaultKey && dropped.includes(a.keepVaultKey)) return refuse('invalid-argument', 'the recovered vault keeps its recovery share');
  const covered = [...recKeys, ...dropped];
  if (covered.length !== a.vaultsWithRecovery.size || new Set(covered).size !== covered.length || !covered.every((k) => a.vaultsWithRecovery.has(k))) {
    return refuse('invalid-argument', 'one recovery share per vault that has one');
  }
  for (const k of recKeys) {
    const s = parseShare(a.recoveryShares[k], true);
    if (!s || s.backupKeyId !== next.backupKeyId || s.keyEpoch !== a.vaultsWithRecovery.get(k)) return refuse('invalid-argument', 'recovery share malformed');
  }
  return undefined;
}

/** `droppedRecoveryShares` as sent: absent = none; else a list of vault doc keys — undefined when malformed. */
export function droppedVaultKeys(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || !raw.every(isDocKey)) return undefined;
  return raw as string[];
}

/** The new backup key document as dealer and old key sign it (F2): the caller is the dealer. */
export function replacementDoc(tenantId: string, next: NewBackupKey, dealerPersonKey: string): BackupKeyDocToSign {
  return {
    tenantId, backupKeyId: next.backupKeyId, publicKey: next.publicKey, threshold: next.threshold,
    trusteePersonKeys: next.trusteePersonKeys, dealerPersonKey,
  };
}

/** F2: the proof by the OLD backup key and the dealer's account signature, both over the same `doc`. */
export async function replacementSignatureRefusal(a: {
  oldPublicKey: JsonWebKey;
  dealerSigningKey: JsonWebKey | undefined;
  doc: BackupKeyDocToSign;
  proof: string;
  dealerSignature: string;
}): Promise<Refusal | undefined> {
  const proofOk = typeof a.proof === 'string' && a.proof !== '' && !!a.oldPublicKey
    && await verifyBackupKeyProof(a.oldPublicKey, a.doc, a.proof).catch(() => false);
  if (!proofOk) return refuse('permission-denied', 'proof does not verify');
  const dealerOk = !!a.dealerSigningKey && typeof a.dealerSignature === 'string' && a.dealerSignature !== ''
    && await verifyBackupKeyDoc(a.dealerSigningKey, a.doc, a.dealerSignature).catch(() => false);
  if (!dealerOk) return refuse('permission-denied', 'dealer signature does not verify');
  return undefined;
}

const sameList = (a: string[], b: string[]) => a.length === b.length && new Set(a).size === a.length && a.every((k) => b.includes(k));

/**
 * §15.2: the proposer finishes an open, unexpired change (7 days by `changeCreatedMs`) of the current backup key,
 * with exactly the proposed trustees and threshold and at least `old.threshold - 1` distinct approving current
 * trustees other than the proposer (the proposer's own share is the t-th part).
 */
export function trusteeChangeDoneRefusal(a: {
  caller: VaultCaller;
  change: VaultTrusteeChangeModel | undefined;
  changeCreatedMs: number;
  nowMs: number;
  old: VaultBackupKeyModel;
  next: NewBackupKey;
}): Refusal | undefined {
  const { caller: c, change, old, next } = a;
  if (c.impersonated) return refuse('failed-precondition', 'impersonated');
  if (!change) return refuse('not-found', 'change not found');
  const base = callerRefusal(c, change.tenants);
  if (base) return base;
  if (change.state !== 'open') return refuse('failed-precondition', 'change not open');
  if (!Number.isFinite(a.changeCreatedMs) || a.nowMs - a.changeCreatedMs >= TRUSTEE_CHANGE_TTL_MS) return refuse('failed-precondition', 'change expired');
  if (change.proposedBy !== c.personKey) return refuse('permission-denied', 'not the proposer');
  if (change.oldBackupKeyId !== old.backupKeyId) return refuse('failed-precondition', 'backup key changed meanwhile');
  if (next.threshold !== change.newThreshold || !sameList(next.trusteePersonKeys, change.newTrusteePersonKeys ?? [])) {
    return refuse('invalid-argument', 'not the proposed list');
  }
  const threshold = Number.isInteger(old.threshold) && old.threshold >= 1 ? old.threshold : Number.POSITIVE_INFINITY;
  if (approversOf(change.approvals, change.proposedBy, old.trusteePersonKeys ?? []).length < threshold - 1) {
    return refuse('failed-precondition', 'not enough approvals');
  }
  return undefined;
}

/**
 * §15.3: the requester of a recovery renews the backup key from the rebuilt one. Every recovery check holds with
 * **checked** approvals only, and the new key keeps the trustees and the threshold.
 */
export function recoveryRenewalRefusal(a: {
  caller: VaultCaller;
  recovery: VaultRecoveryModel | undefined;
  recoveryCreatedMs: number;
  nowMs: number;
  old: VaultBackupKeyModel;
  next: NewBackupKey;
  vault: VaultModel | undefined;
  share: ParsedShare | undefined;
}): Refusal | undefined {
  const r = recoveryShareRefusal({
    caller: a.caller, recovery: a.recovery, recoveryCreatedMs: a.recoveryCreatedMs, nowMs: a.nowMs, backup: a.old, vault: a.vault, share: a.share, checkedOnly: true,
  });
  if (r) return r;
  if (a.next.threshold !== a.old.threshold || !sameList(a.next.trusteePersonKeys, a.old.trusteePersonKeys ?? [])) {
    return refuse('invalid-argument', 'renewal keeps the trustees');
  }
  return undefined;
}

/** `proposeTrusteeChange` (§15.2): `missingKeys` = new trustees without `userKeys`. */
export function proposeTrusteeChangeRefusal(a: {
  caller: VaultCaller;
  current: VaultBackupKeyModel | undefined;
  trustees: string[];
  threshold: number;
  openChange: boolean;
  missingKeys: string[];
}): Refusal | undefined {
  const { caller: c, current } = a;
  if (c.impersonated) return refuse('failed-precondition', 'impersonated');
  if (!c.personKey || !c.tenantId) return refuse('permission-denied', 'no person linked to this account');
  if (!current || !sameTenant(current.tenants, [c.tenantId])) return refuse('failed-precondition', 'no backup key');
  switch (trusteeChangeProposalRefusal({ isAdmin: c.isAdmin, me: c.personKey, current, trustees: a.trustees, threshold: a.threshold, openChange: a.openChange })) {
    case 'notAdmin': return refuse('permission-denied', 'not an admin');
    case 'notTrustee': return refuse('permission-denied', 'not a trustee');
    case 'trustees': return refuse('invalid-argument', `2 to ${MAX_TRUSTEES} distinct trustees, threshold 2 to their number`);
    case 'unchanged': return refuse('invalid-argument', 'nothing changes');
    case 'changeOpen': return refuse('failed-precondition', 'a change is already open');
    default: break;
  }
  if (a.missingKeys.length > 0) return refuse('failed-precondition', 'a new trustee has no vault keys');
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// responsibility trigger

const holder = (a: { key?: string; modelType?: string } | undefined) => `${a?.modelType ?? ''}:${a?.key ?? ''}`;

/** A change that can move office-vault membership: holder, delegate, validity, archive, create, delete. */
export function membershipRelevantChange(before: ResponsibilityModel | undefined, after: ResponsibilityModel | undefined): boolean {
  if (!before || !after) return before !== after;
  return holder(before.responsibleAvatar) !== holder(after.responsibleAvatar)
    || holder(before.delegateAvatar) !== holder(after.delegateAvatar)
    || before.delegateValidFrom !== after.delegateValidFrom
    || before.delegateValidTo !== after.delegateValidTo
    || before.validFrom !== after.validFrom
    || before.validTo !== after.validTo
    || !!before.isArchived !== !!after.isArchived
    || [...(before.tenants ?? [])].sort().join(',') !== [...(after.tenants ?? [])].sort().join(',');
}

/** Who hears about a recovery: trustees and members; not the requester, except when it expired. */
export function recoveryRecipients(a: { trustees: string[]; members: string[]; requestedBy: string; state: string }): string[] {
  const all = [...new Set([...a.trustees, ...a.members])].filter(Boolean);
  return a.state === 'expired' ? all : all.filter((k) => k !== a.requestedBy);
}
