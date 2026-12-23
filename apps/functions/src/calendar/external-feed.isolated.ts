/**
 * Hard time limit around `parseFeed` (spec 1.240 §6.2). The budgets inside `parseFeed` are checked between
 * occurrences; ical.js can loop forever inside ONE `next()` call on a rule nobody anticipated, and only an
 * interrupt from outside the JS stack stops that.
 *
 * Why `vm` with `timeout`, not a `worker_threads` Worker: Node's vm timeout runs a watchdog that calls
 * V8 `TerminateExecution`, which ends whatever JS runs on the stack — including host functions such as
 * `parseFeed` called from the context. It needs no file of its own, so it works the same in vitest, in the
 * one esbuild bundle and in the per-module files the deploy splits it into (scripts/split-functions.mjs
 * reads ONE output from the build metafile, so a second esbuild entry for a worker would break the deploy,
 * and a Worker that re-loads the bundle would load every function per parse). The price: the calling
 * instance is blocked for at most `timeoutMs`.
 */
import { createContext, runInContext } from 'node:vm';

import { parseFeed, ParsedFeed } from './external-feed.logic';

export interface IsolatedParseResult extends ParsedFeed {
  /** true when the hard limit stopped the parse; the result is then empty and marked truncated */
  timedOut: boolean;
}

/** Above the in-loop budget of parseFeed (MAX_PARSE_MILLIS), so a normal slow feed ends inside parseFeed. */
export const PARSE_HARD_TIMEOUT_MS = 15_000;

const TIMEOUT_CODE = 'ERR_SCRIPT_EXECUTION_TIMEOUT';

/**
 * `parseFeed`, stopped after `timeoutMs` whatever it does. A timeout resolves to an empty, truncated result
 * with `timedOut: true`; any other error of the parse (e.g. not iCalendar) rejects unchanged.
 * `parse` is a test hook only.
 */
export async function parseFeedIsolated(
  ics: string,
  window: { from: string; to: string },
  calendarKey: string,
  timeoutMs = PARSE_HARD_TIMEOUT_MS,
  parse: typeof parseFeed = parseFeed,
): Promise<IsolatedParseResult> {
  const sandbox: { run: () => ParsedFeed; result?: ParsedFeed } = { run: () => parse(ics, window, calendarKey) };
  try {
    runInContext('result = run()', createContext(sandbox), { timeout: timeoutMs });
  } catch (error) {
    if ((error as { code?: string } | null)?.code === TIMEOUT_CODE) return { drafts: [], skipped: 0, truncated: true, timedOut: true };
    throw error;
  }
  const result = sandbox.result ?? { drafts: [], skipped: 0, truncated: true };
  return { ...result, timedOut: false };
}
