import { describe, expect, it } from 'vitest';
import { loginTenantBadges } from './login-tenants';

describe('loginTenantBadges', () => {
  it('sums the known ledgers per tenant and leaves unknown tenants out', () => {
    const badges = loginTenantBadges(
      [{ uid: 'a', tenants: ['scs'] }, { uid: 'b', tenants: ['bkg'] }, { uid: 'c', tenants: ['scs'] }, { uid: 'd', tenants: ['p13'] }],
      new Map([['a', 2], ['b', 0], ['c', 3], ['d', undefined]]),
    );
    expect(badges).toEqual({ scs: 5, bkg: 0 });
  });
});
