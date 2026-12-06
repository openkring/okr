// Result types of the callable `checkFunctionPackages` (spec 1.199): the npm packages of the deployed Cloud
// Functions checked against OSV.dev. Shared by the callable (apps/functions) and the AOC card. Pure types.

export type Severity = 'CRITICAL' | 'HIGH' | 'MODERATE' | 'LOW' | 'unknown';

export interface PackageFinding {
  package: string;
  version: string;
  /** the advisory id, e.g. GHSA-xxxx */
  id: string;
  cves: string[];
  severity: Severity;
  summary: string;
  /** the smallest version that fixes it */
  fixedIn: string;
  /** every function whose record carries this exact package@version, sorted */
  functions: string[];
}

export interface PackageScanResult {
  checkedFunctions: number;
  /** the number of distinct name@version pairs sent to OSV */
  checkedPackages: number;
  /** functions whose deploy record has no package list yet */
  unrecorded: string[];
  findings: PackageFinding[];
}
