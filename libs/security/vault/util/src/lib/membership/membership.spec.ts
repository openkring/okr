import '@angular/compiler'; // @okr/shared-util-core's barrel still loads Angular code
import { describe, expect, it } from 'vitest';
import { ResponsibilityModel, UserKeysModel, VaultModel, AvatarInfo } from '@okr/shared-models';
import { addDuration } from '@okr/shared-util-core';
import {
  appendLeavers, leaverHintItems, pruneLeavers, removeLeaver, confirmNeedsFingerprint, endHandover, handoverWindowEnded, isNewKeys, leaversBetween, pendingMembersOf, planMembershipChange, recoveryRequesterNewKeys, rotationRecipients, shareGranterAllowed, shareGranterNeedsTrustees, vaultGroupHolderUnsupported,
  vaultMembersOfResponsibility,
} from './membership';

const TODAY = '20261204';
const addDays = (d: string, n: number): string => addDuration(d, { days: n });

function avatar(key: string, modelType: 'person' | 'group' = 'person'): AvatarInfo {
  return { key, name1: '', name2: '', modelType, type: '', subType: '', label: '' };
}
function resp(over: Partial<ResponsibilityModel> & { holder?: string; delegate?: string; delegateValidFrom?: string }): ResponsibilityModel {
  const r = new ResponsibilityModel('scs');
  r.responsibleAvatar = over.holder ? avatar(over.holder) : undefined;
  if (over.delegate) r.delegateAvatar = avatar(over.delegate);
  Object.assign(r, { validFrom: over.validFrom ?? '', validTo: over.validTo ?? '' });
  if (over.delegateValidTo) r.delegateValidTo = over.delegateValidTo;
  if (over.delegateValidFrom) r.delegateValidFrom = over.delegateValidFrom;
  return r;
}
function vault(over: Partial<VaultModel> = {}): VaultModel {
  return Object.assign(new VaultModel('scs'), over);
}

describe('vaultMembersOfResponsibility', () => {
  it('returns responsible and active delegate', () => {
    expect(vaultMembersOfResponsibility(resp({ holder: 'A', delegate: 'D' }), TODAY)).toEqual(['A', 'D']);
  });
  it('skips an expired delegate', () => {
    expect(vaultMembersOfResponsibility(resp({ holder: 'A', delegate: 'D', delegateValidTo: '20261101' }), TODAY)).toEqual(['A']);
  });
  it('is empty when the office ended yesterday', () => {
    expect(vaultMembersOfResponsibility(resp({ holder: 'A', validTo: '20261203' }), TODAY)).toEqual([]);
  });
  it('validFrom set with open validTo is a member', () => {
    expect(vaultMembersOfResponsibility(resp({ holder: 'A', validFrom: '20260101' }), TODAY)).toEqual(['A']);
  });
  it('validTo is inclusive', () => {
    expect(vaultMembersOfResponsibility(resp({ holder: 'A', validTo: TODAY }), TODAY)).toEqual(['A']);
  });
  it('validFrom is inclusive and a future validFrom is not yet a member', () => {
    expect(vaultMembersOfResponsibility(resp({ holder: 'A', validFrom: TODAY }), TODAY)).toEqual(['A']);
    expect(vaultMembersOfResponsibility(resp({ holder: 'A', validFrom: '20261205' }), TODAY)).toEqual([]);
  });
  it('delegate window: open end, inclusive end, past end', () => {
    expect(vaultMembersOfResponsibility(resp({ holder: 'A', delegate: 'D', delegateValidFrom: '20261101' }), TODAY)).toEqual(['A', 'D']);
    expect(vaultMembersOfResponsibility(resp({ holder: 'A', delegate: 'D', delegateValidTo: TODAY }), TODAY)).toEqual(['A', 'D']);
    expect(vaultMembersOfResponsibility(resp({ holder: 'A', delegate: 'D', delegateValidTo: '20261203' }), TODAY)).toEqual(['A']);
  });
  it('is empty for a group holder', () => {
    const r = resp({});
    r.responsibleAvatar = avatar('G', 'group');
    expect(vaultMembersOfResponsibility(r, TODAY)).toEqual([]);
    expect(vaultGroupHolderUnsupported(r)).toBe(true);
    expect(vaultGroupHolderUnsupported(resp({ holder: 'A' }))).toBe(false);
  });
});

