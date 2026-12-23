import { describe, expect, it } from 'vitest';

import { canUseFlightTracker } from './flighttracker-access.util';

describe('canUseFlightTracker', () => {
  it('admits a registered user of bkg', () => {
    expect(canUseFlightTracker({ roles: { registered: true }, tenants: ['bkg'] })).toBe(true);
  });

  it('refuses a registered or privileged user of another tenant', () => {
    expect(canUseFlightTracker({ roles: { registered: true }, tenants: ['scs'] })).toBe(false);
    expect(canUseFlightTracker({ roles: { privileged: true }, tenants: ['scs'] })).toBe(false);
  });

  it('admits content admins and admins of every tenant', () => {
    expect(canUseFlightTracker({ roles: { contentAdmin: true }, tenants: ['scs'] })).toBe(true);
    expect(canUseFlightTracker({ roles: { admin: true }, tenants: ['kring'] })).toBe(true);
  });

  it('refuses a missing user, and a bkg user without any role', () => {
    expect(canUseFlightTracker(undefined)).toBe(false);
    expect(canUseFlightTracker({ roles: {}, tenants: ['bkg'] })).toBe(false);
  });
});
