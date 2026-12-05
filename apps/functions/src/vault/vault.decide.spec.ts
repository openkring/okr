import { ResponsibilityModel, VaultBackupKeyModel, VaultModel, VaultRecoveryModel, VaultTrusteeChangeModel } from '@okr/shared-models';
import {
  approversOf, createAccountKeys, generateSigningKeyPair, shareSigningBytes, signBackupKeyDoc, signBackupKeyProof, signBytes,
} from '@okr/security-vault-util';
import type { RecoveryApproval, WrappedKey } from '@okr/shared-models';

import {
  checkApprovals,
  trusteeChangeNightlyEnd,
  parsePreviousKeys,
  proposeTrusteeChangeRefusal,
  recoveryRenewalRefusal,
  replacementDoc,
  replacementSignatureRefusal,
  trusteeChangeDoneRefusal,
  deleteFileRefusal,
  endHandoverRefusal,
  fileUrlRefusal,
  handoverExpired,
  handoverOpenedRecipients,
  initialMembers,
  isStoreDate,
  membershipPlanFor,
  membershipRelevantChange,
  membershipWrite,
  nightlyVaultPlan,
  parseShare,
  pendingMembersRefusal,
  publicKeysChanged,
  recoveryRecipients,
  recoveryShareRefusal,
  recoveryTooOld,
  replaceBackupKeyRefusal,
  sanitizeResponsibility,
  shareSignatureValid,
  VAULT_FILE_MAX_BYTES,
  RECOVERY_TTL_MS,
  type NewBackupKey,
  type VaultCaller,
} from './vault.decide';

const T = 'scs';
const TODAY = '20261204';

const person = (key: string) => ({ key, modelType: 'person', name1: '', name2: '', label: '' }) as unknown as ResponsibilityModel['responsibleAvatar'];

function resp(p: Partial<ResponsibilityModel> = {}): ResponsibilityModel {
  return Object.assign(new ResponsibilityModel(T), { okey: 'r1', tenants: [T], validFrom: '', validTo: '', delegateValidFrom: '', delegateValidTo: '' }, p);
}
function vault(p: Partial<VaultModel> = {}): VaultModel {
  return Object.assign(new VaultModel(T), { okey: 'v1', tenants: [T], ownerKind: 'responsibility', ownerKey: 'r1', memberPersonKeys: [], keyEpoch: 3, handoverFrom: '', handoverUntil: '' }, p);
}
const caller = (p: Partial<VaultCaller> = {}): VaultCaller => ({ impersonated: false, isAdmin: false, tenantId: T, personKey: 'alice', ...p });

const B = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const wrapped: WrappedKey = { epk: { kty: 'EC', crv: 'P-256', x: B, y: B }, iv: 'aXZpdml2aXZpdml2', ct: 'Y2lwaGVydGV4dA' };
const share = (keyEpoch: number, backupKeyId?: string) => ({ wrapped, keyEpoch, signature: 'c2ln', ...(backupKeyId ? { backupKeyId } : {}) });

describe('dates fail closed (R21)', () => {
  it('accepts real calendar days only', () => {
    expect(isStoreDate('20261204')).toBe(true);
    expect(isStoreDate('20240229')).toBe(true);
    expect(isStoreDate('20250229')).toBe(false);
    expect(isStoreDate('2026-12-04')).toBe(false);
    expect(isStoreDate('18991231')).toBe(false);
    expect(isStoreDate('')).toBe(false);
    expect(isStoreDate(20261204)).toBe(false);
  });

  it('a malformed office date drops every holder, a malformed delegate date drops the delegate', () => {
    const bad = sanitizeResponsibility(resp({ responsibleAvatar: person('alice'), delegateAvatar: person('bob'), validTo: '2026-12-31' }));
    expect(bad.r?.responsibleAvatar).toBeUndefined();
    expect(bad.r?.delegateAvatar).toBeUndefined();
    expect(bad.problems).toEqual(['validFrom/validTo malformed']);

    const badDelegate = sanitizeResponsibility(resp({ responsibleAvatar: person('alice'), delegateAvatar: person('bob'), delegateValidTo: 'soon' }));
    expect(badDelegate.r?.responsibleAvatar?.key).toBe('alice');
    expect(badDelegate.r?.delegateAvatar).toBeUndefined();
  });

  it('an archived office has no members', () => {
    expect(sanitizeResponsibility(resp({ responsibleAvatar: person('alice'), isArchived: true })).r?.responsibleAvatar).toBeUndefined();
  });

  it('a malformed handoverUntil counts as an expired window; the window includes its last day', () => {
    expect(handoverExpired({ handoverFrom: 'alice', handoverUntil: 'x' }, TODAY)).toBe(true);
    expect(handoverExpired({ handoverFrom: 'alice', handoverUntil: TODAY }, TODAY)).toBe(false);
    expect(handoverExpired({ handoverFrom: 'alice', handoverUntil: '20261203' }, TODAY)).toBe(true);
    expect(handoverExpired({ handoverFrom: '', handoverUntil: '' }, TODAY)).toBe(false);
  });
});

