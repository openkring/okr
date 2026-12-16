import { OCR_MODEL } from '../ocr/gemini-extract';
import { RAG_MODEL, SUPPORTED_RAG_MODELS } from '../rag/rag-config.util';
import { callCostUsd, hasPrice, tokenCounts } from './pricing.util';

const tokens = { inputTokens: 3000, cachedTokens: 0, outputTokens: 1000 };

describe('gemini pricing', () => {
  it('charges a receipt', () => {
    expect(callCostUsd('gemini-3.6-flash', tokens, Date.UTC(2026, 11, 31, 23, 59))).toBeCloseTo(0.006, 8);
    expect(callCostUsd('gemini-3.6-flash', tokens, Date.UTC(2027, 0, 1))).toBeCloseTo(0.012, 8);
  });
  it('splits the usage of a response', () => {
    expect(
      tokenCounts({ promptTokenCount: 100, cachedContentTokenCount: 40, toolUsePromptTokenCount: 5, candidatesTokenCount: 10, thoughtsTokenCount: 7 }),
    ).toEqual({ inputTokens: 65, cachedTokens: 40, outputTokens: 17 });
    expect(tokenCounts(undefined)).toEqual({ inputTokens: 0, cachedTokens: 0, outputTokens: 0 });
  });
  it('an unknown model costs the highest price', () => {
    // the highest price over all periods, whatever the date
    expect(callCostUsd('new-model', tokens, Date.UTC(2026, 11, 1))).toBeCloseTo(0.012, 8);
    expect(callCostUsd('new-model', tokens, Date.UTC(2027, 0, 1))).toBeCloseTo(0.012, 8);
  });
  it('a name from the prototype has no price and costs the highest price', () => {
    expect(hasPrice('constructor')).toBe(false);
    expect(callCostUsd('constructor', tokens, Date.UTC(2026, 11, 1))).toBeCloseTo(0.012, 8);
  });
  it('charges input, cached and output separately', () => {
    const million = { inputTokens: 1_000_000, cachedTokens: 1_000_000, outputTokens: 1_000_000 };
    expect(callCostUsd('gemini-3.6-flash', million, Date.UTC(2026, 11, 31))).toBeCloseTo(4.575, 8);
    expect(callCostUsd('gemini-3.6-flash', million, Date.UTC(2027, 0, 1))).toBeCloseTo(9.15, 8);
  });
  it.each([OCR_MODEL, RAG_MODEL, ...SUPPORTED_RAG_MODELS])('%s has a price', (m) => expect(hasPrice(m)).toBe(true));
});
