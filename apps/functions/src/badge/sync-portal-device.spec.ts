import { describe, expect, it, vi } from 'vitest';

vi.mock('../matrix-simple/push', () => ({ removeMatrixPushers: vi.fn() }));

import { idTokensOf, MAX_PORTAL_ACCOUNTS, portalAccountTenant, portalSyncPlan } from './sync-portal-device';

describe('portalSyncPlan', () => {
  it('syncs the caller and the proven accounts once', () => {
    expect(portalSyncPlan('me', ['a', 'me', 'a', ''], [])).toEqual({ sync: ['me', 'a'], remove: [] });
  });
  it('a sign-out wins over a sync', () => {
    expect(portalSyncPlan('me', ['a', 'b'], ['b'])).toEqual({ sync: ['me', 'a'], remove: ['b'] });
  });
});

describe('idTokensOf', () => {
  it('keeps non-empty strings, de-duplicated and capped', () => {
    expect(idTokensOf(['x', 'x', '', 3, null, 'y'])).toEqual(['x', 'y']);
    expect(idTokensOf('x')).toEqual([]);
    expect(idTokensOf(Array.from({ length: 80 }, (_, i) => `t${i}`))).toHaveLength(MAX_PORTAL_ACCOUNTS);
  });
});

describe('portalAccountTenant', () => {
  it('is the first tenant of a live account', () => {
    expect(portalAccountTenant({ tenants: ['bkg'] })).toBe('bkg');
  });
  it('is undefined for an archived, missing or tenant-less account', () => {
    expect(portalAccountTenant({ tenants: ['bkg'], isArchived: true })).toBeUndefined();
    expect(portalAccountTenant(undefined)).toBeUndefined();
    expect(portalAccountTenant({ tenants: [] })).toBeUndefined();
  });
});
