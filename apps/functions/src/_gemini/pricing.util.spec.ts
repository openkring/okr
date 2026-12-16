import { OCR_MODEL } from '../ocr/gemini-extract';
import { RAG_MODEL, SUPPORTED_RAG_MODELS } from '../rag/rag-config.util';
import { callCostUsd, hasPrice, tokenCounts } from './pricing.util';

const tokens = { inputTokens: 3000, cachedTokens: 0, outputTokens: 1000 };

describe('gemini pricing', () => {
  it('charges a receipt', () => {
    expect(callCostUsd('gemini-3.6-flash', tokens, Date.UTC(2026, 11, 31, 23, 59))).toBeCloseTo(0.006);
    expect(callCostUsd('gemini-3.6-flash', tokens, Date.UTC(2027, 0, 1))).toBeCloseTo(0.012);
  });
  it('splits the usage of a response', () => {
    expect(
      tokenCounts({ promptTokenCount: 100, cachedContentTokenCount: 40, toolUsePromptTokenCount: 5, candidatesTokenCount: 10, thoughtsTokenCount: 7 }),
    ).toEqual({ inputTokens: 65, cachedTokens: 40, outputTokens: 17 });
    expect(tokenCounts(undefined)).toEqual({ inputTokens: 0, cachedTokens: 0, outputTokens: 0 });
  });
  it('an unknown model costs the highest price', () => {
    expect(callCostUsd('new-model', tokens, Date.UTC(2026, 11, 1))).toBeCloseTo(0.006);
    expect(callCostUsd('new-model', tokens, Date.UTC(2027, 0, 1))).toBeCloseTo(0.012);
  });
  it.each([OCR_MODEL, RAG_MODEL, ...SUPPORTED_RAG_MODELS])('%s has a price', (m) => expect(hasPrice(m)).toBe(true));
});
