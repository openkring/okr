import axios from 'axios';
import { applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { ContractCollection, type ContractModel } from '@okr/shared-models';
import { addMonths, monthKey } from '@okr/business-subscription-cost-util';
import { zurichStoreDate } from '@okr/shared-util-core';
import { upsertCostEntries } from './upsert-cost-entries';

export interface BigQueryRow {
  f: { v: string | null }[];
}
export interface BigQueryField {
  name: string;
}
export interface GcpCostRow {
  month: string;
  item: string;
  amountCents: number;
  currency: string;
}

const MAX_POLLS = 10;
const POLL_DELAY_MS = 1500;

/** The billing export table of one billing account (dataset `billing_export` lives in the Firebase project). */
export function billingExportTable(projectId: string, billingAccountId: string): string {
  // The table name is interpolated into SQL: fail closed on anything but the two known id formats.
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw new Error('invalid GCP project id');
  if (!/^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$/i.test(billingAccountId)) throw new Error('invalid billing account id');
  return `${projectId}.billing_export.gcp_billing_export_v1_${billingAccountId.replace(/-/g, '_')}`;
}

/** Cost per invoice month, service and currency, credits (negative) included. */
export function buildGcpCostQuery(table: string): string {
  return `SELECT invoice.month AS month, service.description AS item, currency,
       SUM(cost) + SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)) AS total
FROM \`${table}\`
WHERE invoice.month IN UNNEST(@months)
GROUP BY month, item, currency`;
}

/** Rows come as `{ f: [{ v }] }` in schema order; map them by field name. */
export function mapGcpRows(rows: BigQueryRow[], fields: BigQueryField[]): GcpCostRow[] {
  const idx = (name: string) => fields.findIndex(f => f.name === name);
  const [iMonth, iItem, iCurrency, iTotal] = ['month', 'item', 'currency', 'total'].map(idx);
  return rows.map(r => {
    // `+ 0` turns -0 into 0
    const amountCents = Math.round(Number(r.f[iTotal]?.v ?? 0) * 100) + 0;
    return {
      month: r.f[iMonth]?.v ?? '',
      item: r.f[iItem]?.v ?? '',
      amountCents,
      currency: r.f[iCurrency]?.v ?? 'CHF',
    };
  });
}

let token: { value: string; expiresAtMs: number } | null = null;

async function accessToken(): Promise<string> {
  if (token && Date.now() < token.expiresAtMs - 60_000) return token.value;
  const t = await applicationDefault().getAccessToken();
  token = { value: t.access_token, expiresAtMs: Date.now() + t.expires_in * 1000 };
  return token.value;
}

interface QueryResponse {
  jobComplete?: boolean;
  jobReference?: { jobId: string; location?: string };
  schema?: { fields: BigQueryField[] };
  rows?: BigQueryRow[];
  pageToken?: string;
}

function projectIdOfFunctions(): string {
  const id = process.env['GCLOUD_PROJECT'] ?? process.env['GCP_PROJECT'] ?? '';
  if (!id) throw new Error('gcp-billing: no project id (GCLOUD_PROJECT unset)');
  return id;
}

/** Runs the cost query for the given months; waits for the job and follows pagination. */
export async function queryGcpCost(table: string, months: string[]): Promise<GcpCostRow[]> {
  const projectId = projectIdOfFunctions();
  const base = `https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}`;
  const headers = { Authorization: `Bearer ${await accessToken()}` };

  let res = (await axios.post<QueryResponse>(`${base}/queries`, {
    query: buildGcpCostQuery(table),
    useLegacySql: false,
    parameterMode: 'NAMED',
    queryParameters: [{
      name: 'months',
      parameterType: { type: 'ARRAY', arrayType: { type: 'STRING' } },
      parameterValue: { arrayValues: months.map(value => ({ value })) },
    }],
  }, { headers })).data;

  const job = res.jobReference;
  for (let i = 0; res.jobComplete === false; i++) {
    if (!job || i >= MAX_POLLS) throw new Error('gcp-billing: BigQuery job did not complete');
    await new Promise(r => setTimeout(r, POLL_DELAY_MS));
    res = (await axios.get<QueryResponse>(`${base}/queries/${job.jobId}`, {
      headers, params: job.location ? { location: job.location } : {},
    })).data;
  }

  const fields = res.schema?.fields ?? [];
  const out = mapGcpRows(res.rows ?? [], fields);
  let pageToken = res.pageToken;
  while (pageToken && job) {
    const page = (await axios.get<QueryResponse>(`${base}/queries/${job.jobId}`, {
      headers, params: { pageToken, ...(job.location ? { location: job.location } : {}) },
    })).data;
    out.push(...mapGcpRows(page.rows ?? [], page.schema?.fields ?? fields));
    pageToken = page.pageToken;
  }
  return out;
}

export interface BillingAllowance {
  tenantId: string;
  billingAccountId: string;
}

/** `<tenantId>:<billingAccountId>,...`. Invalid pairs are ignored with a warning; empty or unset gives []. */
export function parseBillingAccounts(raw: string | undefined): BillingAllowance[] {
  const out: BillingAllowance[] = [];
  for (const part of (raw ?? '').split(',').map(p => p.trim()).filter(Boolean)) {
    const [tenantId, billingAccountId, ...rest] = part.split(':').map(x => x.trim());
    if (rest.length > 0 || !tenantId || !/^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$/i.test(billingAccountId ?? '')) {
      logger.warn('gcpCostSync: invalid GCP_BILLING_ACCOUNTS entry ignored', { entry: part });
      continue;
    }
    out.push({ tenantId, billingAccountId: billingAccountId.toUpperCase() });
  }
  return out;
}

/**
 * Confused-deputy guard: a contract is synced only when its (tenant, billing account) pair is on the
 * server-side allowlist, so a tenant admin cannot pull another tenant's (or the platform's) costs.
 * The contract must belong to exactly that one tenant: contract rules accept any `tenants[]` that
 * contains the caller's tenant, so `['bkg', 'scs']` written by an scs admin must not pass as bkg's.
 */
export function selectSyncableContracts<T extends { id: string; contract: ContractModel }>(
  contracts: T[], allowlist: BillingAllowance[],
): T[] {
  return contracts.filter(({ id, contract }) => {
    const tenants = contract.tenants ?? [];
    const tenantId = tenants.length === 1 ? tenants[0] : undefined;
    const account = (contract.subscription?.sourceAccountId ?? '').toUpperCase();
    const ok = !!tenantId && allowlist.some(a => a.tenantId === tenantId && a.billingAccountId === account);
    if (!ok) logger.warn('gcpCostSync: contract skipped, billing account not allowed for its tenant', { contractKey: id });
    return ok;
  });
}

/**
 * Limits the sync to one tenant's contracts (the admin button syncs only the caller's tenant).
 * No tenant (the nightly run) keeps every contract.
 */
export function selectTenantContracts<T extends { contract: ContractModel }>(contracts: T[], tenantId?: string): T[] {
  if (tenantId === undefined) return contracts;
  return contracts.filter(({ contract }) => contract.tenants?.[0] === tenantId);
}

/**
 * Current and previous month of every subscription contract with `costSource == 'api'`.
 * The nightly run passes no tenant (all allowlisted tenants); the admin button passes the caller's tenant.
 */
export async function runGcpCostSync(allowlistRaw: string, tenantId?: string): Promise<{ contracts: number; written: number }> {
  const db = getFirestore();
  const snap = await db.collection(ContractCollection).where('contractType', '==', 'subscription').get();
  const candidates = selectTenantContracts(snap.docs
    .map(d => ({ id: d.id, contract: d.data() as ContractModel }))
    .filter(({ contract: c }) => !c.isArchived && c.subscription?.costSource === 'api' && !!c.subscription.sourceAccountId), tenantId);
  const allowlist = parseBillingAccounts(allowlistRaw);
  if (allowlist.length === 0) {
    logger.warn('gcpCostSync: the billing account allowlist is unset or empty, nothing synced');
    return { contracts: 0, written: 0 };
  }
  const contracts = selectSyncableContracts(candidates, allowlist);

  const current = monthKey(zurichStoreDate(new Date()));
  const months = [addMonths(current, -1), current];
  const projectId = projectIdOfFunctions();

  let written = 0;
  for (const { id, contract: c } of contracts) {
    const accountId = c.subscription?.sourceAccountId ?? '';
    try {
      const rows = await queryGcpCost(billingExportTable(projectId, accountId), months);
      const res = await upsertCostEntries(db, {
        contractKey: id, tenantId: c.tenants[0], source: 'api', months, rows, importRef: `gcp:${accountId}`,
      });
      written += res.written;
    } catch (error) {
      logger.error('gcpCostSync: contract failed', { contractKey: id, error: String(error) });
    }
  }
  return { contracts: contracts.length, written };
}
