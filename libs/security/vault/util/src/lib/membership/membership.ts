import { ResponsibilityModel, UserKeysModel, VaultLeaver, VaultModel } from '@okr/shared-models';
import { DateFormat, isAfterDate, subDuration } from '@okr/shared-util-core';

/** Target membership of an office vault after a change, plus what must happen to shares and the key. */
export interface MembershipPlan {
  memberPersonKeys: string[];
  deleteShares: string[]; // person keys whose share must be removed now
  needsRotation: boolean;
  handoverFrom: string; // '' = no open window
  handoverUntil: string; // StoreDate, '' = no open window
}

/** Handover window length in days (§6.4). */
export const HANDOVER_DAYS = 14;
/** «New keys» recency in days (§6.2). */
export const NEW_KEYS_DAYS = 7;

function personKeyOf(r: ResponsibilityModel | undefined): string | undefined {
  const a = r?.responsibleAvatar;
  return a && a.modelType === 'person' && a.key ? a.key : undefined;
}

/** Empty from/to = open on that side; both ends inclusive (valid from the `from` day through the `to` day). */
function validOn(from: string, to: string, today: string): boolean {
  if (from && isAfterDate(from, today)) return false;
  if (to && isAfterDate(today, to)) return false;
  return true;
}

/** Phase 1 supports person holders only (§6.1). */
export function vaultGroupHolderUnsupported(r: ResponsibilityModel): boolean {
  return r.responsibleAvatar?.modelType === 'group';
}

/** Person keys of the responsible and an active delegate; [] outside validFrom … validTo (empty = open). */
export function vaultMembersOfResponsibility(r: ResponsibilityModel, today: string): string[] {
  if (!validOn(r.validFrom, r.validTo, today)) return [];
  const members: string[] = [];
  const responsible = personKeyOf(r);
  if (responsible) members.push(responsible);
  const d = r.delegateAvatar;
  if (d && d.modelType === 'person' && d.key && validOn(r.delegateValidFrom, r.delegateValidTo, today) && !members.includes(d.key)) members.push(d.key);
  return members;
}

function unique(keys: string[]): string[] {
  return [...new Set(keys)];
}

export function planMembershipChange(a: {
  vault: VaultModel;
  before: ResponsibilityModel | undefined;
  after: ResponsibilityModel | undefined;
  today: string;
  addDays: (d: string, n: number) => string;
}): MembershipPlan {
  const { vault, before, after, today } = a;
  const afterMembers = after ? vaultMembersOfResponsibility(after, today) : [];
  const beforeMembers = before ? vaultMembersOfResponsibility(before, today) : [];
  const namedSuccessor = personKeyOf(after); // a named successor counts even if their office starts later
  const outgoing = beforeMembers.includes(personKeyOf(before) ?? '') ? personKeyOf(before) : undefined;

  let handoverFrom = vault.handoverFrom;
  let handoverUntil = vault.handoverUntil;
  if (handoverFrom && (afterMembers.includes(handoverFrom) || !namedSuccessor)) {
    // the outgoing person is entitled again (responsible or delegate), or there is no successor any more
    handoverFrom = '';
    handoverUntil = '';
  } else if (!handoverFrom && outgoing && namedSuccessor && outgoing !== namedSuccessor && !afterMembers.includes(outgoing)) {
    handoverFrom = outgoing;
    handoverUntil = a.addDays(today, HANDOVER_DAYS);
  }
  if (!handoverFrom) handoverUntil = '';

  const memberPersonKeys = unique(handoverFrom ? [...afterMembers, handoverFrom] : afterMembers);
  const current = unique([...vault.memberPersonKeys, ...beforeMembers]);
  const deleteShares = current.filter(k => !memberPersonKeys.includes(k));
  return { memberPersonKeys, deleteShares, needsRotation: deleteShares.length > 0, handoverFrom, handoverUntil };
}

export function endHandover(vault: VaultModel, _reason: 'confirmed' | 'expired'): Pick<MembershipPlan, 'memberPersonKeys' | 'deleteShares' | 'needsRotation' | 'handoverFrom' | 'handoverUntil'> {
  const outgoing = vault.handoverFrom;
  if (!outgoing) {
    return { memberPersonKeys: [...vault.memberPersonKeys], deleteShares: [], needsRotation: false, handoverFrom: '', handoverUntil: '' };
  }
  return {
    memberPersonKeys: vault.memberPersonKeys.filter(k => k !== outgoing),
    deleteShares: [outgoing],
    needsRotation: true,
    handoverFrom: '',
    handoverUntil: '',
  };
}

