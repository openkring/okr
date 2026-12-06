import { ReportFinding } from '@okr/shared-util-core';

import { PackageFinding } from './package-scan.model';

/** How many functions a report row names before it shortens the list to «+n». */
const MAX_FUNCTIONS_SHOWN = 5;

/** One report row per finding (spec 1.199): package, fix and the functions that carry it. */
export function packageFindingsToReport(findings: readonly PackageFinding[]): ReportFinding[] {
  return findings.map(f => {
    const shown = f.functions.slice(0, MAX_FUNCTIONS_SHOWN).join(', ');
    const more = f.functions.length > MAX_FUNCTIONS_SHOWN ? ` +${f.functions.length - MAX_FUNCTIONS_SHOWN}` : '';
    const ids = f.cves.length > 0 ? f.cves.join(', ') : f.id;
    return {
      id: `${f.package}@${f.version}:${f.id}`,
      title: `${f.package} ${f.version} → ${f.fixedIn}`,
      detail: `${f.severity} · ${ids} · ${f.summary} · ${shown}${more}`,
    };
  });
}
