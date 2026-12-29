import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoogleGenAI } from '@google/genai';

const m = vi.hoisted(() => ({
  metadata: {} as Record<string, unknown>,
  file: vi.fn(),
  download: vi.fn(async () => undefined),
  readAiConsent: vi.fn(async (_uid: string | undefined) => true),
}));

vi.mock('firebase-functions/v2', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'key' }) }));
vi.mock('firebase-admin', () => ({ storage: () => ({ bucket: () => ({ file: m.file }) }) }));
vi.mock('../_gemini/consent', () => ({
  readAiConsent: m.readAiConsent,
  uploaderOf: (metadata?: Record<string, string>) => metadata?.['uploadedBy'],
}));

import { indexStorageFile } from './file-store';

const PATH = 'tenant/t1/rag/a.pdf';
const upload = vi.fn(async () => undefined);
async function* none() { /* no copies */ }
async function* stores() { yield { displayName: 'x', name: 'stores/x' }; }
const ai = {
  fileSearchStores: { list: async () => stores(), create: async () => ({ name: 'stores/new' }), documents: { list: async () => none() }, uploadToFileSearchStore: upload },
} as unknown as GoogleGenAI;
const run = () => indexStorageFile(ai, 'bucket', PATH, 'application/pdf', 't1');

describe('indexStorageFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.metadata = { size: '10', generation: '7', metadata: { uploadedBy: 'u1' } };
    m.file.mockImplementation(() => ({ getMetadata: async () => [m.metadata], download: m.download }));
    m.readAiConsent.mockResolvedValue(true);
  });

  it('downloads exactly the version whose size and consent were checked', async () => {
    await run();
    expect(m.readAiConsent).toHaveBeenCalledWith('u1');
    expect(m.file).toHaveBeenLastCalledWith(PATH, { generation: '7' });
    expect(m.download).toHaveBeenCalledWith(expect.objectContaining({ decompress: false }));
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('replaced by someone without consent: nothing is read or sent', async () => {
    m.readAiConsent.mockResolvedValue(false);
    await expect(run()).rejects.toThrow('consent');
    expect(m.download).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('replaced by a file that is too large: nothing is read or sent', async () => {
    m.metadata = { ...m.metadata, size: String(26 * 1024 * 1024) };
    await expect(run()).rejects.toThrow('too large');
    expect(m.download).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });
});