describe('handler applies plan (membership trigger)', () => {
  it('a new holder opens a 14-day handover window and keeps the outgoing holder', () => {
    const v = vault({ memberPersonKeys: ['alice'] });
    const { plan } = membershipPlanFor(v, resp({ responsibleAvatar: person('alice') }), resp({ responsibleAvatar: person('bob') }), TODAY);
    const w = membershipWrite(v, plan);
    expect(w).toEqual({ memberPersonKeys: ['bob', 'alice'], handoverFrom: 'alice', handoverUntil: '20261218', deleteShares: [], leavers: [] });
  });

  it('a removed delegate loses the share', () => {
    const v = vault({ memberPersonKeys: ['alice', 'bob'] });
    const { plan } = membershipPlanFor(v,
      resp({ responsibleAvatar: person('alice'), delegateAvatar: person('bob') }),
      resp({ responsibleAvatar: person('alice') }), TODAY);
    expect(membershipWrite(v, plan)).toEqual({ memberPersonKeys: ['alice'], handoverFrom: '', handoverUntil: '', deleteShares: ['bob'], leavers: [] });
  });

  it('a malformed validTo removes everybody instead of keeping them (fail closed)', () => {
    const v = vault({ memberPersonKeys: ['alice'] });
    const { plan, problems } = membershipPlanFor(v, resp({ responsibleAvatar: person('alice') }), resp({ responsibleAvatar: person('alice'), validTo: '31.12.2026' }), TODAY);
    expect(plan.memberPersonKeys).toEqual([]);
    expect(plan.deleteShares).toEqual(['alice']);
    expect(problems).toContain('validFrom/validTo malformed');
  });

  it('a responsibility moved to another tenant removes every member (fix 2)', () => {
    const v = vault({ memberPersonKeys: ['alice'] });
    const { plan, problems } = membershipPlanFor(v, resp({ responsibleAvatar: person('alice') }), resp({ responsibleAvatar: person('alice'), tenants: ['other'] }), TODAY);
    expect(membershipWrite(v, plan)).toEqual({ memberPersonKeys: [], handoverFrom: '', handoverUntil: '', deleteShares: ['alice'], leavers: [] });
    expect(problems).toContain('responsibility of another tenant');
  });

  it('no change writes nothing, and the recovery share is never deleted', () => {
    const v = vault({ memberPersonKeys: ['alice'] });
    expect(membershipWrite(v, { memberPersonKeys: ['alice'], deleteShares: [], handoverFrom: '', handoverUntil: '' })).toBeUndefined();
    expect(membershipWrite(v, { memberPersonKeys: ['alice'], deleteShares: ['_recovery'], handoverFrom: '', handoverUntil: '' })).toBeUndefined();
  });

  it('reacts to holder, delegate, validity, archive and tenant changes only', () => {
    const a = resp({ responsibleAvatar: person('alice') });
    expect(membershipRelevantChange(a, resp({ responsibleAvatar: person('alice') }))).toBe(false);
    expect(membershipRelevantChange(a, resp({ responsibleAvatar: person('bob') }))).toBe(true);
    expect(membershipRelevantChange(a, resp({ responsibleAvatar: person('alice'), validTo: '20261231' }))).toBe(true);
    expect(membershipRelevantChange(a, resp({ responsibleAvatar: person('alice'), isArchived: true }))).toBe(true);
    expect(membershipRelevantChange(a, resp({ responsibleAvatar: person('alice'), notes: 'x' }))).toBe(false);
    expect(membershipRelevantChange(undefined, a)).toBe(true);
    expect(membershipRelevantChange(a, undefined)).toBe(true);
  });
});

describe('nightly', () => {
  const r = resp({ responsibleAvatar: person('bob') });

  it('ends an expired window: the outgoing holder and the share go, the trustees are told', () => {
    const v = vault({ memberPersonKeys: ['bob', 'alice'], handoverFrom: 'alice', handoverUntil: '20261203' });
    const p = nightlyVaultPlan(v, r, TODAY);
    expect(p.expired).toBe(true);
    expect(p.write).toEqual({ memberPersonKeys: ['bob'], handoverFrom: '', handoverUntil: '', deleteShares: ['alice'], leavers: [] });
  });

  it('leaves a live window alone', () => {
    const v = vault({ memberPersonKeys: ['bob', 'alice'], handoverFrom: 'alice', handoverUntil: TODAY });
    const p = nightlyVaultPlan(v, r, TODAY);
    expect(p.expired).toBe(false);
    expect(p.write).toBeUndefined();
  });

  it('ends a window with a malformed end date at once', () => {
    const v = vault({ memberPersonKeys: ['bob', 'alice'], handoverFrom: 'alice', handoverUntil: '2026-12-31' });
    const p = nightlyVaultPlan(v, r, TODAY);
    expect(p.expired).toBe(true);
    expect(p.write?.deleteShares).toEqual(['alice']);
    expect(p.problems).toContain('handoverUntil malformed');
  });

  it('closes a delegate window past its end and opens one that starts today', () => {
    const ended = resp({ responsibleAvatar: person('bob'), delegateAvatar: person('carol'), delegateValidTo: '20261203' });
    expect(nightlyVaultPlan(vault({ memberPersonKeys: ['bob', 'carol'] }), ended, TODAY).write)
      .toEqual({ memberPersonKeys: ['bob'], handoverFrom: '', handoverUntil: '', deleteShares: ['carol'], leavers: [] });
    const starts = resp({ responsibleAvatar: person('bob'), delegateAvatar: person('carol'), delegateValidFrom: TODAY });
    expect(nightlyVaultPlan(vault({ memberPersonKeys: ['bob'] }), starts, TODAY).write?.memberPersonKeys).toEqual(['bob', 'carol']);
  });

  it('an office that ended removes every member', () => {
    const over = resp({ responsibleAvatar: person('bob'), validTo: '20261203' });
    expect(nightlyVaultPlan(vault({ memberPersonKeys: ['bob'] }), over, TODAY).write?.deleteShares).toEqual(['bob']);
  });

  it('an owner of another tenant counts as deleted: every member goes (fix 2)', () => {
    const foreign = resp({ responsibleAvatar: person('bob'), tenants: ['other'] });
    const p = nightlyVaultPlan(vault({ memberPersonKeys: ['bob'] }), foreign, TODAY);
    expect(p.write).toEqual({ memberPersonKeys: [], handoverFrom: '', handoverUntil: '', deleteShares: ['bob'], leavers: [] });
    expect(p.problems).toContain('responsibility of another tenant');
  });

  it('a deleted responsibility removes every member', () => {
    expect(nightlyVaultPlan(vault({ memberPersonKeys: ['bob'] }), undefined, TODAY).write?.deleteShares).toEqual(['bob']);
  });
});

describe('initialMembers (R20)', () => {
  it('fills an office vault from today\'s holder and delegate', () => {
    const r = resp({ responsibleAvatar: person('bob'), delegateAvatar: person('carol') });
    expect(initialMembers(vault(), r, TODAY).members).toEqual(['bob', 'carol']);
  });
  it('gives a personal vault, another tenant\'s office or a missing office no members', () => {
    const r = resp({ responsibleAvatar: person('bob') });
    expect(initialMembers(vault({ ownerKind: 'person', ownerKey: 'bob' }), r, TODAY).members).toEqual([]);
    expect(initialMembers(vault(), resp({ responsibleAvatar: person('bob'), tenants: ['other'] }), TODAY).members).toEqual([]);
    expect(initialMembers(vault(), undefined, TODAY).members).toEqual([]);
  });
});

