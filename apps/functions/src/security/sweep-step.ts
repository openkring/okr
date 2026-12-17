// What the steps of the security sweep (sweep.ts) share: their context, the deadline and the claim
// around raising a finding. Logs carry error codes only, never an email, login name, uid or IP.
import { logger } from 'firebase-functions/v2';
import { safeErrorCode } from '../_shared/error-code';
import type { AuthLogEntry } from './auth-log';
import { claimFinding, releaseFinding } from './counters';
import { geoLookup } from './geo';
import type { Geo } from './geo';

export const SWEEP_NAME = 'securitySweep';
/** items allInTime works on at the same time */
const AT_ONCE = 20;

export interface SweepContext {
  now: Date;
  /** password sign-ins of the last 70 minutes, newest first; [] when the log could not be read */
  entries: AuthLogEntry[];
  /** the successful ones of that time from a read of their own, newest first; [] when it failed */
  signIns: AuthLogEntry[];
  /** wall-clock epoch ms after which a step starts no new work; `now` stays the clock of the rule windows */
  deadline: number;
  /** names a problem in `sweepError` of the health doc without failing the step */
  report: (problem: string) => void;
}

/** Says in the log and the health doc that a read stopped at its limit. */
export function reportTruncated(report: SweepContext['report'], name: string, limit: number): void {
  logger.warn(`${SWEEP_NAME}: ${name} truncated, only the newest ${limit} entries are evaluated`);
  report(`${name}: truncated`);
}

/** Google's own networks: a proxied sign-in from there is our server asking, not the user */
const SERVER_ASNS: readonly number[] = [15169, 396982];

/**
 * True when a proxied entry comes from the network of our own server, or may do so (unknown network). This is no
 * proof: its caller sets the flag, and anyone can rent a machine at Google. A success counts as ours only with
 * our own record of it (sign-in-check.ts). A failure from there is counted by its account, but not by its IP.
 */
export const isFromOurServer = (entry: Pick<AuthLogEntry, 'proxied'>, { asn }: Geo): boolean =>
  entry.proxied && (asn === 0 || SERVER_ASNS.includes(asn));

export type GeoOf = (ip: string) => Promise<Geo>;

/** Looks every distinct IP up once. */
export function geoCache(): GeoOf {
  const cache = new Map<string, Promise<Geo>>();
  return (ip) => {
    const cached = cache.get(ip);
    if (cached) return cached;
    const geo = geoLookup(ip);
    cache.set(ip, geo);
    return geo;
  };
}

/** Set on the error of a step whose time was used up. */
const DEADLINE = 'deadline';

const isTimeUp = (deadline: number): boolean => Date.now() >= deadline;

const deadlineError = (): Error => Object.assign(new Error('time budget used up'), { code: DEADLINE });

/** Fails the step when it collected errors; a used-up time is named before any other. */
export function throwCollected(errors: readonly unknown[]): void {
  if (errors.length) throw errors.find((e) => (e as { code?: unknown } | undefined)?.code === DEADLINE) ?? errors[0];
}

/**
 * Runs `work` for one item after the other until the deadline (then throws). A failing item is logged
 * and does not stop the next; the errors are returned, so the step can fail at its end.
 */
export async function forEachInTime<T>(items: readonly T[], deadline: number, what: string, work: (item: T) => Promise<void>): Promise<unknown[]> {
  const errors: unknown[] = [];
  for (const item of items) {
    if (isTimeUp(deadline)) throw deadlineError();
    try {
      await work(item);
    } catch (error) {
      logger.error(`${SWEEP_NAME}: ${what} failed (${safeErrorCode(error)})`);
      errors.push(error);
    }
  }
  return errors;
}

/**
 * Runs `work` for the items, AT_ONCE at a time, until the deadline. Never throws: the errors are
 * returned, with one of code `deadline` last when items were left over.
 */
export async function allInTime<T>(items: readonly T[], deadline: number, what: string, work: (item: T) => Promise<void>): Promise<unknown[]> {
  const errors: unknown[] = [];
  for (let i = 0; i < items.length; i += AT_ONCE) {
    if (isTimeUp(deadline)) return [...errors, deadlineError()];
    const results = await Promise.allSettled(items.slice(i, i + AT_ONCE).map(work));
    const failed = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
    if (failed.length) logger.error(`${SWEEP_NAME}: ${what} failed for ${failed.length} (${safeErrorCode(failed[0])})`);
    errors.push(...failed);
  }
  return errors;
}

/** Runs `work` unless `key` was claimed before with this count. When it throws, the claim is released: the next run tries again. */
export async function withClaim(key: string, count: number, work: () => Promise<void>): Promise<void> {
  if (!(await claimFinding(key, count))) return;
  try {
    await work();
  } catch (error) {
    try {
      await releaseFinding(key);
    } catch (releaseError) {
      logger.error(`${SWEEP_NAME}: claim not released (${safeErrorCode(releaseError)})`);
    }
    throw error;
  }
}
