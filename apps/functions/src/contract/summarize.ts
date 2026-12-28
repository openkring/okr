import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { getFirestore } from 'firebase-admin/firestore';
import { Type } from '@google/genai';

import { ContractDocumentCollection, ContractDocumentRef, ContractModel } from '@okr/shared-models';
import { askGemini, isGeminiBlocked } from '../_gemini';
import { privateBucket } from '../_storage/private-bucket';
import { OCR_MODEL } from '../ocr/gemini-extract';
import { loadViewer, loadWritableContract } from './caller';
import { pickSummarySource } from './contract-document.util';
import { contractTextFromFields } from './contract-text.util';
import { checkSummarySource, parseSummaryResponse } from './summarize.util';

import { onSecureCall } from '../_shared/secure-call';
const geminiApiKey = defineSecret('GEMINI_API_KEY');
const PROMPT = `Du erhältst einen Vertrag. Fasse ihn sachlich auf Deutsch in höchstens 8 Sätzen zusammen:
Parteien, Gegenstand, Laufzeit, Kündigung, Geldbeträge, Besonderheiten. Keine Personendaten ausser Namen
der Parteien. Schlage zusätzlich bis zu 5 kurze Stichworte vor.`;

/** On-demand abstract (spec 1.5 §7.3). Writes nothing: the form shows the proposal for review. */
export const summarizeContract = onSecureCall('summarizeContract',
  { region: 'europe-west6', enforceAppCheck: true, cors: true, secrets: [geminiApiKey], timeoutSeconds: 120, memory: '512MiB' },
  async (request: CallableRequest<{ contractKey?: string }>) => {
    const cf = 'summarizeContract';
    const viewer = await loadViewer(request, cf);
    const contractKey = request.data?.contractKey ?? '';
    const { data: contract } = await loadWritableContract(viewer, contractKey, cf);
    // Strict-safe: a missing flag counts as strictly confidential.
    if (contract['isStrictlyConfidential'] !== false) throw new HttpsError('failed-precondition', `${cf}: strictly confidential`);
    const source = pickSummarySource((contract['documents'] as ContractDocumentRef[]) ?? []);
    if (!source) throw new HttpsError('failed-precondition', `${cf}: no contract file`);
    const doc = (await getFirestore().collection(ContractDocumentCollection).doc(source.docKey).get()).data();
    const { fullPath, mimeType } = checkSummarySource(doc, contractKey, viewer.tenantId);
    // Blocked or without the caller's consent: no download, the text comes from the fields (counts the block as `withoutAi`).
    const withoutAi = () => ({ abstract: contractTextFromFields(contract as Partial<ContractModel>), suggestedTags: [], withoutAi: true as const });
    const uid = request.auth?.uid;
    if (await isGeminiBlocked({ tenantId: viewer.tenantId, uid, feature: 'contracts' })) return withoutAi();
    const [bytes] = await privateBucket().file(fullPath).download();
    const result = await askGemini({
      tenantId: viewer.tenantId,
      uid,
      feature: 'contracts',
      apiKey: geminiApiKey.value(),
      request: {
        model: OCR_MODEL,
        contents: [{ inlineData: { mimeType, data: bytes.toString('base64') } }, PROMPT],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: { abstract: { type: Type.STRING }, suggestedTags: { type: Type.ARRAY, items: { type: Type.STRING } } },
            required: ['abstract', 'suggestedTags'],
          },
        },
      },
    });
    if (result.blocked) return withoutAi();
    return parseSummaryResponse(result.response.text);
  },
);
