import { describe, it, expect, vi, beforeEach } from 'vitest';

const askGemini = vi.fn();
vi.mock('../_gemini', () => ({ askGemini: (...a: unknown[]) => askGemini(...a) }));
vi.mock('fs/promises', () => ({ readFile: vi.fn().mockResolvedValue(Buffer.from('x')) }));

import { geminiExtract } from './gemini-extract';

describe('geminiExtract', () => {
  beforeEach(() => askGemini.mockReset());

  it('returns undefined when Gemini is blocked', async () => {
    askGemini.mockResolvedValue({ blocked: true });
    expect(await geminiExtract('scs', 'u1', 'key', '/tmp/x.pdf', 'application/pdf', 'expense', '')).toBeUndefined();
    expect(askGemini).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'scs', uid: 'u1', feature: 'receipts' }));
  });

  it('parses the answer when not blocked', async () => {
    askGemini.mockResolvedValue({ blocked: false, response: { text: '{"vendor":"A","invoiceDate":"","grossAmount":1,"currency":"CHF"}' } });
    expect((await geminiExtract('scs', 'u1', 'key', '/tmp/x.pdf', 'application/pdf', 'expense', ''))?.vendor).toBe('A');
  });
});
