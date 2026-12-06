import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }));
vi.mock('@okr/shared-util-functions', () => ({ checkOperatorTenant: vi.fn() }));

import { HttpsError } from 'firebase-functions/v2/https';
import { checkOperatorTenant } from '@okr/shared-util-functions';
import { handleCheckFunctionPackages, type PackageScanDeps } from './check-function-packages';

const records = [
  { name: 'f1', packages: [{ name: 'a', version: '1.0.0' }, { name: 'b', version: '2.0.0' }] },
  { name: 'f2', packages: [{ name: 'a', version: '1.0.0' }] },
  { name: 'f3' },
];
const vulns: Record<string, unknown> = {
  'GHSA-1': { id: 'GHSA-1', aliases: ['CVE-2026-1'], summary: 's1', database_specific: { severity: 'HIGH' },
    affected: [{ package: { ecosystem: 'npm', name: 'a' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.0.1' }] }] }] },
  'GHSA-2': { id: 'GHSA-2', summary: 's2', affected: [{ package: { ecosystem: 'npm', name: 'a' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }] }] }] },
};

let fetchCalls: string[] = [];
const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const fakeFetch = (async (url: string, init?: RequestInit) => {
  fetchCalls.push(url);
  if (url.endsWith('/querybatch')) {
    const q = (JSON.parse(String(init?.body)) as { queries: { package: { name: string }; page_token?: string }[] }).queries;
    return json({ results: q.map((x) => {
      if (x.package.name !== 'a') return {};
      return x.page_token ? { vulns: [{ id: 'GHSA-2' }] } : { vulns: [{ id: 'GHSA-1' }], next_page_token: 'p2' };
    }) });
  }
  return json(vulns[url.split('/').pop() as string]);
}) as unknown as typeof fetch;
const failingFetch = (async () => ({ ok: false, status: 503, json: async () => ({}) }) as Response) as unknown as typeof fetch;

const deps = (): PackageScanDeps => ({ fetch: fakeFetch, records: async () => records });
const req = (data: Record<string, unknown>) => ({ auth: { uid: 'op' }, data }) as never;

describe('checkFunctionPackages', () => {
  beforeEach(() => {
    fetchCalls = [];
    vi.mocked(checkOperatorTenant).mockReset().mockResolvedValue('bka');
  });

  it('lists fixable findings with their functions and reports unrecorded records', async () => {
    const r = await handleCheckFunctionPackages(req({}), deps());
    expect(r).toEqual({ checkedFunctions: 3, checkedPackages: 2, unrecorded: ['f3'], findings: [
      { package: 'a', version: '1.0.0', id: 'GHSA-1', cves: ['CVE-2026-1'], severity: 'HIGH', summary: 's1', fixedIn: '1.0.1', functions: ['f1', 'f2'] },
    ] });
    expect(fetchCalls.filter((u) => u.endsWith('/querybatch'))).toHaveLength(2);
  });
  it('checks one function only', async () => {
    const r = await handleCheckFunctionPackages(req({ functionName: 'f2' }), deps());
    expect(r).toMatchObject({ checkedFunctions: 1 });
    expect((r as { findings: { functions: string[] }[] }).findings[0].functions).toEqual(['f2']);
  });
  it('answers not-found for an unknown function', async () => {
    await expect(handleCheckFunctionPackages(req({ functionName: 'nope' }), deps())).rejects.toMatchObject({ code: 'not-found' });
  });
  it('lists names only, without calling OSV', async () => {
    expect(await handleCheckFunctionPackages(req({ listOnly: true }), deps())).toEqual({ functions: ['f1', 'f2', 'f3'] });
    expect(fetchCalls).toHaveLength(0);
  });
  it('stops following a page token that never changes', async () => {
    const calls: string[] = [];
    const stuck = (async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.endsWith('/querybatch')) {
        const q = (JSON.parse(String(init?.body)) as { queries: unknown[] }).queries;
        return json({ results: q.map(() => ({ vulns: [{ id: 'GHSA-1' }], next_page_token: 'same' })) });
      }
      return json(vulns[url.split('/').pop() as string]);
    }) as unknown as typeof fetch;
    await handleCheckFunctionPackages(req({}), { ...deps(), fetch: stuck });
    expect(calls.filter((u) => u.endsWith('/querybatch')).length).toBeLessThanOrEqual(3);
  });
  it('caps the page rounds when the token keeps changing', async () => {
    let n = 0;
    const endless = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/querybatch')) {
        n++;
        const q = (JSON.parse(String(init?.body)) as { queries: unknown[] }).queries;
        return json({ results: q.map(() => ({ next_page_token: `t${n}` })) });
      }
      return json(vulns[url.split('/').pop() as string]);
    }) as unknown as typeof fetch;
    await handleCheckFunctionPackages(req({}), { ...deps(), fetch: endless });
    expect(n).toBeLessThanOrEqual(10);
  });
  it('maps an OSV failure to unavailable', async () => {
    await expect(handleCheckFunctionPackages(req({}), { ...deps(), fetch: failingFetch })).rejects.toMatchObject({ code: 'unavailable' });
  });
  it('propagates the operator refusal', async () => {
    vi.mocked(checkOperatorTenant).mockRejectedValue(new HttpsError('permission-denied', 'operator only'));
    await expect(handleCheckFunctionPackages(req({}), deps())).rejects.toMatchObject({ code: 'permission-denied' });
    expect(fetchCalls).toHaveLength(0);
  });
});