/**
 * «New keys» (§6.2, ruling R26(1)): the member has replaced their keys (`keysReplacedAt` is set) and
 * EITHER there is no share in this vault for them, OR the keys were replaced after that share, OR they
 * were replaced within the last 7 days ({@link NEW_KEYS_DAYS}, inclusive) — whichever holds.
 * `keysReplacedAt` and `lastShareAt` are StoreDateTime (yyyyMMddHHmmss); `today` is a StoreDate (yyyyMMdd).
 * Keys that were never replaced (the person's first keys) are not «new».
 */
export function isNewKeys(k: UserKeysModel, lastShareAt: string | undefined, today: string): boolean {
  const replaced = k.keysReplacedAt;
  if (!replaced) return false;
  if (!lastShareAt || replaced > lastShareAt) return true;
  const since = subDuration(today, { days: NEW_KEYS_DAYS }, DateFormat.StoreDate);
  return replaced.slice(0, 8) >= since;
}

/**
 * Whether the confirm of a pending person must show the fingerprint and ask «Ich habe den Code
 * verglichen» (§6.2): exactly when their keys are «new» by {@link isNewKeys}; the card is then marked red.
 */
export function confirmNeedsFingerprint(k: UserKeysModel, lastShareAt: string | undefined, today: string): boolean {
  return isNewKeys(k, lastShareAt, today);
}

/** A member of a vault who has no usable share (§6.2), as the `vault` callable op `pendingMembers` lists them. */
export interface VaultPendingMember {
  personKey: string;
  /** StoreDateTime of the person's share in this vault when one exists but is outdated; '' = none */
  lastShareAt: string;
}

/** What the server knows about one member's share in a vault. */
export interface VaultShareStamp {
  keyEpoch: number;
  /** StoreDateTime of the share's last write */
  at: string;
}

/**
 * The pending members of a vault (§6.2): members without a share at the current keyEpoch, or whose
 * share was written before their keys were replaced (it is wrapped to keys they no longer hold).
 * @param shares personKey → stamp of the share doc (absent = no share)
 * @param keysReplacedAt personKey → `userKeys.keysReplacedAt` ('' or absent = never replaced)
 */
export function pendingMembersOf(
  vault: Pick<VaultModel, 'memberPersonKeys' | 'keyEpoch'>,
  shares: Record<string, VaultShareStamp | undefined>,
  keysReplacedAt: Record<string, string | undefined>,
): VaultPendingMember[] {
  const out: VaultPendingMember[] = [];
  for (const personKey of unique(vault.memberPersonKeys ?? [])) {
    const s = shares[personKey];
    const replaced = keysReplacedAt[personKey] ?? '';
    if (!s) out.push({ personKey, lastShareAt: '' });
    else if (s.keyEpoch !== vault.keyEpoch || (replaced && s.at < replaced)) out.push({ personKey, lastShareAt: s.at });
  }
  return out;
}

/** The handover window is over: `handoverUntil` (StoreDate, inclusive) lies before today, or is malformed. */
export function handoverWindowEnded(vault: Pick<VaultModel, 'handoverFrom' | 'handoverUntil'>, today: string): boolean {
  if (!vault.handoverFrom) return false;
  if (!/^\d{8}$/.test(vault.handoverUntil ?? '')) return true;
  return today > vault.handoverUntil;
}

/**
 * Who gets a share of the new key in a rotation (§5.3): the current members who held a usable share,
 * never a pending person (they still need a member's confirm, with the fingerprint when their keys are
 * new — a rotation must not grant access on the side), and not the outgoing holder once the handover
 * window has ended.
 */
export function rotationRecipients(vault: Pick<VaultModel, 'memberPersonKeys' | 'handoverFrom' | 'handoverUntil'>, pendingPersonKeys: string[], today: string): string[] {
  const ended = handoverWindowEnded(vault, today);
  return unique(vault.memberPersonKeys ?? []).filter((k) => !pendingPersonKeys.includes(k) && !(ended && k === vault.handoverFrom));
}

/** The persons in `before` who are no longer in `after` (for «Passwörter ändern, die X kannte», §6.3). */
export function leaversBetween(before: string[], after: string[]): string[] {
  return unique(before).filter((k) => !after.includes(k));
}

