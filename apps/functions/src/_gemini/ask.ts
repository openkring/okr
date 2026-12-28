import { ApiError, GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import { GeminiFeature } from '@okr/shared-models';
import { DateFormat, geminiStatus } from '@okr/shared-util-core';
import { logger } from 'firebase-functions/v2';
import { monthKey } from '../_gateway/quota';
import { geminiClient } from './client';
import { mayUseAi } from './consent';
import { callCostUsd, hasPrice, tokenCounts } from './pricing.util';
import { GeminiStore, firestoreGeminiStore } from './store';
import { UsageChange, utcStamp } from './usage.util';

export type GeminiResult = { blocked: true } | { blocked: false; response: GenerateContentResponse };

export interface GeminiCall {
  tenantId: string;
  /** Whose content is sent: the caller, or the uploader of a file. Without their consent (or `undefined`) no call is made. */
  uid: string | undefined;
  feature: GeminiFeature;
  apiKey: string;
  request: GenerateContentParameters;
}

export interface AskDeps {
  store: GeminiStore;
  now: () => number;
  mayUseAi: (uid: string | undefined) => Promise<boolean>;
  generate: (apiKey: string, request: GenerateContentParameters) => Promise<GenerateContentResponse>;
}

/** Google's "pay up" and "quota" answers: the key is refused for the rest of the day. */
const REFUSED_STATUS = [402, 429];

/** True when Google refused the key (402/429): treated like a block. */
export function isGeminiRefusal(err: unknown): boolean {
  return err instanceof ApiError && REFUSED_STATUS.includes(err.status);
}

/**
 * Never throws: counting must not cost a member their answer. A commit whose reply was lost and is then retried is
 * booked twice: accepted, it over-counts one call, and preventing it would need a stored field.
 */
async function tryRecord(store: GeminiStore, month: string, change: UsageChange, attempts: number): Promise<void> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await store.record(month, change);
      return;
    } catch (err) {
      if (attempt === attempts) logger.error('gemini usage not recorded', { kind: change.kind, month, error: (err as Error).message });
    }
  }
}

async function isBlocked(deps: Pick<AskDeps, 'store' | 'now'>, month: string): Promise<boolean> {
  try {
    const { control, usage } = await deps.store.read(month);
    return geminiStatus(control, usage, month) !== 'active';
  } catch (err) {
    logger.error('gemini state unreadable, treated as blocked', { error: (err as Error).message });
    return true;
  }
}

export function makeIsGeminiBlocked(deps: Pick<AskDeps, 'store' | 'now' | 'mayUseAi'>) {
  return async (person?: { tenantId: string; uid: string | undefined; feature: GeminiFeature }): Promise<boolean> => {
    if (person && !(await deps.mayUseAi(person.uid))) return true;
    const month = monthKey(deps.now());
    const blocked = await isBlocked(deps, month);
    if (blocked && person) await tryRecord(deps.store, month, { kind: 'withoutAi', tenantId: person.tenantId, feature: person.feature }, 1);
    return blocked;
  };
}

export function makeAskGemini(deps: AskDeps): (call: GeminiCall) => Promise<GeminiResult> {
  return async ({ tenantId, uid, feature, apiKey, request }) => {
    // Not counted as `withoutAi`: that count tells the operator what a used-up budget costs the members.
    if (!(await deps.mayUseAi(uid))) return { blocked: true };
    const startedAt = deps.now();
    const month = monthKey(startedAt);
    if (await isBlocked(deps, month)) {
      await tryRecord(deps.store, month, { kind: 'withoutAi', tenantId, feature }, 1);
      return { blocked: true };
    }

    let response: GenerateContentResponse;
    try {
      response = await deps.generate(apiKey, request);
    } catch (err) {
      if (isGeminiRefusal(err)) {
        await tryRecord(deps.store, month, { kind: 'withoutAi', tenantId, feature, refusedDay: utcStamp(startedAt, DateFormat.StoreDate) }, 2);
        return { blocked: true };
      }
      throw err;
    }

    const model = request.model;
    const priced = hasPrice(model);
    if (!priced) logger.warn('gemini model without a price, counted at the highest price', { model });
    if (!response.usageMetadata) logger.warn('gemini answer without usage data, counted at 0 tokens', { tenantId, feature, model });
    const tokens = tokenCounts(response.usageMetadata);
    await tryRecord(
      deps.store,
      month,
      { kind: 'call', tenantId, feature, tokens, costUsd: callCostUsd(model, tokens, startedAt), ...(priced ? {} : { unpricedModel: model }) },
      2,
    );
    return { blocked: false, response };
  };
}

/** For a refusal seen outside askGemini (the assistant's store lookup): counted as without AI, with the refused day. */
export function makeRecordGeminiRefusal(deps: Pick<AskDeps, 'store' | 'now'>) {
  return async (count: { tenantId: string; feature: GeminiFeature }): Promise<void> => {
    const now = deps.now();
    await tryRecord(deps.store, monthKey(now), { kind: 'withoutAi', ...count, refusedDay: utcStamp(now, DateFormat.StoreDate) }, 2);
  };
}

const live: Pick<AskDeps, 'store' | 'now' | 'mayUseAi'> = { store: firestoreGeminiStore, now: Date.now, mayUseAi };

export const askGemini = makeAskGemini({ ...live, generate: (apiKey, request) => geminiClient(apiKey).models.generateContent(request) });

/**
 * For checks before askGemini; unreadable → true. With `person`, also true without their consent (not recorded), and a
 * budget block is recorded as `withoutAi`. Without it (indexing) only the budget counts; the consent is checked there.
 */
export const isGeminiBlocked = makeIsGeminiBlocked(live);

export const recordGeminiRefusal = makeRecordGeminiRefusal(live);
