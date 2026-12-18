// Server-side exports (spec 1.228 §4.4, «Server side (reliable)»): functions that hand out bulk or personal
// data log the export themselves, with the same decision as the logActivity callable (`exportDecision`).
//
// A repeating export (CardDAV sync, calendar feed poll) passes `onceKey`: the activity id is then
// `<onceKey>_<yyyyMMddHH>` (UTC hour), so it is recorded and judged once per hour and every further call in
// that hour costs one read. The hour is UTC (not Zurich) — it only buckets repeats, nothing reads it as a time.
import { logger } from 'firebase-functions/v2';
import { safeErrorCode } from '../_shared/error-code';
import { isImpersonated } from '../_shared/impersonation';
import { checkActivity } from './activity-check';
import type { ActorContext, CheckedActivity } from './activity-check';
import { exportDecision } from './export-decision';
import { clientIpOf } from './geo';
import { loadKnownNetworks } from './known-networks';

export interface ServerExport {
  uid: string;
  /** the actor's app tenant; an empty one is stored as `system` (securityTenants) */
  tenantId: string;
  kind: 'vcard' | 'pdf' | 'carddav' | 'ics' | 'csv';
  feature: string;
  pii: boolean;
  rows: number;
  ip: string;
  userAgent: string;
  impersonatedBy?: string;
  functionName: string;
  /** set for repeating exports: at most one activity per key and UTC hour */
  onceKey?: string;
}

/** The parts of an HTTP request (a callable's `rawRequest`, an onRequest `req`) the export log reads. */
export interface ExportRequest { headers: Record<string, string | string[] | undefined>; ip?: string }

/** Client IP (clientIpOf) and user agent of a request. Never throws. */
export function originOf(raw: ExportRequest | undefined): { ip: string; userAgent: string } {
  try {
    const ua = raw?.headers['user-agent'];
    return { ip: raw ? clientIpOf(raw) : 'unknown', userAgent: (Array.isArray(ua) ? ua[0] : ua) ?? '' };
  } catch {
    return { ip: 'unknown', userAgent: '' };
  }
}

/** The impersonating admin's uid of a callable's auth token (isImpersonated), else undefined. */
export function impersonatorOf(token: object | undefined): string | undefined {
  const t = token as { impersonatedBy?: unknown } | undefined;
  return isImpersonated(t) ? String(t?.impersonatedBy).slice(0, 128) : undefined;
}

const NO_NETWORKS = { asns: [] as number[], devices: [] as string[] };

/** yyyyMMddHH of a date, UTC. */
const hourOf = (d: Date): string => d.toISOString().slice(0, 13).replace(/[-T]/g, '');

/**
 * E5: the sync comes from an ASN the user's known networks do not hold, and they hold at least one.
 * Only the ASN is compared: the known device fingerprints are `browser|os|platform` reported by the app,
 * which a CardDAV client (Apple Contacts, DAVx⁵) never matches. An unknown ASN (0) is not new.
 */
const isNewNetwork = (ctx: ActorContext, known: { asns: number[] }): boolean =>
  known.asns.length > 0 && ctx.asn > 0 && !known.asns.includes(ctx.asn);

/**
 * Records a server-side export and raises its event (spec 1.228 §4.4). Awaited by the caller after its
 * success; resolves within the check budget (ACTIVITY_CHECK_BUDGET_MS) and never throws, so it never changes
 * the caller's answer.
 */
export async function recordServerExport(e: ServerExport): Promise<void> {
  try {
    const now = new Date();
    const activity: CheckedActivity = {
      type: 'export',
      tenants: e.tenantId ? [e.tenantId] : [],
      at: now.toISOString(),
      uid: e.uid,
      ip: e.ip,
      userAgent: e.userAgent.slice(0, 512),
      functionName: e.functionName,
      ...(e.impersonatedBy ? { impersonatedBy: e.impersonatedBy } : {}),
      details: { kind: e.kind, feature: e.feature, pii: String(e.pii), rows: String(e.rows) },
      count: e.rows,
    };
    const id = e.onceKey ? `${e.onceKey}_${hourOf(now)}` : undefined;
    await checkActivity(activity, e.ip, async (ctx) => {
      const known = e.kind === 'carddav' && e.uid
        ? await loadKnownNetworks(e.uid).catch(() => NO_NETWORKS)
        : NO_NETWORKS;
      return exportDecision(ctx, {
        type: 'export', kind: e.kind, pii: e.pii, rows: e.rows, impersonated: !!e.impersonatedBy,
        carddavNewNetwork: e.kind === 'carddav' && isNewNetwork(ctx, known),
      }, now);
    }, id);
  } catch (error) {
    logger.warn(`recordServerExport: ${e.functionName} failed (${safeErrorCode(error)})`);
  }
}