describe('fileUrl guard', () => {
  const v = vault({ memberPersonKeys: ['alice'] });
  const put = { vaultKey: 'v1', fileId: 'f1', mode: 'put', size: 1000 };
  const mine = { keyEpoch: 3, grantedBy: 'bob' };

  it('refuses an impersonated session', () => {
    expect(fileUrlRefusal(caller({ impersonated: true }), put, v)).toEqual({ code: 'failed-precondition', message: 'impersonated' });
  });
  it('refuses a non-member', () => {
    expect(fileUrlRefusal(caller({ personKey: 'mallory' }), put, v)?.code).toBe('permission-denied');
  });
  it('refuses a 26 MB upload', () => {
    expect(fileUrlRefusal(caller(), { ...put, size: 26 * 1024 * 1024 }, v)?.code).toBe('invalid-argument');
    expect(fileUrlRefusal(caller(), { ...put, size: VAULT_FILE_MAX_BYTES }, v, mine)).toBeUndefined();
  });
  it('refuses another tenant, a bad path segment and a missing size', () => {
    expect(fileUrlRefusal(caller({ tenantId: 'other' }), put, v)?.code).toBe('permission-denied');
    expect(fileUrlRefusal(caller(), { ...put, fileId: '../x' }, v)?.code).toBe('invalid-argument');
    expect(fileUrlRefusal(caller(), { vaultKey: 'v1', fileId: 'f1', mode: 'put' }, v)?.code).toBe('invalid-argument');
  });
  it('lets a member read without a size', () => {
    expect(fileUrlRefusal(caller(), { vaultKey: 'v1', fileId: 'f1', mode: 'get' }, v)).toBeUndefined();
  });
  it('C1: a PUT needs a confirmed member — a share at the vault\'s current keyEpoch', () => {
    expect(fileUrlRefusal(caller(), put, v, mine)).toBeUndefined();
    expect(fileUrlRefusal(caller(), put, v, undefined)?.code).toBe('permission-denied'); // pending: listed, no share
    expect(fileUrlRefusal(caller(), put, vault({ memberPersonKeys: ['alice'], keyEpoch: 4 }), mine)?.code).toBe('permission-denied'); // outdated share
  });
  it('C1: a GET stays open to a listed member without a share', () => {
    expect(fileUrlRefusal(caller(), { vaultKey: 'v1', fileId: 'f1', mode: 'get' }, v, undefined)).toBeUndefined();
  });
});

describe('pendingMembers guard (§6.2)', () => {
  const v = vault({ memberPersonKeys: ['alice', 'bob'] });
  it('lets a member ask', () => {
    expect(pendingMembersRefusal(caller(), { vaultKey: 'v1' }, v)).toBeUndefined();
  });
  it('I2: lets the creator (no member) of a vault at its first key ask, never later', () => {
    expect(pendingMembersRefusal(caller({ personKey: 'adm' }), { vaultKey: 'v1' }, vault({ memberPersonKeys: ['bob'], createdBy: 'adm', keyEpoch: 1 }))).toBeUndefined();
    expect(pendingMembersRefusal(caller({ personKey: 'adm' }), { vaultKey: 'v1' }, vault({ memberPersonKeys: ['bob'], createdBy: 'adm', keyEpoch: 2 }))?.code).toBe('permission-denied');
    expect(pendingMembersRefusal(caller({ personKey: 'adm' }), { vaultKey: 'v1' }, vault({ memberPersonKeys: ['bob'], createdBy: 'adm', keyEpoch: 1, hasRecoveryShare: true }))?.code).toBe('permission-denied');
    // R37: an ex-creator once a member left
    expect(pendingMembersRefusal(caller({ personKey: 'adm' }), { vaultKey: 'v1' }, vault({ memberPersonKeys: ['bob'], createdBy: 'adm', keyEpoch: 1, needsRotation: true }))?.code).toBe('permission-denied');
  });
  it('refuses an impersonated session, a non-member, another tenant, a bad key and a missing vault', () => {
    expect(pendingMembersRefusal(caller({ impersonated: true }), { vaultKey: 'v1' }, v)?.code).toBe('failed-precondition');
    expect(pendingMembersRefusal(caller({ personKey: 'mallory' }), { vaultKey: 'v1' }, v)?.code).toBe('permission-denied');
    expect(pendingMembersRefusal(caller({ tenantId: 'other' }), { vaultKey: 'v1' }, v)?.code).toBe('permission-denied');
    expect(pendingMembersRefusal(caller(), { vaultKey: '../v1' }, v)?.code).toBe('invalid-argument');
    expect(pendingMembersRefusal(caller(), { vaultKey: 'v1' }, undefined)?.code).toBe('not-found');
  });
});

describe('deleteFile guard (R24(3))', () => {
  const v = vault({ memberPersonKeys: ['alice'] });
  const del = { vaultKey: 'v1', fileId: 'f1' };

  const mine = { keyEpoch: 3, grantedBy: 'bob' };
  it('lets a confirmed member of the vault delete one of its files', () => {
    expect(deleteFileRefusal(caller(), del, v, mine)).toBeUndefined();
  });
  it('C1: refuses a pending member (no share) and one with an outdated share', () => {
    expect(deleteFileRefusal(caller(), del, v, undefined)?.code).toBe('permission-denied');
    expect(deleteFileRefusal(caller(), del, v)?.code).toBe('permission-denied');
    expect(deleteFileRefusal(caller(), del, vault({ memberPersonKeys: ['alice'], keyEpoch: 4 }), mine)?.code).toBe('permission-denied');
  });
  it('refuses an impersonated session', () => {
    expect(deleteFileRefusal(caller({ impersonated: true }), del, v)).toEqual({ code: 'failed-precondition', message: 'impersonated' });
  });
  it('refuses a non-member and another tenant', () => {
    expect(deleteFileRefusal(caller({ personKey: 'mallory' }), del, v)?.code).toBe('permission-denied');
    expect(deleteFileRefusal(caller({ tenantId: 'other' }), del, v)?.code).toBe('permission-denied');
  });
  it('refuses a fileId or vaultKey that could leave the vault folder', () => {
    expect(deleteFileRefusal(caller(), { ...del, fileId: '../x' }, v)?.code).toBe('invalid-argument');
    expect(deleteFileRefusal(caller(), { ...del, fileId: 'a/b' }, v)?.code).toBe('invalid-argument');
    expect(deleteFileRefusal(caller(), { ...del, fileId: '' }, v)?.code).toBe('invalid-argument');
    expect(deleteFileRefusal(caller(), { vaultKey: 'v1' }, v)?.code).toBe('invalid-argument');
    expect(deleteFileRefusal(caller(), { ...del, vaultKey: '../v2' }, v)?.code).toBe('invalid-argument');
  });
  it('refuses a missing vault', () => {
    expect(deleteFileRefusal(caller(), del, undefined)?.code).toBe('not-found');
  });
});

