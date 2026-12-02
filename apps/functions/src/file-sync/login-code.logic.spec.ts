import { describe, expect, it } from 'vitest';

import {
  CODE_ALPHABET, CODE_LENGTH, CODE_LIMIT_PER_HOUR, codeId, decideCreate, decideRedeem, generateCode, normalizeCode, type LoginCodeDoc,
} from './login-code.logic';

const NOW = 1_800_000_000_000;
const stored = (over: Partial<LoginCodeDoc> = {}): LoginCodeDoc => ({ uid: 'u1', tenantId: 'scs', createdAt: NOW - 60_000, expiresAt: NOW + 60_000, ...over });

describe('generateCode / normalizeCode / codeId', () => {
  it('builds XXXX-XXXX from the unambiguous alphabet', () => {
    const code = generateCode();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    for (const c of code.replace('-', '')) expect(CODE_ALPHABET).toContain(c);
    expect(CODE_ALPHABET).not.toMatch(/[01OIL]/);
    expect(CODE_ALPHABET).toHaveLength(31);
  });

  it('uses the random source for every character', () => {
    let i = 0;
    expect(generateCode(() => i++)).toBe('ABCD-EFGH');
  });

  it('accepts the code typed with any case, dashes or blanks', () => {
    expect(normalizeCode(' k7qm-3xrt ')).toBe('K7QM3XRT');
    expect(normalizeCode('K7QM 3XRT')).toBe('K7QM3XRT');
  });

  it('rejects what cannot be a code', () => {
    for (const bad of [undefined, 42, '', 'K7QM-3XR', 'K7QM-3XRTT', 'K7QM-3XR0', 'K7QM-3XRI']) expect(normalizeCode(bad)).toBeUndefined();
    expect(CODE_LENGTH).toBe(8);
  });

  it('stores only a hash, the same for every spelling of the code', () => {
    const id = codeId('K7QM3XRT');
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(id).not.toContain('K7QM');
    expect(codeId(normalizeCode('k7qm-3xrt') as string)).toBe(id);
  });
});

describe('decideCreate', () => {
  const user = { tenants: ['scs'] };
  it('allows a signed-in member of the tenant', () => {
    expect(decideCreate({ uid: 'u1', tenantId: 'scs', userDoc: user, codesLastHour: 0 })).toEqual({ ok: true, tenantId: 'scs' });
  });
  it('refuses without sign-in, tenant, user doc, membership, or over the limit', () => {
    expect(decideCreate({ tenantId: 'scs', userDoc: user, codesLastHour: 0 })).toEqual({ ok: false, code: 'unauthenticated' });
    expect(decideCreate({ uid: 'u1', tenantId: '', userDoc: user, codesLastHour: 0 })).toEqual({ ok: false, code: 'invalid-argument' });
    expect(decideCreate({ uid: 'u1', tenantId: 'scs', codesLastHour: 0 })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideCreate({ uid: 'u1', tenantId: 'scs', userDoc: { tenants: ['scs'], disabled: true }, codesLastHour: 0 })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideCreate({ uid: 'u1', tenantId: 'bka', userDoc: user, codesLastHour: 0 })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideCreate({ uid: 'u1', tenantId: 'scs', userDoc: user, codesLastHour: CODE_LIMIT_PER_HOUR })).toEqual({ ok: false, code: 'resource-exhausted' });
  });
});

describe('decideRedeem', () => {
  const user = { tenants: ['scs'] };
  it('hands out the uid of a fresh code for its tenant', () => {
    expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW, userDoc: user })).toEqual({ ok: true, uid: 'u1' });
  });
  it('an unknown code and a code of another tenant look the same', () => {
    expect(decideRedeem({ tenantId: 'scs', now: NOW, userDoc: user })).toEqual({ ok: false, code: 'not-found' });
    expect(decideRedeem({ stored: stored(), tenantId: 'bka', now: NOW, userDoc: user })).toEqual({ ok: false, code: 'not-found' });
  });
  it('refuses an expired code, at the expiry instant too', () => {
    expect(decideRedeem({ stored: stored({ expiresAt: NOW }), tenantId: 'scs', now: NOW, userDoc: user })).toEqual({ ok: false, code: 'deadline-exceeded' });
  });
  it('refuses a user that is gone, disabled, or no longer in the tenant', () => {
    expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW, userDoc: { tenants: ['scs'], disabled: true } })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW, userDoc: user, authDisabled: true })).toEqual({ ok: false, code: 'permission-denied' });
    expect(decideRedeem({ stored: stored(), tenantId: 'scs', now: NOW, userDoc: { tenants: ['bka'] } })).toEqual({ ok: false, code: 'permission-denied' });
  });
  it('refuses a missing tenant id', () => {
    expect(decideRedeem({ stored: stored(), tenantId: undefined, now: NOW, userDoc: user })).toEqual({ ok: false, code: 'invalid-argument' });
  });
});
