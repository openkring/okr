import { describe, expect, it } from 'vitest';

import { portalTenantLink } from './tenant-portal-link';

describe('portalTenantLink', () => {
  it('builds the portal link of a tenant', () => {
    expect(portalTenantLink('scs')).toBe('https://app.kring.ch/t/scs');
    expect(portalTenantLink(' la21staefa ')).toBe('https://app.kring.ch/t/la21staefa');
  });
  it('gives nothing for a missing or malformed id', () => {
    expect(portalTenantLink(undefined)).toBe('');
    expect(portalTenantLink('')).toBe('');
    expect(portalTenantLink('../x')).toBe('');
    expect(portalTenantLink('Scs')).toBe('');
  });
});
