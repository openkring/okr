import { GeminiControlDoc, GeminiCounters, GeminiFeature, GeminiUsageDoc, GeminiWarning } from '@okr/shared-models';
import { DateFormat, convertDateFormatToString, geminiLimitChf, usdToChf } from '@okr/shared-util-core';
import type { TokenCounts } from './pricing.util';

export type UsageChange =
  | { kind: 'call'; tenantId: string; feature: GeminiFeature; tokens: TokenCounts; costUsd: number; unpricedModel?: string }
  | { kind: 'withoutAi'; tenantId: string; feature: GeminiFeature; refusedDay?: string }
  | { kind: 'indexed' };

/** A UTC instant as a store date or date-time, through the shared converters. */
export function utcStamp(nowMs: number, format: DateFormat.StoreDate | DateFormat.StoreDateTime): string {
  return convertDateFormatToString(new Date(nowMs).toISOString().slice(0, 19), DateFormat.IsoDateTime, format);
}

function counters(cell: Partial<GeminiCounters> | undefined): GeminiCounters {
  return {
    calls: cell?.calls ?? 0,
    inputTokens: cell?.inputTokens ?? 0,
    cachedTokens: cell?.cachedTokens ?? 0,
    outputTokens: cell?.outputTokens ?? 0,
    costUsd: cell?.costUsd ?? 0,
    withoutAi: cell?.withoutAi ?? 0,
  };
}

/** Returns a new document; the input is not changed. A missing or legacy document starts from zero. */
export function applyUsage(usage: Partial<GeminiUsageDoc> | undefined, month: string, change: UsageChange): GeminiUsageDoc {
  const next: GeminiUsageDoc = {
    month,
    costUsd: usage?.costUsd ?? 0,
    cells: structuredClone(usage?.cells ?? {}),
    indexedDocuments: usage?.indexedDocuments ?? 0,
    warnings: [...(usage?.warnings ?? [])],
    refusedDays: [...(usage?.refusedDays ?? [])],
    unpricedModels: [...(usage?.unpricedModels ?? [])],
  };
  if (change.kind === 'indexed') {
    next.indexedDocuments += 1;
    return next;
  }
  const cell = counters(next.cells[change.tenantId]?.[change.feature]);
  if (change.kind === 'call') {
    cell.calls += 1;
    cell.inputTokens += change.tokens.inputTokens;
    cell.cachedTokens += change.tokens.cachedTokens;
    cell.outputTokens += change.tokens.outputTokens;
    cell.costUsd += change.costUsd;
    next.costUsd += change.costUsd;
    if (change.unpricedModel && !next.unpricedModels.includes(change.unpricedModel)) next.unpricedModels.push(change.unpricedModel);
  } else {
    cell.withoutAi += 1;
    if (change.refusedDay && !next.refusedDays.includes(change.refusedDay)) next.refusedDays.push(change.refusedDay);
  }
  next.cells[change.tenantId] = { ...next.cells[change.tenantId], [change.feature]: cell };
  return next;
}

/** The 80 % and 100 % warnings not yet sent for the current limit. `at` is a StoreDateTime. */
export function warningsToClaim(usage: GeminiUsageDoc, control: Partial<GeminiControlDoc> | undefined, at: string): GeminiWarning[] {
  const limitChf = geminiLimitChf(control, usage.month);
  if (limitChf <= 0) return [];
  const costChf = usdToChf(usage.costUsd, control);
  const claimed: GeminiWarning[] = [];
  for (const percent of [80, 100] as const) {
    const sent = (usage.warnings ?? []).some((w) => w.percent === percent && w.limitChf === limitChf);
    if (!sent && costChf >= (limitChf * percent) / 100) claimed.push({ percent, limitChf, at });
  }
  return claimed;
}

/** The one write step: apply the change, then append the warnings its new total crosses. */
export function applyAndClaim(
  usage: Partial<GeminiUsageDoc> | undefined,
  control: Partial<GeminiControlDoc> | undefined,
  month: string,
  change: UsageChange,
  at: string,
): GeminiUsageDoc {
  const next = applyUsage(usage, month, change);
  next.warnings = [...next.warnings, ...warningsToClaim(next, control, at)];
  return next;
}