describe('endHandover guard (R2, fix 1)', () => {
  const v = vault({ memberPersonKeys: ['bob', 'alice'], handoverFrom: 'alice', handoverUntil: '20261218', keyEpoch: 3 });
  const granted = (grantedBy: string, keyEpoch = 3) => ({ keyEpoch, grantedBy });

  it('lets the new holder with a share granted by the outgoing holder or another member end the window', () => {
    expect(endHandoverRefusal(caller({ personKey: 'bob' }), v, granted('alice'))).toBeUndefined();
    const three = vault({ memberPersonKeys: ['bob', 'carol', 'alice'], handoverFrom: 'alice', handoverUntil: '20261218', keyEpoch: 3 });
    expect(endHandoverRefusal(caller({ personKey: 'bob' }), three, granted('carol'))).toBeUndefined();
  });
  it('refuses a self-granted share', () => {
    expect(endHandoverRefusal(caller({ personKey: 'bob' }), v, granted('bob'))?.message).toBe('a share you granted yourself does not confirm the handover');
  });
  it('refuses a share granted by a non-member or without a granter', () => {
    expect(endHandoverRefusal(caller({ personKey: 'bob' }), v, granted('mallory'))?.message).toBe('share granted by a non-member');
    expect(endHandoverRefusal(caller({ personKey: 'bob' }), v, { keyEpoch: 3 })?.message).toBe('share has no granter');
  });
  it('refuses the outgoing holder, a non-member, an old share and impersonation', () => {
    expect(endHandoverRefusal(caller({ personKey: 'alice' }), v, granted('bob'))?.code).toBe('permission-denied');
    expect(endHandoverRefusal(caller({ personKey: 'mallory' }), v, granted('alice'))?.code).toBe('permission-denied');
    expect(endHandoverRefusal(caller({ personKey: 'bob' }), v, granted('alice', 2))?.code).toBe('permission-denied');
    expect(endHandoverRefusal(caller({ personKey: 'bob' }), v, undefined)?.code).toBe('permission-denied');
    expect(endHandoverRefusal(caller({ personKey: 'bob', impersonated: true }), v, granted('alice'))?.code).toBe('failed-precondition');
  });
  it('refuses when there is no window', () => {
    expect(endHandoverRefusal(caller({ personKey: 'bob' }), vault({ memberPersonKeys: ['bob'] }), granted('alice'))?.code).toBe('failed-precondition');
  });
});

describe('shareSignatureValid (fix 1)', () => {
  const at = { tenantId: T, vaultKey: 'v1', recipientPersonKey: 'bob', keyEpoch: 3 };
  async function signedShare(priv: CryptoKey, over: Partial<typeof at> = {}) {
    const a = { ...at, ...over };
    const signature = await signBytes(priv, shareSigningBytes({ tenantId: a.tenantId, vaultDocKey: a.vaultKey, recipientPersonKey: a.recipientPersonKey, keyEpoch: a.keyEpoch, wrapped }));
    return { wrapped, keyEpoch: a.keyEpoch, grantedBy: 'alice', signature };
  }

  it('accepts a share signed by its granter', async () => {
    const granter = await generateSigningKeyPair();
    const pub = await crypto.subtle.exportKey('jwk', granter.publicKey);
    expect(await shareSignatureValid(pub, at, await signedShare(granter.privateKey))).toBe(true);
  });
  it('refuses a bad signature: another key, another recipient, a junk signature, no key', async () => {
    const granter = await generateSigningKeyPair();
    const other = await generateSigningKeyPair();
    const pub = await crypto.subtle.exportKey('jwk', granter.publicKey);
    expect(await shareSignatureValid(pub, at, await signedShare(other.privateKey))).toBe(false);
    expect(await shareSignatureValid(pub, at, await signedShare(granter.privateKey, { recipientPersonKey: 'mallory' }))).toBe(false);
    expect(await shareSignatureValid(pub, at, { wrapped, keyEpoch: 3, signature: 'c2ln' })).toBe(false);
    expect(await shareSignatureValid(undefined, at, await signedShare(granter.privateKey))).toBe(false);
    expect(await shareSignatureValid(pub, at, { keyEpoch: 3 })).toBe(false);
  });
});

