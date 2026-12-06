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
    const contract = (tenant: string, account: string) => ({
      id: `${tenant}-${account}`,
      contract: Object.assign(new ContractModel(tenant), { subscription: { costSource: 'api', sourceAccountId: account } }),
    });

    it('parses valid pairs, ignores invalid ones, empty gives []', () => {
      expect(parseBillingAccounts('bkg:01a2b3-c4d5e6-f7a8b9, scs:AAAAAA-BBBBBB-CCCCCC')).toEqual([
        { tenantId: 'bkg', billingAccountId: '01A2B3-C4D5E6-F7A8B9' },
        { tenantId: 'scs', billingAccountId: 'AAAAAA-BBBBBB-CCCCCC' },
      ]);
      expect(parseBillingAccounts('bkg:nope,:01A2B3-C4D5E6-F7A8B9,x:01A2B3-C4D5E6-F7A8B9:y')).toEqual([]);
      expect(parseBillingAccounts('')).toEqual([]);
      expect(parseBillingAccounts(undefined)).toEqual([]);
    });

    it("skips another tenant's contract carrying the platform account id, processes the allowed pair", () => {
      const allow = parseBillingAccounts('bkg:01A2B3-C4D5E6-F7A8B9');
      const mine = contract('bkg', '01a2b3-c4d5e6-f7a8b9');
      const foreign = contract('scs', '01A2B3-C4D5E6-F7A8B9');
      const other = contract('bkg', 'AAAAAA-BBBBBB-CCCCCC');
      expect(selectSyncableContracts([mine, foreign, other], allow)).toEqual([mine]);
      expect(selectSyncableContracts([mine], [])).toEqual([]);
    });

    it("the admin button syncs only the caller's tenant; the nightly run (no tenant) keeps all", () => {
      const bkg = contract('bkg', '01A2B3-C4D5E6-F7A8B9');
      const scs = contract('scs', 'AAAAAA-BBBBBB-CCCCCC');
      expect(selectTenantContracts([bkg, scs], 'bkg')).toEqual([bkg]);
      expect(selectTenantContracts([bkg, scs], 'kring')).toEqual([]);
      expect(selectTenantContracts([bkg, scs])).toEqual([bkg, scs]);
    });

    it('skips a contract shared with a second tenant (foreign admin adding the allowlisted tenant)', () => {
      const c = contract('bkg', '01A2B3-C4D5E6-F7A8B9');
      c.contract.tenants = ['bkg', 'scs'];
      expect(selectSyncableContracts([c], parseBillingAccounts('bkg:01A2B3-C4D5E6-F7A8B9'))).toEqual([]);
    });

    it('skips a contract without tenants', () => {
      const c = contract('bkg', '01A2B3-C4D5E6-F7A8B9');
      c.contract.tenants = [];
      expect(selectSyncableContracts([c], parseBillingAccounts('bkg:01A2B3-C4D5E6-F7A8B9'))).toEqual([]);
    });
  });
});
