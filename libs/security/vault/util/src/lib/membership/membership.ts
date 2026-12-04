import { ResponsibilityModel, UserKeysModel, VaultModel } from '@okr/shared-models';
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
 * «New keys» hint (§6.2): the member replaced their keys after the last share was made for them
 * (or no share exists) and did so within the last 7 days. `keysReplacedAt` and `lastShareAt` are
 * StoreDateTime (yyyyMMddHHmmss); `today` is a StoreDate (yyyyMMdd).
 */
export function isNewKeys(k: UserKeysModel, lastShareAt: string | undefined, today: string): boolean {
  const replaced = k.keysReplacedAt;
  if (!replaced) return false;
  if (lastShareAt && replaced <= lastShareAt) return false;
  const since = subDuration(today, { days: NEW_KEYS_DAYS }, DateFormat.StoreDate);
  return replaced.slice(0, 8) >= since;
}
