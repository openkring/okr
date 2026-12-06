import { describe, expect, it } from 'vitest';

import { packageFindingsToReport } from './package-scan.util';

describe('packageFindingsToReport', () => {
  it('builds one report row per finding and shortens long function lists', () => {
    const rows = packageFindingsToReport([
      { package: 'a', version: '1.0.0', id: 'GHSA-1', cves: ['CVE-2026-1'], severity: 'HIGH', summary: 'Prototype pollution', fixedIn: '1.0.1', functions: ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7'] },
    ]);
    expect(rows).toEqual([{ id: 'a@1.0.0:GHSA-1', title: 'a 1.0.0 → 1.0.1', detail: 'HIGH · CVE-2026-1 · Prototype pollution · f1, f2, f3, f4, f5 +2' }]);
  });

  it('falls back to the advisory id when there is no CVE and shows all of up to five functions', () => {
    const rows = packageFindingsToReport([
      { package: 'b', version: '2.0.0', id: 'GHSA-2', cves: [], severity: 'LOW', summary: 'S', fixedIn: '2.0.1', functions: ['f1', 'f2'] },
    ]);
    expect(rows[0].detail).toBe('LOW · GHSA-2 · S · f1, f2');
  });

  it('joins several CVEs', () => {
    const rows = packageFindingsToReport([
      { package: 'c', version: '3.0.0', id: 'GHSA-3', cves: ['CVE-1', 'CVE-2'], severity: 'unknown', summary: 'S', fixedIn: '3.0.1', functions: ['f'] },
    ]);
    expect(rows[0].detail).toBe('unknown · CVE-1, CVE-2 · S · f');
  });
});
