/** Features that call Gemini; one cost cell per tenant and feature (spec 1.231). */
export type GeminiFeature = 'receipts' | 'contracts' | 'assistant' | 'marketing' | 'webExtract';

export const GEMINI_FEATURES: readonly GeminiFeature[] = ['receipts', 'contracts', 'assistant', 'marketing', 'webExtract'];

export interface GeminiCounters {
  calls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
  withoutAi: number;
}

/** `at` is a StoreDateTime. */
export interface GeminiWarning {
  percent: 80 | 100;
  limitChf: number;
  at: string;
}

/** gemini-usage/{yyyy-mm}: UTC month. Plain document, no okey/tenants. */
export interface GeminiUsageDoc {
  month: string;
  costUsd: number; // total of all cells
  cells: Record<string, Partial<Record<GeminiFeature, GeminiCounters>>>; // tenantId → feature
  indexedDocuments: number;
  warnings: GeminiWarning[];
  refusedDays: string[]; // StoreDates Google refused
  unpricedModels: string[]; // models used without a known price
}

/**
 * gemini-control/state. usdChf 0 = unknown. Plain document, no okey/tenants.
 * The same collection also holds marker documents `claim-…` (fields `action` and a server timestamp, no model): a warning
 * mail is claimed by creating its marker, so it goes out once. They live here because clients cannot write this
 * collection, so nobody can claim a warning in advance. Read `state` as one document; never list the collection.
 */
export interface GeminiControlDoc {
  budgetChf: number;
  raisedLimitChf: number;
  raisedMonth: string;
  manualBlock: boolean;
  blockedAt: string;
  usdChf: number;
  usdChfDate: string;
}

export interface GeminiIndexQueueDoc {
  storagePath: string;
  contentType: string;
  tenantId: string;
  queuedAt: string;
}

export const GeminiUsageCollection = 'gemini-usage';
export const GeminiControlCollection = 'gemini-control';
export const GeminiControlKey = 'state';
export const GeminiIndexQueueCollection = 'gemini-index-queue';