describe('recoveryShare guard (R17)', () => {
  const NOW = Date.UTC(2026, 11, 4);
  const backup = Object.assign(new VaultBackupKeyModel(T), { okey: T, tenants: [T], threshold: 3, trusteePersonKeys: ['alice', 'tina', 'tom', 'tara'] });
  const v = vault({ memberPersonKeys: ['bob'], keyEpoch: 3 });
  const rec = (p: Partial<VaultRecoveryModel> = {}) => Object.assign(new VaultRecoveryModel(T), {
    okey: 'rc1', tenants: [T], vaultKey: 'v1', targetPersonKey: 'bob', requestedBy: 'alice', state: 'open',
    approvals: [{ trusteePersonKey: 'tina' }, { trusteePersonKey: 'tom' }],
  }, p) as VaultRecoveryModel;
  const args = (p: Partial<Parameters<typeof recoveryShareRefusal>[0]> = {}) => ({
    caller: caller(), recovery: rec(), recoveryCreatedMs: NOW - 1000, nowMs: NOW, backup, vault: v, share: parseShare(share(3)), ...p,
  });

  it('accepts the requesting trustee with threshold-1 distinct approvals', () => {
    expect(recoveryShareRefusal(args())).toBeUndefined();
  });
  it('counts distinct current trustees only, never the requester', () => {
    const dup = rec({ approvals: [{ trusteePersonKey: 'tina' }, { trusteePersonKey: 'tina' }] } as Partial<VaultRecoveryModel>);
    expect(approversOf(dup.approvals, dup.requestedBy, backup.trusteePersonKeys)).toEqual(['tina']);
    expect(recoveryShareRefusal(args({ recovery: dup }))?.message).toBe('not enough approvals');
    const self = rec({ approvals: [{ trusteePersonKey: 'tina' }, { trusteePersonKey: 'alice' }] } as Partial<VaultRecoveryModel>);
    expect(recoveryShareRefusal(args({ recovery: self }))?.message).toBe('not enough approvals');
    const outsider = rec({ approvals: [{ trusteePersonKey: 'tina' }, { trusteePersonKey: 'mallory' }] } as Partial<VaultRecoveryModel>);
    expect(recoveryShareRefusal(args({ recovery: outsider }))?.message).toBe('not enough approvals');
  });
  it('refuses a non-trustee, a trustee who did not request it, and impersonation', () => {
    expect(recoveryShareRefusal(args({ caller: caller({ personKey: 'bob' }) }))?.message).toBe('not a trustee');
    expect(recoveryShareRefusal(args({ caller: caller({ personKey: 'tina' }) }))?.message).toBe('not the requester');
    expect(recoveryShareRefusal(args({ caller: caller({ impersonated: true }) }))?.code).toBe('failed-precondition');
  });
  it('refuses a closed or 7-day-old request', () => {
    expect(recoveryShareRefusal(args({ recovery: rec({ state: 'done' }) }))?.message).toBe('recovery not open');
    expect(recoveryShareRefusal(args({ recoveryCreatedMs: NOW - RECOVERY_TTL_MS }))?.message).toBe('recovery expired');
    expect(recoveryTooOld(Number.NaN, NOW)).toBe(true);
  });
  it('refuses a target that is not a member and a share for an old key', () => {
    expect(recoveryShareRefusal(args({ recovery: rec({ targetPersonKey: 'carol' }) }))?.message).toBe('target is not a member');
    expect(recoveryShareRefusal(args({ share: parseShare(share(2)) }))?.message).toBe('share is not for the current key');
    expect(recoveryShareRefusal(args({ share: parseShare({ keyEpoch: 3 }) }))?.message).toBe('share is malformed');
  });
});

describe('replaceBackupKey guard (R18, R19)', () => {
  const old = Object.assign(new VaultBackupKeyModel(T), { okey: T, tenants: [T], backupKeyId: 'old', threshold: 2, trusteePersonKeys: ['alice', 'tina'] });
  const next = (p: Partial<NewBackupKey> = {}): NewBackupKey => ({ backupKeyId: 'new', publicKey: { kty: 'EC', crv: 'P-256', x: B, y: B }, threshold: 2, trusteePersonKeys: ['alice', 'tom'], ...p });
  const trusteeShares = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, { wrapped, signature: 'c2ln', backupKeyId: 'new' }]));
  const args = (p: Partial<Parameters<typeof replaceBackupKeyRefusal>[0]> = {}) => ({
    caller: caller(), old, next: next(), trusteeShares: trusteeShares(['alice', 'tom']),
    recoveryShares: { v1: share(3, 'new') }, vaultsWithRecovery: new Map([['v1', 3]]), ...p,
  });

  it('accepts a current trustee with a complete set of shares', () => {
    expect(replaceBackupKeyRefusal(args())).toBeUndefined();
  });
  it('refuses a non-trustee and impersonation', () => {
    expect(replaceBackupKeyRefusal(args({ caller: caller({ personKey: 'tom' }) }))?.message).toBe('not a trustee');
    expect(replaceBackupKeyRefusal(args({ caller: caller({ impersonated: true }) }))?.code).toBe('failed-precondition');
  });
  it('allows 2 to 10 distinct trustees and 2 <= threshold <= count (R22)', () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `t${i}`);
    expect(replaceBackupKeyRefusal(args({ next: next({ trusteePersonKeys: eleven }), trusteeShares: trusteeShares(eleven) }))?.code).toBe('invalid-argument');
    expect(replaceBackupKeyRefusal(args({ next: next({ trusteePersonKeys: [] }), trusteeShares: {} }))?.code).toBe('invalid-argument');
    expect(replaceBackupKeyRefusal(args({ next: next({ trusteePersonKeys: ['tom', 'tom'] }) }))?.code).toBe('invalid-argument');
    expect(replaceBackupKeyRefusal(args({ next: next({ threshold: 3 }) }))?.message).toBe('threshold out of range');
    expect(replaceBackupKeyRefusal(args({ next: next({ threshold: 0 }) }))?.message).toBe('threshold out of range');
    expect(replaceBackupKeyRefusal(args({ next: next({ threshold: 1 }) }))?.message).toBe('threshold out of range');
    expect(replaceBackupKeyRefusal(args({ next: next({ trusteePersonKeys: ['alice'], threshold: 1 }), trusteeShares: trusteeShares(['alice']) }))?.message).toBe('threshold out of range');
    const ten = Array.from({ length: 10 }, (_, i) => `t${i}`);
    expect(replaceBackupKeyRefusal(args({ next: next({ trusteePersonKeys: ten, threshold: 10 }), trusteeShares: trusteeShares(ten) }))).toBeUndefined();
  });
  it('needs one trustee share per new trustee and one recovery share per vault that has one, at its epoch', () => {
    expect(replaceBackupKeyRefusal(args({ trusteeShares: trusteeShares(['alice']) }))?.message).toBe('one trustee share per new trustee');
    expect(replaceBackupKeyRefusal(args({ recoveryShares: {} }))?.message).toBe('one recovery share per vault that has one');
    expect(replaceBackupKeyRefusal(args({ recoveryShares: { v1: share(2, 'new') } }))?.message).toBe('recovery share malformed');
    expect(replaceBackupKeyRefusal(args({ recoveryShares: { v1: share(3, 'old') } }))?.message).toBe('recovery share malformed');
  });
  it('refuses reusing the old key id', () => {
    expect(replaceBackupKeyRefusal(args({ next: next({ backupKeyId: 'old' }) }))?.message).toBe('the new backup key needs a new id');
  });
  describe('skip-and-drop (§15.3)', () => {
    const two = new Map([['v1', 3], ['v2', 1]]);
    it('accepts a vault dropped instead of re-wrapped', () => {
      expect(replaceBackupKeyRefusal(args({ vaultsWithRecovery: two, droppedRecoveryShares: ['v2'] }))).toBeUndefined();
      expect(replaceBackupKeyRefusal(args({ recoveryShares: {}, vaultsWithRecovery: two, droppedRecoveryShares: ['v1', 'v2'] }))).toBeUndefined();
    });
    it('still needs every vault with a share either re-wrapped or dropped, once', () => {
      expect(replaceBackupKeyRefusal(args({ vaultsWithRecovery: two }))?.message).toBe('one recovery share per vault that has one');
      expect(replaceBackupKeyRefusal(args({ vaultsWithRecovery: two, droppedRecoveryShares: ['v1', 'v2'] }))?.message).toBe('one recovery share per vault that has one');
      expect(replaceBackupKeyRefusal(args({ vaultsWithRecovery: two, droppedRecoveryShares: ['v2', 'v2'] }))?.message).toBe('one recovery share per vault that has one');
      expect(replaceBackupKeyRefusal(args({ droppedRecoveryShares: ['v9'] }))?.message).toBe('one recovery share per vault that has one');
    });
    it('refuses a malformed list', () => {
      expect(replaceBackupKeyRefusal(args({ droppedRecoveryShares: 'v2' }))?.message).toBe('dropped recovery shares malformed');
      expect(replaceBackupKeyRefusal(args({ droppedRecoveryShares: [''] }))?.message).toBe('dropped recovery shares malformed');
      expect(replaceBackupKeyRefusal(args({ droppedRecoveryShares: [{}] }))?.message).toBe('dropped recovery shares malformed');
    });
    it('never drops the vault a recovery is for', () => {
      expect(replaceBackupKeyRefusal(args({ recoveryShares: { v1: share(3, 'new') }, vaultsWithRecovery: two, droppedRecoveryShares: ['v2'], keepVaultKey: 'v2' }))?.message)
        .toBe('the recovered vault keeps its recovery share');
      expect(replaceBackupKeyRefusal(args({ vaultsWithRecovery: two, droppedRecoveryShares: ['v2'], keepVaultKey: 'v1' }))).toBeUndefined();
    });
  });
});

