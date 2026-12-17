import type { GenerateContentResponseUsageMetadata } from '@google/genai';

export interface TokenCounts {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

/** USD per 1M tokens. */
interface Price {
  input: number;
  cached: number;
  output: number;
}

interface PricePeriod {
  from: number; // UTC ms; the period holds from here until the next one
  price: Price;
}

// gemini-3.6-flash doubles on 2027-01-01 UTC (spec 1.231 §4). Thinking tokens are billed as output.
const FLASH_36: PricePeriod[] = [
  { from: 0, price: { input: 0.75, cached: 0.075, output: 3.75 } },
  { from: Date.UTC(2027, 0, 1), price: { input: 1.5, cached: 0.15, output: 7.5 } },
];

const PRICES: Record<string, PricePeriod[]> = {
  'gemini-3.6-flash': FLASH_36,
};

export function hasPrice(model: string): boolean {
  return Object.prototype.hasOwnProperty.call(PRICES, model);
}

function priceAt(periods: PricePeriod[], atMs: number): Price {
  let price = periods[0].price;
  for (const p of periods) if (atMs >= p.from) price = p.price;
  return price;
}

/** Maximum per component over all models and all periods, independent of the date: what an unknown model is charged. */
function highestPrice(): Price {
  const all = Object.values(PRICES).flatMap((periods) => periods.map((p) => p.price));
  return all.reduce((a, b) => ({ input: Math.max(a.input, b.input), cached: Math.max(a.cached, b.cached), output: Math.max(a.output, b.output) }));
}

/** Splits a response's usage; tool input counts as input, thinking as output. Cached tokens are part of promptTokenCount. */
export function tokenCounts(usage: GenerateContentResponseUsageMetadata | undefined): TokenCounts {
  const cached = usage?.cachedContentTokenCount ?? 0;
  return {
    inputTokens: Math.max(0, (usage?.promptTokenCount ?? 0) - cached + (usage?.toolUsePromptTokenCount ?? 0)),
    cachedTokens: cached,
    outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
  };
}

export function callCostUsd(model: string, tokens: TokenCounts, atMs: number): number {
  const price = Object.prototype.hasOwnProperty.call(PRICES, model) ? priceAt(PRICES[model], atMs) : highestPrice();
  return (tokens.inputTokens * price.input + tokens.cachedTokens * price.cached + tokens.outputTokens * price.output) / 1_000_000;
}
