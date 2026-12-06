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
  /** The one contract allowed to sync this account. Contract ids are random and only readable in their tenant. */
  contractKey: string;
}

/**
 * `<tenantId>:<billingAccountId>:<contractKey>,...`. Invalid entries are ignored with a warning; empty or unset gives [].
 */
export function parseBillingAccounts(raw: string | undefined): BillingAllowance[] {
  const out: BillingAllowance[] = [];
  for (const part of (raw ?? '').split(',').map(p => p.trim()).filter(Boolean)) {
    const [tenantId, billingAccountId, contractKey, ...rest] = part.split(':').map(x => x.trim());
    if (rest.length > 0 || !tenantId || !/^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$/i.test(billingAccountId ?? '')
      || !/^[A-Za-z0-9_-]{1,128}$/.test(contractKey ?? '')) {
      logger.warn('gcpCostSync: invalid GCP_BILLING_ACCOUNTS entry ignored', { entry: part });
      continue;
    }
    out.push({ tenantId, billingAccountId: billingAccountId.toUpperCase(), contractKey });
  }
  return out;
}

/**
 * Confused-deputy guard: a contract is synced only when the allowlist names it by id, together with its
 * billing account and tenant. `tenants[]` alone proves nothing: contract rules let an admin of another
 * tenant create `['bkg', 'scs']` and then self-detach to `['bkg']`. The entries are written for the
 * allowlisted tenant, never for whatever the contract's `tenants[]` says.
 */
export function selectSyncableContracts<T extends { id: string; contract: ContractModel }>(
  contracts: T[], allowlist: BillingAllowance[],
): (T & { tenantId: string })[] {
  const out: (T & { tenantId: string })[] = [];
  for (const item of contracts) {
    const account = (item.contract.subscription?.sourceAccountId ?? '').toUpperCase();
    const allowed = allowlist.find(a => a.contractKey === item.id && a.billingAccountId === account
      && (item.contract.tenants ?? []).includes(a.tenantId));
    if (allowed) out.push({ ...item, tenantId: allowed.tenantId });
    else logger.warn('gcpCostSync: contract skipped, not on the billing account allowlist', { contractKey: item.id });
  }
  return out;
}

/**
 * Limits the sync to one tenant's contracts (the admin button syncs only the caller's tenant).
 * No tenant (the nightly run) keeps every contract.
 */
export function selectTenantContracts<T extends { tenantId: string }>(contracts: T[], tenantId?: string): T[] {
  if (tenantId === undefined) return contracts;
  return contracts.filter(c => c.tenantId === tenantId);
}

/**
 * Current and previous month of every subscription contract with `costSource == 'api'`.
 * The nightly run passes no tenant (all allowlisted tenants); the admin button passes the caller's tenant.
 */
export async function runGcpCostSync(allowlistRaw: string, tenantId?: string): Promise<{ contracts: number; written: number }> {
  const db = getFirestore();
  const snap = await db.collection(ContractCollection).where('contractType', '==', 'subscription').get();
  const candidates = snap.docs
    .map(d => ({ id: d.id, contract: d.data() as ContractModel }))
    .filter(({ contract: c }) => !c.isArchived && c.subscription?.costSource === 'api' && !!c.subscription.sourceAccountId);
  const allowlist = parseBillingAccounts(allowlistRaw);
  if (allowlist.length === 0) {
    logger.warn('gcpCostSync: the billing account allowlist is unset or empty, nothing synced');
    return { contracts: 0, written: 0 };
  }
  const contracts = selectTenantContracts(selectSyncableContracts(candidates, allowlist), tenantId);

  const current = monthKey(zurichStoreDate(new Date()));
  const months = [addMonths(current, -1), current];
  const projectId = projectIdOfFunctions();

  let written = 0;
  for (const { id, contract: c, tenantId: entryTenant } of contracts) {
    const accountId = c.subscription?.sourceAccountId ?? '';
    try {
      const rows = await queryGcpCost(billingExportTable(projectId, accountId), months);
      const res = await upsertCostEntries(db, {
        contractKey: id, tenantId: entryTenant, source: 'api', months, rows, importRef: `gcp:${accountId}`,
      });
      written += res.written;
    } catch (error) {
      logger.error('gcpCostSync: contract failed', { contractKey: id, error: String(error) });
    }
  }
  return { contracts: contracts.length, written };
}