describe('notices', () => {
  it('notices a replaced public key only on a real change', () => {
    const k = { identityPublicKey: { crv: 'P-256', x: 'a', y: 'b' }, signingPublicKey: { crv: 'P-256', x: 'c', y: 'd' } };
    expect(publicKeysChanged(k, { ...k })).toBe(false);
    expect(publicKeysChanged(k, { ...k, signingPublicKey: { crv: 'P-256', x: 'e', y: 'd' } })).toBe(true);
    expect(publicKeysChanged(undefined, k)).toBe(false);
  });
  it('tells trustees and members, not the requester, except when the request expired', () => {
    const a = { trustees: ['alice', 'tina'], members: ['bob', 'tina'], requestedBy: 'alice' };
    expect(recoveryRecipients({ ...a, state: 'open' })).toEqual(['tina', 'bob']);
    expect(recoveryRecipients({ ...a, state: 'expired' })).toEqual(['alice', 'tina', 'bob']);
  });
});

describe('handoverOpenedRecipients (I4)', () => {
  const w = (handoverFrom: string, memberPersonKeys: string[]) => ({ handoverFrom, memberPersonKeys });
  it('a window that opens: the outgoing holder and a listed successor', () => {
    expect(handoverOpenedRecipients({ handoverFrom: '' }, w('alice', ['bob', 'alice']), 'bob')).toEqual({ outgoing: ['alice'], successor: ['bob'] });
  });
  it('no successor when they are not listed or are the outgoing holder', () => {
    expect(handoverOpenedRecipients({ handoverFrom: '' }, w('alice', ['alice']), 'bob').successor).toEqual([]);
    expect(handoverOpenedRecipients({ handoverFrom: '' }, w('alice', ['alice']), 'alice').successor).toEqual([]);
    expect(handoverOpenedRecipients({ handoverFrom: '' }, w('alice', ['alice']), undefined).successor).toEqual([]);
  });
  it('nobody when no window opened (already open, or none)', () => {
    expect(handoverOpenedRecipients({ handoverFrom: 'alice' }, w('alice', ['bob', 'alice']), 'bob')).toEqual({ outgoing: [], successor: [] });
    expect(handoverOpenedRecipients({ handoverFrom: '' }, w('', ['bob']), 'bob')).toEqual({ outgoing: [], successor: [] });
  });
});

