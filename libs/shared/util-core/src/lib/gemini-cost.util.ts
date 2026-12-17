import { GEMINI_FEATURES, GeminiControlDoc, GeminiCounters, GeminiFeature, GeminiUsageDoc } from '@okr/shared-models';

export type GeminiStatus = 'active' | 'budget' | 'manual';

/** The limit in CHF for a UTC month (yyyy-mm). A raised limit holds for its month only. 0 = no limit. */
export function geminiLimitChf(control: Partial<GeminiControlDoc> | undefined, month: string): number {
  if (!control) return 0;
  if (control.raisedMonth === month && (control.raisedLimitChf ?? 0) > 0) return control.raisedLimitChf as number;
  return control.budgetChf ?? 0;
}

/** USD to CHF; without a known rate 1:1. */
export function usdToChf(usd: number, control: Partial<GeminiControlDoc> | undefined): number {
  const rate = control?.usdChf ?? 0;
  return usd * (rate > 0 ? rate : 1);
}

/** The limit is reached when the cost is at or above it. No limit (0 or less) is never reached. */
export function geminiLimitReached(costChf: number, limitChf: number): boolean {
  return limitChf > 0 && costChf >= limitChf;
}

export function geminiStatus(
  control: Partial<GeminiControlDoc> | undefined,
  usage: Partial<GeminiUsageDoc> | undefined,
  month: string,
): GeminiStatus {
  if (control?.manualBlock) return 'manual';
  const limit = geminiLimitChf(control, month);
  return geminiLimitReached(usdToChf(usage?.costUsd ?? 0, control), limit) ? 'budget' : 'active';
}

/** Month-end projection from the month so far (UTC); undefined before the 4th, too early to tell. */
export function geminiProjectionUsd(costUsd: number, nowMs: number): number | undefined {
  const now = new Date(nowMs);
  const day = now.getUTCDate();
  if (day < 4) return undefined;
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  return (costUsd / day) * daysInMonth;
}

function emptyCounters(): GeminiCounters {
  return { calls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, withoutAi: 0 };
}

/** Sums the cells by tenant or by feature, dearest first. */
export function sumGeminiCells(
  usage: Partial<GeminiUsageDoc> | undefined,
  by: 'tenant' | 'feature',
): { key: string; counters: GeminiCounters }[] {
  const sums = new Map<string, GeminiCounters>();
  for (const [tenantId, features] of Object.entries(usage?.cells ?? {})) {
    for (const feature of GEMINI_FEATURES) {
      const cell = features?.[feature as GeminiFeature];
      if (!cell) continue;
      const key = by === 'tenant' ? tenantId : feature;
      const sum = sums.get(key) ?? emptyCounters();
      sum.calls += cell.calls ?? 0;
      sum.inputTokens += cell.inputTokens ?? 0;
      sum.cachedTokens += cell.cachedTokens ?? 0;
      sum.outputTokens += cell.outputTokens ?? 0;
      sum.costUsd += cell.costUsd ?? 0;
      sum.withoutAi += cell.withoutAi ?? 0;
      sums.set(key, sum);
    }
  }
  return [...sums.entries()].map(([key, counters]) => ({ key, counters })).sort((a, b) => b.counters.costUsd - a.counters.costUsd);
}