describe('planMembershipChange', () => {
  it('A to B opens a 14-day handover keeping A', () => {
    const p = planMembershipChange({ vault: vault({ memberPersonKeys: ['A'] }), before: resp({ holder: 'A' }), after: resp({ holder: 'B' }), today: TODAY, addDays });
    expect(p.memberPersonKeys.sort()).toEqual(['A', 'B']);
    expect(p.handoverFrom).toBe('A');
    expect(p.handoverUntil).toBe('20261218');
    expect(p.deleteShares).toEqual([]);
    expect(p.needsRotation).toBe(false);
  });
  it('still keeps A when B has no keys (plan is independent of keys)', () => {
    const p = planMembershipChange({ vault: vault({ memberPersonKeys: ['A'] }), before: resp({ holder: 'A' }), after: resp({ holder: 'B' }), today: TODAY, addDays });
    expect(p.memberPersonKeys).toContain('A');
  });
  it('removed delegate loses share and triggers rotation', () => {
    const p = planMembershipChange({ vault: vault({ memberPersonKeys: ['A', 'D'] }), before: resp({ holder: 'A', delegate: 'D' }), after: resp({ holder: 'A', delegateValidTo: '20261101', delegate: 'D' }), today: TODAY, addDays });
    expect(p.memberPersonKeys).toEqual(['A']);
    expect(p.deleteShares).toEqual(['D']);
    expect(p.needsRotation).toBe(true);
  });
  it('removed responsible without successor is deleted with rotation', () => {
    const p = planMembershipChange({ vault: vault({ memberPersonKeys: ['A'] }), before: resp({ holder: 'A' }), after: resp({}), today: TODAY, addDays });
    expect(p.memberPersonKeys).toEqual([]);
    expect(p.deleteShares).toEqual(['A']);
    expect(p.needsRotation).toBe(true);
    expect(p.handoverFrom).toBe('');
  });
  it('responsibility deleted removes everyone', () => {
    const p = planMembershipChange({ vault: vault({ memberPersonKeys: ['A', 'D'] }), before: resp({ holder: 'A', delegate: 'D' }), after: undefined, today: TODAY, addDays });
    expect(p.memberPersonKeys).toEqual([]);
    expect(p.deleteShares.sort()).toEqual(['A', 'D']);
  });
  it('is idempotent for an unchanged responsibility', () => {
    const r = resp({ holder: 'A', delegate: 'D' });
    const p = planMembershipChange({ vault: vault({ memberPersonKeys: ['A', 'D'] }), before: r, after: r, today: TODAY, addDays });
    expect(p.memberPersonKeys.sort()).toEqual(['A', 'D']);
    expect(p.deleteShares).toEqual([]);
    expect(p.needsRotation).toBe(false);
  });
  it('a second change keeps the existing window', () => {
    const v = vault({ memberPersonKeys: ['A', 'B'], handoverFrom: 'A', handoverUntil: '20261210' });
    const p = planMembershipChange({ vault: v, before: resp({ holder: 'B' }), after: resp({ holder: 'B', delegate: 'D' }), today: TODAY, addDays });
    expect(p.handoverFrom).toBe('A');
    expect(p.handoverUntil).toBe('20261210');
    expect(p.memberPersonKeys.sort()).toEqual(['A', 'B', 'D']);
  });
  it('outgoing becoming responsible again clears the window', () => {
    const v = vault({ memberPersonKeys: ['A', 'B'], handoverFrom: 'A', handoverUntil: '20261210' });
    const p = planMembershipChange({ vault: v, before: resp({ holder: 'B' }), after: resp({ holder: 'A' }), today: TODAY, addDays });
    expect(p.handoverFrom).toBe('');
    expect(p.handoverUntil).toBe('');
    expect(p.memberPersonKeys).toEqual(['A']);
    expect(p.deleteShares).toEqual(['B']);
  });
});