describe('trustee change (§15.2)', () => {
  const NOW = Date.UTC(2026, 11, 5);
  const old = Object.assign(new VaultBackupKeyModel(T), { okey: T, tenants: [T], backupKeyId: 'b1', threshold: 2, trusteePersonKeys: ['pT1', 'pT2', 'pT3'] });
  const next: NewBackupKey = { backupKeyId: 'b2', publicKey: { kty: 'EC', crv: 'P-256', x: B, y: B }, threshold: 2, trusteePersonKeys: ['pT1', 'pT2', 'pN'] };
  const approval = (k: string) => ({ trusteePersonKey: k }) as RecoveryApproval;
  const change = Object.assign(new VaultTrusteeChangeModel(T), {
    okey: 'c1', tenants: [T], proposedBy: 'pT1', oldBackupKeyId: 'b1', newTrusteePersonKeys: ['pT1', 'pT2', 'pN'], newThreshold: 2,
    approvals: [approval('pT2')], state: 'open',
  }) as VaultTrusteeChangeModel;
  const ok = { caller: caller({ personKey: 'pT1' }), change, changeCreatedMs: NOW - 1000, nowMs: NOW, old, next };

  it('done-able change: proposer, open, enough approvals, same list', () => {
    expect(trusteeChangeDoneRefusal(ok)).toBeUndefined();
    expect(trusteeChangeDoneRefusal({ ...ok, caller: { ...ok.caller, personKey: 'pT2' } })?.message).toBe('not the proposer');
    expect(trusteeChangeDoneRefusal({ ...ok, next: { ...ok.next, threshold: 3 } })?.message).toBe('not the proposed list');
    expect(trusteeChangeDoneRefusal({ ...ok, change: { ...ok.change, approvals: [] } })?.message).toBe('not enough approvals');
    expect(trusteeChangeDoneRefusal({ ...ok, nowMs: ok.changeCreatedMs + 8 * 86_400_000 })?.message).toBe('change expired');
    expect(trusteeChangeDoneRefusal({ ...ok, change: { ...ok.change, oldBackupKeyId: 'b0' } })?.message).toBe('backup key changed meanwhile');
  });
  it('a done change, a missing one, another tenant, impersonation, and approvals of the proposer or a non-trustee', () => {
    expect(trusteeChangeDoneRefusal({ ...ok, change: { ...ok.change, state: 'done' } })?.message).toBe('change not open');
    expect(trusteeChangeDoneRefusal({ ...ok, change: undefined })?.code).toBe('not-found');
    expect(trusteeChangeDoneRefusal({ ...ok, change: { ...ok.change, tenants: ['other'] } })?.message).toBe('other tenant');
    expect(trusteeChangeDoneRefusal({ ...ok, caller: { ...ok.caller, impersonated: true } })?.code).toBe('failed-precondition');
    expect(trusteeChangeDoneRefusal({ ...ok, change: { ...ok.change, approvals: [approval('pT1'), approval('pN')] } })?.message).toBe('not enough approvals');
    expect(trusteeChangeDoneRefusal({ ...ok, next: { ...ok.next, trusteePersonKeys: ['pT1', 'pT2', 'pX'] } })?.message).toBe('not the proposed list');
  });
  it('a proposal: admin and current trustee, a valid new list, nothing open, every new trustee with keys', () => {
    const p = { caller: caller({ personKey: 'pT1', isAdmin: true }), current: old, trustees: ['pT1', 'pN'], threshold: 2, openChange: false, missingKeys: [] as string[] };
    expect(proposeTrusteeChangeRefusal(p)).toBeUndefined();
    expect(proposeTrusteeChangeRefusal({ ...p, caller: caller({ personKey: 'pT1' }) })?.message).toBe('not an admin');
    expect(proposeTrusteeChangeRefusal({ ...p, caller: caller({ personKey: 'pX', isAdmin: true }) })?.message).toBe('not a trustee');
    expect(proposeTrusteeChangeRefusal({ ...p, trustees: ['pT1'] })?.code).toBe('invalid-argument');
    expect(proposeTrusteeChangeRefusal({ ...p, trustees: ['pT1', 'pT2', 'pT3'] })?.message).toBe('nothing changes');
    expect(proposeTrusteeChangeRefusal({ ...p, openChange: true })?.message).toBe('a change is already open');
    expect(proposeTrusteeChangeRefusal({ ...p, missingKeys: ['pN'] })?.message).toBe('a new trustee has no vault keys');
    expect(proposeTrusteeChangeRefusal({ ...p, current: undefined })?.message).toBe('no backup key');
    expect(proposeTrusteeChangeRefusal({ ...p, caller: caller({ impersonated: true, isAdmin: true }) })?.code).toBe('failed-precondition');
  });
  it('F2: proof and dealer signature are checked over the doc with the caller as dealer', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const oldPrivate = pair.privateKey;
    const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const oldPublicKey: JsonWebKey = { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y };
    const t1Keyset = (await createAccountKeys()).keyset;
    const t2Keyset = (await createAccountKeys()).keyset;
    const doc = replacementDoc('scs', next, 'pT1');
    const proof = await signBackupKeyProof(oldPrivate, doc);
    const dealerSignature = await signBackupKeyDoc(t1Keyset, doc);
    expect(doc.dealerPersonKey).toBe('pT1');
    expect(await replacementSignatureRefusal({ oldPublicKey, dealerSigningKey: t1Keyset.publicKeys.signing, doc, proof, dealerSignature })).toBeUndefined();
    const asOther = replacementDoc('scs', next, 'pT2');
    expect((await replacementSignatureRefusal({ oldPublicKey, dealerSigningKey: t1Keyset.publicKeys.signing, doc: asOther, proof, dealerSignature }))?.message).toBe('proof does not verify');
    expect((await replacementSignatureRefusal({ oldPublicKey, dealerSigningKey: t2Keyset.publicKeys.signing, doc, proof, dealerSignature }))?.message).toBe('dealer signature does not verify');
    expect((await replacementSignatureRefusal({ oldPublicKey, dealerSigningKey: undefined, doc, proof, dealerSignature }))?.message).toBe('dealer signature does not verify');
  });
});

describe('renewal after recovery (§15.3)', () => {
  const NOW = Date.UTC(2026, 11, 5);
  const old = Object.assign(new VaultBackupKeyModel(T), { okey: T, tenants: [T], backupKeyId: 'b1', threshold: 2, trusteePersonKeys: ['pT1', 'pT2'] });
  const next: NewBackupKey = { backupKeyId: 'b2', publicKey: { kty: 'EC', crv: 'P-256', x: B, y: B }, threshold: 2, trusteePersonKeys: ['pT1', 'pT2'] };
  const checked = { trusteePersonKey: 'pT2', checkedAt: '20261205100000' } as RecoveryApproval;
  const unchecked = { trusteePersonKey: 'pT2' } as RecoveryApproval;
  const recovery = Object.assign(new VaultRecoveryModel(T), {
    okey: 'rc1', tenants: [T], vaultKey: 'v1', targetPersonKey: 'bob', requestedBy: 'pT1', state: 'open', approvals: [checked],
  }) as VaultRecoveryModel;
  const r = {
    caller: caller({ personKey: 'pT1' }), recovery, recoveryCreatedMs: NOW - 1000, nowMs: NOW, old, next,
    vault: vault({ memberPersonKeys: ['bob'], keyEpoch: 3 }), share: parseShare(share(3)),
  };

  it('renewal counts checked approvals only and keeps trustees and threshold', () => {
    expect(recoveryRenewalRefusal({ ...r, recovery: { ...r.recovery, approvals: [unchecked] } })?.message).toBe('not enough approvals');
    expect(recoveryRenewalRefusal({ ...r, next: { ...r.next, trusteePersonKeys: ['pT1', 'pX'] } })?.message).toBe('renewal keeps the trustees');
    expect(recoveryRenewalRefusal({ ...r, next: { ...r.next, threshold: 1 } })?.message).toBe('renewal keeps the trustees');
    expect(recoveryRenewalRefusal(r)).toBeUndefined();
  });
  it('keeps every recoveryShare refusal (requester, open, target, share epoch)', () => {
    expect(recoveryRenewalRefusal({ ...r, caller: caller({ personKey: 'pT2' }) })?.message).toBe('not the requester');
    expect(recoveryRenewalRefusal({ ...r, recovery: { ...r.recovery, state: 'done' } })?.message).toBe('recovery not open');
    expect(recoveryRenewalRefusal({ ...r, share: parseShare(share(2)) })?.message).toBe('share is not for the current key');
  });
  it('parsePreviousKeys keeps a valid chain, rejects one at or above the share epoch and more than 20', () => {
    const e = (keyEpoch: number) => ({ keyEpoch, box: { iv: 'aXY', ct: 'Y3Q' } });
    expect(parsePreviousKeys([e(2), e(1)], 3)).toEqual([e(2), e(1)]);
    expect(parsePreviousKeys(undefined, 3)).toBeUndefined();
    expect(parsePreviousKeys([e(3)], 3)).toBeUndefined();
    expect(parsePreviousKeys([e(1.5)], 3)).toBeUndefined();
    expect(parsePreviousKeys([{ keyEpoch: 1, box: { iv: 'a b', ct: 'Y3Q' } }], 3)).toBeUndefined();
    expect(parsePreviousKeys(Array.from({ length: 21 }, (_, i) => e(i + 1)), 30)).toBeUndefined();
  });
  it('parseShare keeps a valid previousKeys chain, drops extra fields, and refuses a broken one', () => {
    const e = (keyEpoch: number) => ({ keyEpoch, box: { iv: 'aXY', ct: 'Y3Q', extra: 1 } });
    expect(parseShare({ ...share(3), previousKeys: [e(2)] })?.previousKeys).toEqual([{ keyEpoch: 2, box: { iv: 'aXY', ct: 'Y3Q' } }]);
    expect(parseShare(share(3))?.previousKeys).toBeUndefined();
    expect(parseShare({ ...share(3), previousKeys: [e(3)] })).toBeUndefined();
  });
});

