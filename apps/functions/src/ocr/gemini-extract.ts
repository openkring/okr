import * as fs from 'fs/promises';
import { logger } from 'firebase-functions/v2';

import { askGemini } from '../_gemini';
import { OCR_RESPONSE_SCHEMA, buildOcrPrompt, type OcrRawExtraction } from './ocr-schema';
import type { OcrUsage } from './ocr-path.util';

// GA multimodal model (accepts PDF/image), pinned to a concrete version so the structured-output
// (responseSchema) extraction stays stable. gemini-2.5-flash was retired (404 "no longer available");
// gemini-3.6-flash is Google's recommended stable replacement (verified available via ListModels).
export const OCR_MODEL = 'gemini-3.6-flash';

/**
 * Run Gemini multimodal extraction on a local file. Inline base64 (recommended for ≤~20MB single-shot).
 * Returns the parsed raw extraction, `undefined` when Gemini is blocked or the uploader has not agreed (the caller falls back to the QR-bill),
 * or throws on an empty/invalid response.
 */
export async function geminiExtract(
  tenantId: string,
  /** Who uploaded the file: their consent decides. */
  uid: string | undefined,
  apiKey: string,
  localPath: string,
  mimeType: string,
  usage: OcrUsage,
  accountList: string,
): Promise<OcrRawExtraction | undefined> {
  const base64 = (await fs.readFile(localPath)).toString('base64');

  const result = await askGemini({
    tenantId,
    uid,
    feature: 'receipts',
    apiKey,
    request: {
      model: OCR_MODEL,
      contents: [
        { inlineData: { mimeType: mimeType || 'application/pdf', data: base64 } },
        buildOcrPrompt(usage, accountList),
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: OCR_RESPONSE_SCHEMA,
      },
    },
  });
  if (result.blocked) return undefined;

  const raw = result.response.text;
  if (!raw) throw new Error('Gemini returned an empty response');
  logger.debug('geminiExtract: raw response', { raw });
  return JSON.parse(raw) as OcrRawExtraction;
}
