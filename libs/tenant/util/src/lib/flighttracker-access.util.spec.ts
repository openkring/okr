import { describe, expect, it } from 'vitest';

import { canUseFlightTracker } from './flighttracker-access.util';

describe('canUseFlightTracker', () => {
  it('admits a registered user of any tenant', () => {
    expect(canUseFlightTracker({ roles: { registered: true }, tenants: ['bkg'] })).toBe(true);
    expect(canUseFlightTracker({ roles: { registered: true }, tenants: ['scs'] })).toBe(true);
  });

  it('admits the higher roles', () => {
    expect(canUseFlightTracker({ roles: { privileged: true }, tenants: ['scs'] })).toBe(true);
    expect(canUseFlightTracker({ roles: { contentAdmin: true }, tenants: ['scs'] })).toBe(true);
    expect(canUseFlightTracker({ roles: { admin: true }, tenants: ['kring'] })).toBe(true);
  });

  it('refuses a missing user, and a user without any role', () => {
    expect(canUseFlightTracker(undefined)).toBe(false);
    expect(canUseFlightTracker({ roles: {}, tenants: ['bkg'] })).toBe(false);
  });
});
