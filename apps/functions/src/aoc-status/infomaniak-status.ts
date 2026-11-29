// apps/functions/src/aoc-status/infomaniak-status.ts
//
// The Infomaniak row of the AOC status page (spec 1.186): one part, «Erreichbarkeit». Reachable = a
// `listRedirections` call on the calling tenant's mail hosting works. No hosting configured yet is not a fault: the
// part reads unknown with «nicht eingerichtet». The caller reads fail-soft; nothing here throws.
import { INFOMANIAK_PART_API, INFOMANIAK_SERVICE_ID, type PartStatus, type ServiceStatusResult } from '@okr/aoc-util';

/** What the live probe gives: the hosting is not set up, the call worked, or the code of why it failed (0 = network). */
export type InfomaniakProbe = { notConfigured: true } | { ok: true } | { error: string };

export function parseInfomaniakReachability(probe: InfomaniakProbe | undefined): PartStatus {
  if (!probe) return { level: 'unknown' };
  if ('notConfigured' in probe) return { level: 'unknown', detail: 'nicht eingerichtet' };
  if ('error' in probe) return { level: 'down', detail: `Fehler ${probe.error}`.slice(0, 40) };
  return { level: 'ok' };
}

export function withInfomaniak(result: ServiceStatusResult, probe: InfomaniakProbe | undefined): ServiceStatusResult {
  return {
    ...result,
    services: { ...result.services, [INFOMANIAK_SERVICE_ID]: { parts: { [INFOMANIAK_PART_API]: parseInfomaniakReachability(probe) } } },
  };
}

const OK_TTL_MS = 5 * 60 * 1000;
/** A failure is remembered briefly, so a broken provider costs at most one call a minute per instance. */
const FAILURE_TTL_MS = 60 * 1000;

export interface InfomaniakProbeDeps {
  /** `app-config/<tenantId>.mailHostingId`; '' while the tenant has no hosting yet. */
  readHostingId: (tenantId: string) => Promise<string>;
  listRedirections: (hostingId: string) => Promise<unknown>;
  /** Already safe to log: no addresses. */
  logFailure: (error: unknown) => void;
}

/**
 * The reachability probe with its own per-instance memo, one per tenant (each tenant has its own hosting): success 5 minutes, failure 60 seconds. No hosting
 * configured is «not configured», never an error, and is not memoised (the read is one document).
 */
export function makeInfomaniakProbe(deps: InfomaniakProbeDeps): (nowMs: number, tenantId: string) => Promise<InfomaniakProbe> {
  const memos = new Map<string, { at: number; ttl: number; probe: InfomaniakProbe }>();
  return async (nowMs, tenantId) => {
    const cached = memos.get(tenantId);
    if (cached && nowMs - cached.at < cached.ttl) return cached.probe;
    let probe: InfomaniakProbe;
    try {
      const hostingId = (await deps.readHostingId(tenantId)).trim();
      if (!hostingId) return { notConfigured: true };
      await deps.listRedirections(hostingId);
      probe = { ok: true };
      memos.set(tenantId, { at: nowMs, ttl: OK_TTL_MS, probe });
    } catch (error) {
      deps.logFailure(error);
      probe = { error: String((error as { status?: unknown })?.status ?? 'unavailable') };
      memos.set(tenantId, { at: nowMs, ttl: FAILURE_TTL_MS, probe });
    }
    return probe;
  };
}