describe('planMembershipChange (successor and window edge cases)', () => {
  it('a named successor with a future validFrom still opens the window', () => {
    const p = planMembershipChange({ vault: vault({ memberPersonKeys: ['A'] }), before: resp({ holder: 'A' }), after: resp({ holder: 'B', validFrom: '20261211' }), today: TODAY, addDays });
    expect(p.memberPersonKeys).toEqual(['A']);
    expect(p.handoverFrom).toBe('A');
    expect(p.handoverUntil).toBe('20261218');
    expect(p.deleteShares).toEqual([]);
  });
  it('outgoing becoming active delegate clears the window', () => {
    const v = vault({ memberPersonKeys: ['A', 'B'], handoverFrom: 'A', handoverUntil: '20261210' });
    const p = planMembershipChange({ vault: v, before: resp({ holder: 'B' }), after: resp({ holder: 'B', delegate: 'A' }), today: TODAY, addDays });
    expect(p.handoverFrom).toBe('');
    expect(p.memberPersonKeys.sort()).toEqual(['A', 'B']);
    expect(endHandover(vault({ memberPersonKeys: p.memberPersonKeys }), 'expired').deleteShares).toEqual([]);
  });
  it('open window and responsibility deleted removes everyone', () => {
    const v = vault({ memberPersonKeys: ['A', 'B'], handoverFrom: 'A', handoverUntil: '20261210' });
    const p = planMembershipChange({ vault: v, before: resp({ holder: 'B' }), after: undefined, today: TODAY, addDays });
    expect(p.memberPersonKeys).toEqual([]);
    expect(p.deleteShares.sort()).toEqual(['A', 'B']);
    expect(p.handoverFrom).toBe('');
    expect(p.needsRotation).toBe(true);
  });
});

describe('endHandover', () => {
  const v = vault({ memberPersonKeys: ['A', 'B'], handoverFrom: 'A', handoverUntil: '20261218' });
  it.each(['confirmed', 'expired'] as const)('%s removes the outgoing holder', reason => {
    expect(endHandover(v, reason)).toEqual({ memberPersonKeys: ['B'], deleteShares: ['A'], needsRotation: true, handoverFrom: '', handoverUntil: '' });
  });
  it('is a no-op without an open window', () => {
    const w = vault({ memberPersonKeys: ['B'] });
    expect(endHandover(w, 'expired')).toEqual({ memberPersonKeys: ['B'], deleteShares: [], needsRotation: false, handoverFrom: '', handoverUntil: '' });
  });
});

describe('isNewKeys', () => {
  const keys = (at: string): UserKeysModel => Object.assign(new UserKeysModel('scs'), { keysReplacedAt: at });
  it('true when replaced after the last share, or with no share in this vault, however long ago', () => {
    expect(isNewKeys(keys('20261203101500'), '20261201090000', TODAY)).toBe(true);
    expect(isNewKeys(keys('20261001101500'), '20260901090000', TODAY)).toBe(true);
    expect(isNewKeys(keys('20261120101500'), undefined, TODAY)).toBe(true);
  });
  it('true when replaced within the last 7 days, even before the last share (R26(1): «or»)', () => {
    expect(isNewKeys(keys('20261203101500'), '20261203120000', TODAY)).toBe(true);
  });
  it('boundary when replaced before the last share: exactly 7 days is inclusive, 8 days is not', () => {
    expect(isNewKeys(keys('20261127000000'), '20261202000000', TODAY)).toBe(true);
    expect(isNewKeys(keys('20261126235959'), '20261202000000', TODAY)).toBe(false);
  });
  it('false when never replaced, or replaced more than 7 days ago and before the last share', () => {
    expect(isNewKeys(keys(''), undefined, TODAY)).toBe(false);
    expect(isNewKeys(keys(''), '20260901090000', TODAY)).toBe(false);
    expect(isNewKeys(keys('20261001101500'), '20261101090000', TODAY)).toBe(false);
  });
});

describe('confirmNeedsFingerprint (§6.2 «later than their last share, or within the last 7 days»)', () => {
  const keys = (at: string): UserKeysModel => Object.assign(new UserKeysModel('scs'), { keysReplacedAt: at });
  it('true for keys replaced after the last share, however long ago', () => {
    expect(confirmNeedsFingerprint(keys('20261001101500'), '20260901090000', TODAY)).toBe(true);
  });
  it('(a) true for keys replaced within the last 7 days but BEFORE the last share', () => {
    expect(confirmNeedsFingerprint(keys('20261202101500'), '20261203090000', TODAY)).toBe(true);
  });
  it('(b) true with no share in this vault and keys replaced more than 7 days ago', () => {
    expect(confirmNeedsFingerprint(keys('20261001101500'), undefined, TODAY)).toBe(true);
    expect(confirmNeedsFingerprint(keys('20261203101500'), undefined, TODAY)).toBe(true);
  });
  it('false for keys never replaced, or replaced more than 7 days ago and before the last share', () => {
    expect(confirmNeedsFingerprint(keys(''), '20260901090000', TODAY)).toBe(false);
    expect(confirmNeedsFingerprint(keys(''), undefined, TODAY)).toBe(false);
    expect(confirmNeedsFingerprint(keys('20261001101500'), '20261101090000', TODAY)).toBe(false);
  });
});

