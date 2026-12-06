import { describe, expect, it } from 'vitest';
import type { PackageFinding, Severity } from '@okr/aoc-util';
import { chunk, compareVersions, fixedVersion, severityOf, sortFindings } from './osv';

describe('osv', () => {
  it('compares versions numerically with prerelease below release', () => {
    expect(compareVersions('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareVersions('1.2.3-beta.1', '1.2.3')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
  });
  it('takes the smallest fixed version above the installed one', () => {
    const vuln = { affected: [
      { package: { ecosystem: 'npm', name: 'a' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.0.5' }, { introduced: '2.0.0' }, { fixed: '2.1.1' }] }] },
      { package: { ecosystem: 'PyPI', name: 'a' }, ranges: [{ type: 'ECOSYSTEM', events: [{ fixed: '2.0.1' }] }] },
    ] };
    expect(fixedVersion(vuln, 'a', '2.0.3')).toBe('2.1.1');
    expect(fixedVersion(vuln, 'a', '3.0.0')).toBeUndefined();
  });
  it('ignores GIT ranges whose fixed is a commit id', () => {
    const vuln = { affected: [{ package: { ecosystem: 'npm', name: 'a' }, ranges: [{ type: 'GIT', events: [{ introduced: '0' }, { fixed: '9f3e2a1b4c5d' }] }] }] };
    expect(fixedVersion(vuln, 'a', '1.0.0')).toBeUndefined();
  });
  it('reads GHSA severity and falls back to unknown', () => {
    expect(severityOf({ database_specific: { severity: 'moderate' } })).toBe('MODERATE');
    expect(severityOf({})).toBe('unknown');
  });
  it('sorts by severity, then package', () => {
    const f = (package_: string, severity: Severity) => ({ package: package_, severity }) as PackageFinding;
    expect(sortFindings([f('b', 'LOW'), f('z', 'CRITICAL'), f('a', 'LOW'), f('c', 'unknown')]).map((x) => x.package))
      .toEqual(['z', 'a', 'b', 'c']);
  });
  it('chunks', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});
