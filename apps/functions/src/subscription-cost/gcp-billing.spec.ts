import { describe, expect, it } from 'vitest';
import { billingExportTable, buildGcpCostQuery, mapGcpRows } from './gcp-billing';

const FIELDS = [{ name: 'month' }, { name: 'item' }, { name: 'currency' }, { name: 'total' }];
const row = (...v: (string | null)[]) => ({ f: v.map(x => ({ v: x })) });

describe('gcp-billing', () => {
  it('builds the table name from a dashed billing account id', () => {
    expect(billingExportTable('my-proj', '01ABCD-234EFG-567HIJ')).toBe('my-proj.billing_export.gcp_billing_export_v1_01ABCD_234EFG_567HIJ');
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
});
