// apps/functions/src/aoc-status/infomaniak-status.ts
//
// The Infomaniak row of the AOC status page (spec 1.186): one part, «Erreichbarkeit». Reachable = a
// `listRedirections` call on the scs mail hosting works. No hosting configured yet is not a fault: the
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