describe('pendingMembersOf', () => {
  const v = vault({ memberPersonKeys: ['A', 'B', 'C', 'D', 'A'], keyEpoch: 3 });
  it('lists members without a share, with a share of another epoch, or with a share older than their new keys', () => {
    const pending = pendingMembersOf(
      v,
      { A: { keyEpoch: 3, at: '20261201000000' }, C: { keyEpoch: 2, at: '20261101000000' }, D: { keyEpoch: 3, at: '20261101000000' } },
      { D: '20261102000000' },
    );
    expect(pending).toEqual([
      { personKey: 'B', lastShareAt: '' },
      { personKey: 'C', lastShareAt: '20261101000000' },
      { personKey: 'D', lastShareAt: '20261101000000' },
    ]);
  });
  it('a member whose share is newer than their keys is not pending', () => {
    expect(pendingMembersOf(vault({ memberPersonKeys: ['A'], keyEpoch: 1 }), { A: { keyEpoch: 1, at: '20261201000000' } }, { A: '20261101000000' })).toEqual([]);
  });
});

describe('handoverWindowEnded / rotationRecipients / leaversBetween', () => {
  it('the window includes its last day; a malformed end counts as ended; no handover never ends', () => {
    expect(handoverWindowEnded(vault({ handoverFrom: 'A', handoverUntil: TODAY }), TODAY)).toBe(false);
    expect(handoverWindowEnded(vault({ handoverFrom: 'A', handoverUntil: '20261203' }), TODAY)).toBe(true);
    expect(handoverWindowEnded(vault({ handoverFrom: 'A', handoverUntil: 'x' }), TODAY)).toBe(true);
    expect(handoverWindowEnded(vault({ handoverFrom: '', handoverUntil: '' }), TODAY)).toBe(false);
  });
  it('rotation shares go to members with a usable share; never to pending persons; the outgoing holder only while the window is open', () => {
    const open = vault({ memberPersonKeys: ['B', 'A', 'C'], handoverFrom: 'A', handoverUntil: '20261210' });
    expect(rotationRecipients(open, ['C'], TODAY)).toEqual(['B', 'A']);
    const ended = vault({ memberPersonKeys: ['B', 'A', 'C'], handoverFrom: 'A', handoverUntil: '20261201' });
    expect(rotationRecipients(ended, ['C'], TODAY)).toEqual(['B']);
  });
  it('leaversBetween lists who dropped out', () => {
    expect(leaversBetween(['A', 'B', 'C'], ['B'])).toEqual(['A', 'C']);
    expect(leaversBetween(['A'], ['A', 'B'])).toEqual([]);
  });
});

describe('shareGranterAllowed (C1: who may hand me this vault\'s key)', () => {
  const vault = { memberPersonKeys: ['me', 'm2'], handoverFrom: 'old', createdBy: 'adm' };
  const ok = (granter: string, shareEpoch = 2, trustees: string[] = []) => shareGranterAllowed({ granter, me: 'me', vault, shareEpoch, trustees });

  it('accepts myself, a current member and the outgoing holder of an open handover', () => {
    expect(ok('me')).toBe(true);
    expect(ok('m2')).toBe(true);
    expect(ok('old')).toBe(true);
  });

  it('accepts the creator only for the first key (epoch 1)', () => {
    expect(ok('adm', 1)).toBe(true);
    expect(ok('adm', 2)).toBe(false);
  });

  it('accepts a current trustee (the recoveryShare op writes in the requester\'s name)', () => {
    expect(ok('t1', 3, ['t1', 't2'])).toBe(true);
  });

  it('refuses any other signer of the tenant, and an empty granter', () => {
    expect(ok('mallory', 2, ['t1'])).toBe(false);
    expect(ok('')).toBe(false);
    expect(shareGranterAllowed({ granter: 'old', me: 'me', vault: { ...vault, handoverFrom: '' }, shareEpoch: 2, trustees: [] })).toBe(false);
  });

  it('needs the trustee list only for a granter it cannot place from the vault', () => {
    expect(shareGranterNeedsTrustees({ granter: 'm2', me: 'me', vault, shareEpoch: 2 })).toBe(false);
    expect(shareGranterNeedsTrustees({ granter: 't1', me: 'me', vault, shareEpoch: 2 })).toBe(true);
  });

  it('R36: while the vault awaits its rotation, a share at the current epoch from a leaver counts', () => {
    const v = { memberPersonKeys: ['me', 'm2'], handoverFrom: '', createdBy: 'adm', keyEpoch: 2 };
    const at = (needsRotation: boolean, shareEpoch: number) =>
      shareGranterAllowed({ granter: 'leaver', me: 'me', vault: { ...v, needsRotation }, shareEpoch, trustees: [] });
    expect(at(true, 2)).toBe(true);
    expect(at(false, 2)).toBe(false);
    expect(at(true, 1)).toBe(false);
  });

  it('R37: the creator\'s first-key exception ends once a member left, unless the creator is still a member', () => {
    const v = { memberPersonKeys: ['me', 'm2'], handoverFrom: '', createdBy: 'adm', keyEpoch: 2 };
    expect(shareGranterAllowed({ granter: 'adm', me: 'me', vault: { ...v, needsRotation: false }, shareEpoch: 1, trustees: [] })).toBe(true);
    expect(shareGranterAllowed({ granter: 'adm', me: 'me', vault: { ...v, needsRotation: true }, shareEpoch: 1, trustees: [] })).toBe(false);
    expect(shareGranterAllowed({ granter: 'adm', me: 'me', vault: { ...v, memberPersonKeys: ['me', 'adm'], needsRotation: true }, shareEpoch: 1, trustees: [] })).toBe(true);
  });
});

