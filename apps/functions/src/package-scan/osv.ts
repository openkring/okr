// apps/functions/src/package-scan/osv.ts
//
// Pure helpers for the npm package check against OSV.dev (spec 1.199): version order, the fixed version of an
// advisory, its severity and the sort of the findings. No network, no Firestore.

import type { PackageFinding, Severity } from '@okr/aoc-util';

export interface OsvVuln {
  id?: string;
  aliases?: string[];
  summary?: string;
  database_specific?: { severity?: string };
  affected?: {
    package?: { ecosystem?: string; name?: string };
    ranges?: { type?: string; events?: Record<string, string>[] }[];
  }[];
}

const SEVERITY_ORDER: Severity[] = ['CRITICAL', 'HIGH', 'MODERATE', 'LOW', 'unknown'];

function splitVersion(v: string): { core: number[]; pre: string[] } {
  const noBuild = v.replace(/^v/, '').split('+')[0];
  const dash = noBuild.indexOf('-');
  const core = (dash < 0 ? noBuild : noBuild.slice(0, dash)).split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pre = dash < 0 ? [] : noBuild.slice(dash + 1).split('.');
  return { core, pre };
}

/** Semver order: numeric core, a prerelease is below its release. Returns <0, 0 or >0. */
export function compareVersions(a: string, b: string): number {
  const x = splitVersion(a);
  const y = splitVersion(b);
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d !== 0) return d;
  }
  if (x.pre.length === 0 && y.pre.length === 0) return 0;
  if (x.pre.length === 0) return 1;
  if (y.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      const d = Number(p) - Number(q);
      if (d !== 0) return d;
    } else if (pn !== qn) return pn ? -1 : 1;
    else if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/** The smallest `fixed` version above `installed` among the npm entries of this package; undefined when none. */
export function fixedVersion(vuln: OsvVuln, name: string, installed: string): string | undefined {
  let best: string | undefined;
  for (const a of vuln.affected ?? []) {
    if (a.package?.ecosystem !== 'npm' || a.package?.name !== name) continue;
    for (const r of a.ranges ?? []) {
      if (r.type !== 'SEMVER' && r.type !== 'ECOSYSTEM') continue;
      for (const e of r.events ?? []) {
        const fixed = e['fixed'];
        if (typeof fixed !== 'string' || compareVersions(fixed, installed) <= 0) continue;
        if (best === undefined || compareVersions(fixed, best) < 0) best = fixed;
      }
    }
  }
  return best;
}

export function severityOf(vuln: OsvVuln): Severity {
  const s = vuln.database_specific?.severity?.toUpperCase();
  return s === 'CRITICAL' || s === 'HIGH' || s === 'MODERATE' || s === 'LOW' ? s : 'unknown';
}

/** CRITICAL first, unknown last; equal severity by package name. */
export function sortFindings(findings: PackageFinding[]): PackageFinding[] {
  return [...findings].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.package.localeCompare(b.package));
}

export function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}
