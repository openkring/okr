// Rule A4 of the security event detection (spec 1.228): the last full hour holds far more rejected
// requests than the week before. Two Cloud Monitoring metrics are read, one after the other (the API
// answered a burst of requests with 429): rejected function calls (401/403) and App Check denials.
// Logs and errors carry codes only, never a response body, a token or a url.
import { BURST_RULE_SCORES, isRejectedSpike } from '@okr/security-event-util';
import { googleAccessToken } from '../_shared/google-access-token';
import { recordActivity } from './activity';
import { claimedCounts } from './counters';
import { raiseAndNotify } from './raise-and-notify';
import { forEachInTime, throwCollected, withClaim } from './sweep-step';
import type { SweepContext } from './sweep-step';

const HOUR_MS = 3_600_000;
/** hours the mean covers, before the last full hour */
const MEAN_HOURS = 168;
/** metrics arrive some minutes late: the step waits this long after the full hour */
const DELAY_MS = 10 * 60_000;
const TIMEOUT_MS = 4_000;
const ENDPOINT = 'https://monitoring.googleapis.com/v3/projects';

interface Source {
  /** `details.source` of the event */
  name: string;
  filter: string;
  floor: number;
}

const SOURCES: readonly Source[] = [
  {
    name: 'functions',
    filter: 'metric.type="run.googleapis.com/request_count" AND (metric.labels.response_code="401" OR metric.labels.response_code="403")',
    floor: 100,
  },
  {
    name: 'appCheck',
    filter: 'metric.type="firebaseappcheck.googleapis.com/services/verification_count" AND metric.labels.result="DENY"',
    floor: 1000,
  },
];

interface Point {
  interval?: { endTime?: unknown };
  value?: { int64Value?: unknown };
}

/**
 * The hourly sums of a metric (Cloud Monitoring `timeSeries`, summed over all series) of the `hours` hours that end at `endMs`:
 * the end of an hour (ms since the epoch) -> its sum. An hour without a point is missing, which counts as 0. Throws the status as `code`.
 */
export async function readHourlySeries(filter: string, endMs: number, hours: number): Promise<Map<number, number>> {
  const project = process.env['GCLOUD_PROJECT'];
  if (!project) throw new Error('rejected-rate: GCLOUD_PROJECT is not set');
  const params = new URLSearchParams({
    filter,
    'interval.startTime': new Date(endMs - hours * HOUR_MS).toISOString(),
    'interval.endTime': new Date(endMs).toISOString(),
    'aggregation.alignmentPeriod': '3600s',
    'aggregation.perSeriesAligner': 'ALIGN_DELTA',
    'aggregation.crossSeriesReducer': 'REDUCE_SUM',
  });
  const res = await fetch(`${ENDPOINT}/${project}/timeSeries?${params}`, {
    headers: { Authorization: `Bearer ${await googleAccessToken()}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw Object.assign(new Error(`rejected-rate: Cloud Monitoring answered ${res.status}`), { code: res.status });
  const body = (await res.json()) as { timeSeries?: { points?: Point[] }[] };
  const sums = new Map<number, number>();
  for (const point of body.timeSeries?.flatMap((s) => s.points ?? []) ?? []) {
    const value = Number(point.value?.int64Value); // a string in the answer
    const end = Date.parse(String(point.interval?.endTime));
    if (Number.isFinite(value) && !Number.isNaN(end)) sums.set(end, (sums.get(end) ?? 0) + value);
  }
  return sums;
}

/** Rejected requests per hour: the last full hour (0 without a point) and the mean of the 168 hours before it. */
async function readHours(source: Source, hourEnd: number): Promise<{ lastHour: number; mean: number }> {
  const sums = await readHourlySeries(source.filter, hourEnd, MEAN_HOURS + 1);
  let before = 0;
  for (const [end, value] of sums) if (end !== hourEnd) before += value;
  return { lastHour: sums.get(hourEnd) ?? 0, mean: before / MEAN_HOURS };
}

async function raiseSpike(source: Source, count: number, hourEnd: number): Promise<void> {
  const subject = `rejected:${source.name}`;
  const at = new Date(hourEnd - 1);
  const activityKey = await recordActivity({
    type: 'rejectedBurst',
    tenants: ['system'],
    at: at.toISOString(),
    functionName: 'securitySweep',
    details: { source: source.name, count: String(count) },
  });
  await raiseAndNotify({
    type: 'rejectedBurst',
    tenants: ['system'],
    subject,
    rules: ['rejected'],
    score: BURST_RULE_SCORES.rejected,
    activityKey,
    fields: { details: { source: source.name } },
    count,
    at,
  });
}

/** Sweep step: once per hour and source, raises `rejectedBurst` when the last full hour is a spike. */
export async function checkRejectedRate({ now, deadline }: SweepContext): Promise<void> {
  const hourEnd = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  if (now.getTime() - hourEnd < DELAY_MS) return;
  const claimKeyOf = (source: Source): string => `rejected:${source.name}|${new Date(hourEnd).toISOString()}`;
  const claimed = await claimedCounts(SOURCES.map(claimKeyOf));
  const open = SOURCES.filter((s) => !claimed.has(claimKeyOf(s)));
  const errors = await forEachInTime(open, deadline, 'reading the rejected requests', async (source) => {
    const { lastHour, mean } = await readHours(source, hourEnd);
    await withClaim(claimKeyOf(source), 1, async () => {
      if (isRejectedSpike(lastHour, mean, source.floor)) await raiseSpike(source, lastHour, hourEnd);
    });
  });
  throwCollected(errors);
}