/**
 * C1 (R35), defence in depth behind the rules: whether a member share at `shareEpoch` may come from `granter`.
 * Accepted granters: myself (a rotation I ran), a current member, the outgoing holder of an open handover,
 * the vault's creator for the first key (epoch 1), and — for the recovery path, where the `recoveryShare` op
 * writes the share in the requesting trustee's name — a current trustee of the tenant. Anyone else in the
 * tenant may have a signing key, but no right to hand out this vault's key.
 *
 * R36: while the vault awaits its rotation (`needsRotation`) a share at the vault's CURRENT epoch also counts from a
 * granter who is no longer a member — the outgoing holder after `endHandover`, or any leaver. Without it the
 * successor (and every member the leaver granted) is locked out until someone rotates, and nobody may be left who
 * can. This is sound because the rules let only a confirmed member (or the creator of a still unfinished vault, R37)
 * write a share: a share at the current epoch was written while its granter held that very key. The signature is
 * still checked against the granter's keys by `openShare` (with the R28/I1 replaced-keys fallback).
 *
 * R37: the creator's first-key exception holds only while nobody left (`needsRotation` false) or the creator is
 * still a member (then the member rule above already accepts them).
 */
export function shareGranterAllowed(a: {
  granter: string;
  me: string;
  vault: Pick<VaultModel, 'memberPersonKeys' | 'handoverFrom' | 'createdBy'> & Partial<Pick<VaultModel, 'needsRotation' | 'keyEpoch'>>;
  shareEpoch: number;
  trustees: string[];
}): boolean {
  const g = a.granter;
  if (!g) return false;
  if (g === a.me) return true;
  if ((a.vault.memberPersonKeys ?? []).includes(g)) return true;
  if (a.vault.handoverFrom && g === a.vault.handoverFrom) return true;
  if (a.vault.needsRotation === true && a.shareEpoch === a.vault.keyEpoch) return true;
  if (a.shareEpoch === 1 && g === a.vault.createdBy && a.vault.needsRotation !== true) return true;
  return a.trustees.includes(g);
}

/** Whether {@link shareGranterAllowed} could need the tenant's trustee list (all other granters are known from the vault). */
export function shareGranterNeedsTrustees(a: Omit<Parameters<typeof shareGranterAllowed>[0], 'trustees'>): boolean {
  return !shareGranterAllowed({ ...a, trustees: [] });
}

/**
 * I6: whether a recovery approval would seal the backup part to a requester's freshly replaced keys — keys
 * replaced after the request was opened, or within the last 7 days ({@link isNewKeys} with the request's
 * `createdAt` standing in for the share date). The approval then shows the fingerprint and needs «Ich habe den
 * Code verglichen»; the request is marked red. No keys: false (the approval is refused anyway).
 */
export function recoveryRequesterNewKeys(k: UserKeysModel | undefined, requestCreatedAt: string | undefined, today: string): boolean {
  return !!k && isNewKeys(k, requestCreatedAt || undefined, today);
}

/** At most 20 leavers are kept; entries older than 180 days are dropped (§15). */
export const VAULT_MAX_LEAVERS = 20;
export const VAULT_LEAVER_DAYS = 180;

/** Adds the persons who left at `leftAt` (a re-leaver replaces their old entry); sorted by `leftAt`, the oldest beyond 20 dropped. */
export function appendLeavers(existing: VaultLeaver[] | undefined, leaving: string[], keyEpoch: number, leftAt: string): VaultLeaver[] {
  const gone = new Set(leaving);
  const kept = (existing ?? []).filter((l) => !gone.has(l.personKey));
  const added = unique(leaving).map((personKey) => ({ personKey, leftAt, keyEpoch }));
  return [...kept, ...added].sort((a, b) => (a.leftAt < b.leftAt ? -1 : a.leftAt > b.leftAt ? 1 : 0)).slice(-VAULT_MAX_LEAVERS);
}

/** Drops entries that left more than 180 days before `today` (StoreDate) and malformed entries. */
export function pruneLeavers(leavers: VaultLeaver[] | undefined, today: string): VaultLeaver[] {
  const cutoff = subDuration(today, { days: VAULT_LEAVER_DAYS }, DateFormat.StoreDate);
  return (leavers ?? []).filter((l) => !!l?.personKey && /^\d{14}$/.test(l.leftAt ?? '') && l.leftAt.slice(0, 8) >= cutoff);
}

export function removeLeaver(leavers: VaultLeaver[] | undefined, personKey: string): VaultLeaver[] {
  return (leavers ?? []).filter((l) => l.personKey !== personKey);
}

/** personKey → keys of the items the leaver may have seen (same or older epoch, or edited before they left); leavers with none are left out. */
export function leaverHintItems(leavers: VaultLeaver[], items: { okey: string; keyEpoch: number; updatedAt: string }[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const l of leavers ?? []) {
    const keys = items.filter((i) => i.keyEpoch <= l.keyEpoch || i.updatedAt < l.leftAt).map((i) => i.okey);
    if (keys.length) out[l.personKey] = keys;
  }
  return out;
}