describe('server-checked approvals (§15.5)', () => {
  const fp = '12345 67890 12345 67890 12345 67890';
  const now = '20261205120000';
  const a = { trusteePersonKey: 'pT2', wrapped, signature: 'c2ln', at: '20261205110000' } as RecoveryApproval;

  it('checkApprovals stamps a ticked approval with the right fingerprint', () => {
    const r = checkApprovals({ approvals: [{ ...a, spokeInPerson: true, shownFingerprint: fp }], needsTick: true, requesterFingerprint: fp, now: '20261205120000' });
    expect(r.approvals[0].checkedAt).toBe('20261205120000');
    expect(r.refused).toEqual([]);
    expect(r.changed).toBe(true);
  });

  it('checkApprovals removes a wrong fingerprint and names the approver', () => {
    const r = checkApprovals({ approvals: [{ ...a, spokeInPerson: true, shownFingerprint: 'x' }], needsTick: true, requesterFingerprint: fp, now });
    expect(r.approvals).toEqual([]);
    expect(r.refused).toEqual([{ trusteePersonKey: a.trusteePersonKey, reason: 'fingerprint' }]);
    expect(r.changed).toBe(true);
  });

  it('checkApprovals removes an approval without the in-person tick', () => {
    const r = checkApprovals({ approvals: [{ ...a, shownFingerprint: fp }], needsTick: true, requesterFingerprint: fp, now });
    expect(r.approvals).toEqual([]);
    expect(r.refused).toEqual([{ trusteePersonKey: 'pT2', reason: 'spokeInPerson' }]);
  });

  it('checkApprovals stamps every unticked approval when no tick is needed', () => {
    const r = checkApprovals({ approvals: [a], needsTick: false, requesterFingerprint: '', now });
    expect(r.approvals).toEqual([{ ...a, checkedAt: now }]);
    expect(r.changed).toBe(true);
  });

  it('checkApprovals leaves already checked entries alone and reports no change', () => {
    const checked = { ...a, spokeInPerson: false, checkedAt: '20261201120000' };
    const r = checkApprovals({ approvals: [checked], needsTick: true, requesterFingerprint: fp, now: '20261205120000' });
    expect(r.changed).toBe(false);
    expect(r.approvals).toEqual([checked]);
    expect(r.refused).toEqual([]);
  });
});

describe('leavers (§15.4)', () => {
  const owner = resp({ responsibleAvatar: person('bob') });
  const base = vault({ memberPersonKeys: ['bob'] });

  it('membershipWrite stays pure and carries leavers; a leavers-only change is a write', () => {
    const v = { ...base, leavers: [{ personKey: 'pOld', leftAt: '20260101120000', keyEpoch: 1 }] } as VaultModel;
    const same = { memberPersonKeys: v.memberPersonKeys, deleteShares: [], handoverFrom: '', handoverUntil: '' };
    expect(membershipWrite(v, same)).toBeUndefined();
    expect(membershipWrite(v, { ...same, leavers: [] })?.leavers).toEqual([]);
    expect(membershipWrite(v, { ...same, memberPersonKeys: [] })?.leavers).toEqual(v.leavers);
  });

  it('nightlyVaultPlan prunes leavers older than 180 days', () => {
    const v = { ...base, leavers: [{ personKey: 'pOld', leftAt: '20260501120000', keyEpoch: 1 }, { personKey: 'pNew', leftAt: '20261101120000', keyEpoch: 2 }] } as VaultModel;
    const p = nightlyVaultPlan(v, owner, '20261205');
    expect(p.write?.leavers).toEqual([{ personKey: 'pNew', leftAt: '20261101120000', keyEpoch: 2 }]);
    expect(nightlyVaultPlan({ ...v, leavers: p.write?.leavers ?? [] } as VaultModel, owner, '20261205').write).toBeUndefined();
  });
});

describe('trustee change nightly end (§15.2)', () => {
  const NOW = Date.UTC(2026, 11, 5);
  const DAY = 86_400_000;
  const c = { state: 'open', oldBackupKeyId: 'b1' };

  it('expires an open change after 7 days and cancels one of a replaced backup key', () => {
    expect(trusteeChangeNightlyEnd(c, NOW - DAY, NOW, 'b1')).toBeUndefined();
    expect(trusteeChangeNightlyEnd(c, NOW - 8 * DAY, NOW, 'b1')).toBe('expired');
    expect(trusteeChangeNightlyEnd(c, Number.NaN, NOW, 'b1')).toBe('expired');
    expect(trusteeChangeNightlyEnd(c, NOW - DAY, NOW, 'b2')).toBe('cancelled');
    expect(trusteeChangeNightlyEnd(c, NOW - 8 * DAY, NOW, 'b2')).toBe('cancelled');
    expect(trusteeChangeNightlyEnd(c, NOW - DAY, NOW, undefined)).toBe('cancelled');
    expect(trusteeChangeNightlyEnd({ ...c, state: 'done' }, NOW - 8 * DAY, NOW, 'b2')).toBeUndefined();
  });
});
