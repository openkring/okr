import { GoogleGenAI } from '@google/genai';

/** The only place that constructs the SDK client; a call that bypasses askGemini is not counted. */
export function geminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({ apiKey });
}
