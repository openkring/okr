import '@angular/compiler'; // @okr/shared-util-core's barrel still loads Angular code
import { describe, expect, it } from 'vitest';
import { ResponsibilityModel, UserKeysModel, VaultModel, AvatarInfo } from '@okr/shared-models';
import { addDuration } from '@okr/shared-util-core';
import { endHandover, isNewKeys, planMembershipChange, vaultGroupHolderUnsupported, vaultMembersOfResponsibility } from './membership';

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
  it('true when replaced after the last share and within 7 days', () => {
    expect(isNewKeys(keys('20261203101500'), '20261201090000', TODAY)).toBe(true);
    expect(isNewKeys(keys('20261203101500'), undefined, TODAY)).toBe(true);
  });
  it('boundary: exactly 7 days is inclusive, 8 days is not', () => {
    expect(isNewKeys(keys('20261127000000'), undefined, TODAY)).toBe(true);
    expect(isNewKeys(keys('20261126235959'), undefined, TODAY)).toBe(false);
  });
  it('false when never replaced, older than the share, or older than 7 days', () => {
    expect(isNewKeys(keys(''), undefined, TODAY)).toBe(false);
    expect(isNewKeys(keys('20261203101500'), '20261203120000', TODAY)).toBe(false);
    expect(isNewKeys(keys('20261120101500'), undefined, TODAY)).toBe(false);
  });
});
