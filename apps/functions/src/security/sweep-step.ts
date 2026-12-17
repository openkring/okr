// What the steps of the security sweep (sweep.ts) share: their context, the deadline and the claim
// around raising a finding. Logs carry error codes only, never an email, login name, uid or IP.
import { logger } from 'firebase-functions/v2';
import { safeErrorCode } from '../_shared/error-code';
import type { AuthLogEntry } from './auth-log';
import { claimFinding, releaseFinding } from './counters';

export const SWEEP_NAME = 'securitySweep';

export interface SweepContext {
  now: Date;
  /** password sign-ins of the last 70 minutes, newest first; [] when the log could not be read */
  entries: AuthLogEntry[];
  /** wall-clock epoch ms after which a step starts no new work; `now` stays the clock of the rule windows */
  deadline: number;
}

/** Throws with code `deadline` once the time of the step is used up. */
export function assertTimeLeft(deadline: number): void {
  if (Date.now() >= deadline) throw Object.assign(new Error('time budget used up'), { code: 'deadline' });
}

/**
 * Runs `work` for one item after the other until the deadline (then throws). A failing item is logged
 * and does not stop the next; the errors are returned, so the step can fail at its end.
 */
export async function forEachInTime<T>(items: readonly T[], deadline: number, what: string, work: (item: T) => Promise<void>): Promise<unknown[]> {
  const errors: unknown[] = [];
  for (const item of items) {
    assertTimeLeft(deadline);
    try {
      await work(item);
    } catch (error) {
      logger.error(`${SWEEP_NAME}: ${what} failed (${safeErrorCode(error)})`);
      errors.push(error);
    }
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
