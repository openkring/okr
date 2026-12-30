import { describe, it, expect, beforeEach, vi } from 'vitest';
import { OrgModel } from '@okr/shared-models';

// org.util imports address factories from @okr/subject-address-util, which transitively pulls in
// @ionic/angular. Mock it so these pure-function tests don't load Ionic ES modules.
vi.mock('@okr/subject-address-util', () => ({
  createFavoriteEmailAddress: vi.fn(),
  createFavoritePhoneAddress: vi.fn(),
  createFavoritePostalAddress: vi.fn(),
  createFavoriteWebAddress: vi.fn(),
}));

import { getOrgIndex, getOrgIndexInfo, orgDateCandidates } from './org.util';

describe('Org Utils', () => {
  const tenantId = 'tenant-1';
  let org: OrgModel;

  beforeEach(() => {
    org = new OrgModel(tenantId);
    org.okey = 'org-key-1';
    org.name = 'Test Org';
    org.type = 'association';
    org.favZipCode = '8000';
    org.dateOfFoundation = '19990101';
    org.tags = 'test,org';
  });

  describe('getOrgIndex', () => {
    it('builds an index from name, zip, type and dateOfFoundation', () => {
      expect(getOrgIndex(org)).toBe('n:Test Org z:8000 ot:association dof:19990101');
    });

    it('skips empty values', () => {
      org.favZipCode = '';
      expect(getOrgIndex(org)).toBe('n:Test Org ot:association dof:19990101');
    });
  });

  describe('getOrgIndexInfo', () => {
    it('describes the index structure', () => {
      expect(getOrgIndexInfo()).toBe('n:name z:zipCode ot:orgType dof:dateOfFoundation');
    });
  });
});

describe('orgDateCandidates', () => {
  const org = (okey: string, over: Partial<OrgModel>): OrgModel => Object.assign(new OrgModel('scs'), { okey, name: okey }, over);
  const orgs = [
    org('a', { dateOfFoundation: '19990101' }),
    org('b', { dateOfFoundation: '', dateOfLiquidation: '20200630' }),
    org('c', { dateOfFoundation: '20000101', dateOfLiquidation: '99991231' }),
  ];

  it('lists every org with its date of foundation', () => {
    expect(orgDateCandidates(orgs, 'foundation').map((r) => [r.avatarKey, r.name, r.date]))
      .toEqual([['org.a', 'a', '19990101'], ['org.b', 'b', ''], ['org.c', 'c', '20000101']]);
  });

  it('lists only the orgs that were liquidated', () => {
    expect(orgDateCandidates(orgs, 'liquidation').map((r) => [r.id, r.date])).toEqual([['b', '20200630']]);
  });
});
