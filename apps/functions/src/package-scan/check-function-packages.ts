// apps/functions/src/package-scan/check-function-packages.ts
//
// checkFunctionPackages (spec 1.199): the operator asks whether an npm package of a deployed Cloud Function has a
// known vulnerability with a fix. The deploy script records `packages` per function in `function-deploy-state`;
// they are checked against OSV.dev. Only package names and versions leave the platform; nothing is cached.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';

import type { PackageFinding, PackageScanResult } from '@okr/aoc-util';
import { checkOperatorTenant } from '@okr/shared-util-functions';

import { checkRateLimit } from '../matrix-simple/shared';
import { requireAuthUid } from '../uhu/shared';
import { chunk, fixedVersion, severityOf, sortFindings, type OsvVuln } from './osv';

import { onSecureCall } from '../_shared/secure-call';
const OSV = 'https://api.osv.dev/v1';
const BATCH_SIZE = 1000;
const DETAIL_CONCURRENCY = 8;
const UNAVAILABLE = 'OSV.dev ist gerade nicht erreichbar. Versuch es später nochmals.';

export interface DeployRecord {
  name: string;
  packages?: { name: string; version: string }[];
}
export interface PackageScanDeps {
  fetch: typeof fetch;
  /** every `function-deploy-state` record */
  records: () => Promise<DeployRecord[]>;
}

async function readRecords(): Promise<DeployRecord[]> {
  const snap = await getFirestore().collection('function-deploy-state').get();
  return snap.docs.map((d) => ({ name: d.id, packages: (d.data() as { packages?: DeployRecord['packages'] }).packages }));
}

const defaultDeps = (): PackageScanDeps => ({ fetch: (...a) => fetch(...a), records: readRecords });

const MAX_PAGE_ROUNDS = 10;

interface Pair { name: string; version: string }
const keyOf = (p: Pair) => `${p.name}@${p.version}`;

async function osvJson<T>(deps: PackageScanDeps, url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await deps.fetch(url, init);
  } catch {
    throw new HttpsError('unavailable', UNAVAILABLE);
  }
  if (!res.ok) throw new HttpsError('unavailable', UNAVAILABLE);
  return (await res.json()) as T;
}

/** The advisory ids per `name@version`, following OSV's page tokens. */
async function queryIds(deps: PackageScanDeps, pairs: Pair[]): Promise<Map<string, Set<string>>> {
  const ids = new Map<string, Set<string>>(pairs.map((p) => [keyOf(p), new Set<string>()]));
  type Q = { pair: Pair; token?: string };
  let pending: Q[] = pairs.map((pair) => ({ pair }));
  for (let round = 0; pending.length > 0 && round < MAX_PAGE_ROUNDS; round++) {
    const next: Q[] = [];
    for (const part of chunk(pending, BATCH_SIZE)) {
      const queries = part.map((q) => ({ package: { ecosystem: 'npm', name: q.pair.name }, version: q.pair.version, ...(q.token ? { page_token: q.token } : {}) }));
      const body = await osvJson<{ results?: { vulns?: { id: string }[]; next_page_token?: string }[] }>(deps, `${OSV}/querybatch`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ queries }),
      });
      (body.results ?? []).forEach((r, i) => {
        const set = ids.get(keyOf(part[i].pair));
        for (const v of r.vulns ?? []) set?.add(v.id);
        if (r.next_page_token && r.next_page_token !== part[i].token) next.push({ pair: part[i].pair, token: r.next_page_token });
      });
    }
    pending = next;
  }
  return ids;
}

async function fetchVulns(deps: PackageScanDeps, ids: string[]): Promise<Map<string, OsvVuln>> {
  const out = new Map<string, OsvVuln>();
  for (const group of chunk(ids, DETAIL_CONCURRENCY)) {
    const got = await Promise.all(group.map((id) => osvJson<OsvVuln>(deps, `${OSV}/vulns/${encodeURIComponent(id)}`)));
    group.forEach((id, i) => out.set(id, got[i]));
  }
  return out;
}

export async function handleCheckFunctionPackages(
  request: CallableRequest<Record<string, unknown>>,
  deps: PackageScanDeps = defaultDeps(),
): Promise<PackageScanResult | { functions: string[] }> {
  const uid = requireAuthUid(request);
  await checkOperatorTenant(request, 'checkFunctionPackages');
  checkRateLimit(uid, 'checkFunctionPackages', 10);
  const data = (request.data ?? {}) as { functionName?: unknown; listOnly?: unknown };

  const all = await deps.records();
  if (data.listOnly === true) return { functions: all.map((r) => r.name).sort() };

  let records = all;
  if (typeof data.functionName === 'string' && data.functionName) {
    records = all.filter((r) => r.name === data.functionName);
    if (records.length === 0) throw new HttpsError('not-found', 'Diese Funktion ist nicht bekannt.');
  }

  const unrecorded = records.filter((r) => !r.packages).map((r) => r.name).sort();
  const functionsOf = new Map<string, Set<string>>();
  const pairs = new Map<string, Pair>();
  for (const r of records) {
    for (const p of r.packages ?? []) {
      pairs.set(keyOf(p), { name: p.name, version: p.version });
      if (!functionsOf.has(keyOf(p))) functionsOf.set(keyOf(p), new Set());
      functionsOf.get(keyOf(p))?.add(r.name);
    }
  }
  const pairList = [...pairs.values()];
  const result: PackageScanResult = { checkedFunctions: records.length, checkedPackages: pairList.length, unrecorded, findings: [] };
  if (pairList.length === 0) return result;

  const idsByPair = await queryIds(deps, pairList);
  const vulns = await fetchVulns(deps, [...new Set([...idsByPair.values()].flatMap((s) => [...s]))]);

  const findings: PackageFinding[] = [];
  for (const pair of pairList) {
    for (const id of idsByPair.get(keyOf(pair)) ?? []) {
      const vuln = vulns.get(id);
      const fixedIn = vuln ? fixedVersion(vuln, pair.name, pair.version) : undefined;
      if (!vuln || fixedIn === undefined) continue;
      findings.push({
        package: pair.name, version: pair.version, id,
        cves: (vuln.aliases ?? []).filter((a) => a.startsWith('CVE-')),
        severity: severityOf(vuln), summary: vuln.summary ?? '', fixedIn,
        functions: [...(functionsOf.get(keyOf(pair)) ?? [])].sort(),
      });
    }
  }
  result.findings = sortFindings(findings);
  return result;
}

export const checkFunctionPackages = onSecureCall('checkFunctionPackages',
  { cors: true, region: 'europe-west6', enforceAppCheck: true, timeoutSeconds: 120, memory: '256MiB' },
  (request) => handleCheckFunctionPackages(request as CallableRequest<Record<string, unknown>>),
);