describe('recoveryRequesterNewKeys (I6)', () => {
  const k = (keysReplacedAt: string) => Object.assign(new UserKeysModel('scs'), { keysReplacedAt });
  it('keys replaced after the request was opened, or within 7 days, are new', () => {
    expect(recoveryRequesterNewKeys(k('20261204100000'), '20261204090000', '20261204')).toBe(true);
    expect(recoveryRequesterNewKeys(k('20261201100000'), '20261204090000', '20261204')).toBe(true);
  });
  it('old keys, first keys and no keys are not', () => {
    expect(recoveryRequesterNewKeys(k('20261001100000'), '20261204090000', '20261204')).toBe(false);
    expect(recoveryRequesterNewKeys(k(''), '20261204090000', '20261204')).toBe(false);
    expect(recoveryRequesterNewKeys(undefined, '20261204090000', '20261204')).toBe(false);
  });
});

describe('leavers (§15)', () => {
  it('appendLeavers keeps 20, drops the oldest, replaces a re-leaver', () => {
    const full = Array.from({ length: 20 }, (_, i) => ({ personKey: 'p' + i, leftAt: `202601${String(i + 1).padStart(2, '0')}120000`, keyEpoch: 1 }));
    const out = appendLeavers(full, ['pNew'], 3, '20261205120000');
    expect(out).toHaveLength(20);
    expect(out.some((l) => l.personKey === 'p0')).toBe(false);
    expect(appendLeavers([{ personKey: 'pA', leftAt: '20260101120000', keyEpoch: 1 }], ['pA'], 2, '20261205120000')).toEqual([{ personKey: 'pA', leftAt: '20261205120000', keyEpoch: 2 }]);
    expect(appendLeavers(undefined, ['x'], 1, '20261205120000')).toHaveLength(1);
  });
  it('pruneLeavers drops entries older than 180 days and malformed ones', () => {
    expect(pruneLeavers([{ personKey: 'a', leftAt: '20260601120000', keyEpoch: 1 }, { personKey: 'b', leftAt: 'x', keyEpoch: 1 }], '20261205')).toEqual([]);
    expect(pruneLeavers([{ personKey: 'c', leftAt: '20260701120000', keyEpoch: 1 }], '20261205')).toHaveLength(1);
    expect(pruneLeavers(undefined, '20261205')).toEqual([]);
  });
  it('removeLeaver removes one person', () => {
    expect(removeLeaver([{ personKey: 'a', leftAt: '20261201120000', keyEpoch: 1 }, { personKey: 'b', leftAt: '20261201120000', keyEpoch: 1 }], 'a').map((l) => l.personKey)).toEqual(['b']);
    expect(removeLeaver(undefined, 'a')).toEqual([]);
  });
  it('leaverHintItems: same/older epoch or edited before leaving', () => {
    const l = [{ personKey: 'pL', leftAt: '20261201120000', keyEpoch: 2 }, { personKey: 'pNone', leftAt: '20261101120000', keyEpoch: 0 }];
    expect(leaverHintItems(l, [
      { okey: 'old', keyEpoch: 2, updatedAt: '20261202120000' },
      { okey: 'seen', keyEpoch: 3, updatedAt: '20261130120000' },
      { okey: 'new', keyEpoch: 3, updatedAt: '20261203120000' },
    ])).toEqual({ pL: ['old', 'seen'] });
  });
});
