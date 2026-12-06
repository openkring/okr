import { describe, expect, it } from 'vitest';
import { ContractModel } from '@okr/shared-models';
import { billingExportTable, buildGcpCostQuery, mapGcpRows, parseBillingAccounts, selectSyncableContracts, selectTenantContracts } from './gcp-billing';

const FIELDS = [{ name: 'month' }, { name: 'item' }, { name: 'currency' }, { name: 'total' }];
const row = (...v: (string | null)[]) => ({ f: v.map(x => ({ v: x })) });

describe('gcp-billing', () => {
  it('builds the table name from a dashed billing account id', () => {
    expect(billingExportTable('my-proj', '01A2B3-C4D5E6-F7A8B9')).toBe('my-proj.billing_export.gcp_billing_export_v1_01A2B3_C4D5E6_F7A8B9');
  });

  it('accepts a dashed billing account id', () => {
    expect(() => billingExportTable('my-proj', '01a2b3-c4d5e6-f7a8b9')).not.toThrow();
  });

  it('rejects a billing account id that is not XXXXXX-XXXXXX-XXXXXX', () => {
    for (const bad of ['01A2B3-C4D5E6-F7A8B9` WHERE 1=1 --', '', '01A2B3C4D5E6F7A8B9', '01A2B3-C4D5E6-F7A8B9-', '01ABCD-234EFG-567HIJ']) {
      expect(() => billingExportTable('my-proj', bad)).toThrow('invalid billing account id');
    }
  });

  it('rejects a project id that is not a GCP project id', () => {
    expect(() => billingExportTable('p`; DROP', '01A2B3-C4D5E6-F7A8B9')).toThrow('invalid GCP project id');
    expect(() => billingExportTable('', '01A2B3-C4D5E6-F7A8B9')).toThrow('invalid GCP project id');
  });

  it('builds a query parameterised on @months', () => {
    const q = buildGcpCostQuery('p.billing_export.t');
    expect(q).toContain('`p.billing_export.t`');
    expect(q).toContain('UNNEST(@months)');
  });

  it('maps a BigQuery response (fixture) to cent rows incl. credits', () => {
    const rows = mapGcpRows(
      [row('202611', 'Cloud Firestore', 'CHF', '12.345'), row('202611', 'Cloud Functions', 'CHF', '-3.2')],
      FIELDS,
    );
    expect(rows).toEqual([
      { month: '202611', item: 'Cloud Firestore', amountCents: 1235, currency: 'CHF' },
      { month: '202611', item: 'Cloud Functions', amountCents: -320, currency: 'CHF' },
    ]);
  });

  it('rounds -0.004 to 0 and keeps negative credits', () => {
    const rows = mapGcpRows([row('202611', 'A', 'CHF', '-0.004'), row('202611', 'B', 'CHF', '-1.5')], FIELDS);
    expect(rows[0].amountCents + 0).toBe(0);
    expect(rows[1].amountCents).toBe(-150);
  });

  it('a row with total 0 is still mapped (the service exists, cost 0)', () => {
    expect(mapGcpRows([row('202611', 'Cloud Run', 'CHF', '0')], FIELDS)).toEqual([
      { month: '202611', item: 'Cloud Run', amountCents: 0, currency: 'CHF' },
    ]);
  });

  it('maps by schema field names, whatever the column order', () => {
    const fields = [{ name: 'total' }, { name: 'currency' }, { name: 'item' }, { name: 'month' }];
    expect(mapGcpRows([row('1.0', 'USD', 'X', '202610')], fields)).toEqual([
      { month: '202610', item: 'X', amountCents: 100, currency: 'USD' },
    ]);
  });

  describe('billing account allowlist', () => {
    const ACC = '01A2B3-C4D5E6-F7A8B9';
    const contract = (id: string, tenants: string[], account = ACC) => ({
      id,
      contract: Object.assign(new ContractModel(tenants[0] ?? ''), { tenants, subscription: { costSource: 'api', sourceAccountId: account } }),
    });

    it('parses valid triples, ignores invalid ones, empty gives []', () => {
      expect(parseBillingAccounts('bkg:01a2b3-c4d5e6-f7a8b9:c1, scs:AAAAAA-BBBBBB-CCCCCC:c_2')).toEqual([
        { tenantId: 'bkg', billingAccountId: ACC, contractKey: 'c1' },
        { tenantId: 'scs', billingAccountId: 'AAAAAA-BBBBBB-CCCCCC', contractKey: 'c_2' },
      ]);
      expect(parseBillingAccounts(`bkg:${ACC},bkg:nope:c1,:${ACC}:c1,bkg:${ACC}:,bkg:${ACC}:a/b,bkg:${ACC}:c1:x`)).toEqual([]);
      expect(parseBillingAccounts('')).toEqual([]);
      expect(parseBillingAccounts(undefined)).toEqual([]);
    });

    it('syncs only the allowlisted contract id, for the allowlisted tenant', () => {
      const allow = parseBillingAccounts(`bkg:${ACC}:c1`);
      const mine = contract('c1', ['bkg'], '01a2b3-c4d5e6-f7a8b9');
      const foreign = contract('x9', ['scs']);
      const otherAccount = contract('c1', ['bkg'], 'AAAAAA-BBBBBB-CCCCCC');
      expect(selectSyncableContracts([mine, foreign, otherAccount], allow)).toEqual([{ ...mine, tenantId: 'bkg' }]);
      expect(selectSyncableContracts([mine], [])).toEqual([]);
    });

    it("skips a foreign tenant's contract shaped as bkg's (shared or self-detached to ['bkg'])", () => {
      const allow = parseBillingAccounts(`bkg:${ACC}:c1`);
      expect(selectSyncableContracts([contract('x9', ['bkg', 'scs']), contract('x8', ['bkg'])], allow)).toEqual([]);
    });

    it('skips the allowlisted id when its tenants no longer include the allowlisted tenant', () => {
      expect(selectSyncableContracts([contract('c1', ['scs'])], parseBillingAccounts(`bkg:${ACC}:c1`))).toEqual([]);
      expect(selectSyncableContracts([contract('c1', [])], parseBillingAccounts(`bkg:${ACC}:c1`))).toEqual([]);
    });

    it("the admin button syncs only the caller's tenant; the nightly run (no tenant) keeps all", () => {
      const bkg = { ...contract('c1', ['bkg']), tenantId: 'bkg' };
      const scs = { ...contract('c2', ['scs']), tenantId: 'scs' };
      expect(selectTenantContracts([bkg, scs], 'bkg')).toEqual([bkg]);
      expect(selectTenantContracts([bkg, scs], 'kring')).toEqual([]);
      expect(selectTenantContracts([bkg, scs])).toEqual([bkg, scs]);
    });
  });
});
