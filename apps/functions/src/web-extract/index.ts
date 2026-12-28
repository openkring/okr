import { type Schema, Type } from '@google/genai';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { defineSecret } from 'firebase-functions/params';
import { type CallableRequest, HttpsError } from 'firebase-functions/v2/https';

import { AddressCollection, AppConfigCollection, OrgCollection, PersonCollection } from '@okr/shared-models';
import { zurichStoreDate } from '@okr/shared-util-core';
import type { ExtractWebAddressRequest, ExtractWebAddressResponse, FetchWebImageRequest, FetchWebImageResponse } from '@okr/web-extract-util';

import { askGemini } from '../_gemini';
import { loadViewer } from '../contract/caller';
import { OCR_MODEL } from '../ocr/gemini-extract';
import { ExtractError, toExtractError } from './extract-error';
import { buildPageInput, buildPrompt, type SubjectKind, validateExtraction } from './extraction.util';
import { isImageSignature, signImageUrl } from './image-signature.util';
import { sniffImageType } from './image-type.util';
import { readSite } from './read-site';
import { ruleAnswer } from './rule-answer.util';
import { WebFetcher } from './web-fetch';

import { onSecureCall } from '../_shared/secure-call';
const geminiApiKey = defineSecret('GEMINI_API_KEY');
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ROLES = ['memberAdmin', 'admin'];
const KEY = /^[A-Za-z0-9_-]{1,64}$/;

const text: Schema = { type: Type.STRING };
const flag: Schema = { type: Type.BOOLEAN };
const texts: Schema = { type: Type.ARRAY, items: text };
const list = (properties: Record<string, Schema>, required: string[]): Schema =>
  ({ type: Type.ARRAY, items: { type: Type.OBJECT, properties, required } });
const addresses = list({
  channel: { type: Type.STRING, enum: ['email', 'phone', 'postal', 'web'] }, value: text,
  streetName: text, streetNumber: text, zipCode: text, city: text, countryCode: text,
}, ['channel']);
const orgLinks = list({ orgName: text, role: text, from: text }, ['orgName']);

const RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    date: text, addresses, summary: text, imageUrls: texts, work: orgLinks, memberships: orgLinks,
    relatives: list({ firstName: text, lastName: text, relation: text, isMinor: flag }, ['firstName', 'lastName', 'relation']),
    persons: list({
      firstName: text, lastName: text, role: text, isMember: flag, isMinor: flag, dateOfBirth: text, addresses, summary: text, imageUrls: texts,
    }, ['firstName', 'lastName', 'isMinor']),
  },
  required: ['addresses', 'summary', 'persons'],
};

interface WebAddress { url: string; tenantId: string; kind: SubjectKind; parentOkey: string }

/** The stored web address, after the checks that decide whether the action is offered at all (spec 1.230 §3). */
async function loadWebAddress(request: CallableRequest<unknown>, cf: string): Promise<WebAddress> {
  const viewer = await loadViewer(request, cf);
  if (!ROLES.some((role) => viewer.roles[role] === true)) throw new HttpsError('permission-denied', `${cf}: memberAdmin only`);
  const addressKey = (request.data as { addressKey?: unknown } | null)?.addressKey;
  if (typeof addressKey !== 'string' || !KEY.test(addressKey)) throw new HttpsError('invalid-argument', `${cf}: addressKey`);
  const db = getFirestore();
  const [addressSnap, configSnap] = await Promise.all([
    db.collection(AddressCollection).doc(addressKey).get(),
    db.collection(AppConfigCollection).doc(viewer.tenantId).get(),
  ]);
  const address = addressSnap.data();
  // a foreign address reads as missing: its existence is nobody's business here
  if (!address || !Array.isArray(address['tenants']) || !address['tenants'].includes(viewer.tenantId) || address['isArchived'] === true) {
    throw new HttpsError('not-found', `${cf}: address not found`);
  }
  if (configSnap.data()?.['integrations']?.['gemini'] !== true) throw new HttpsError('failed-precondition', `${cf}: gemini is not enabled`);
  const parent = /^(person|org)\.([A-Za-z0-9_-]+)$/.exec(String(address['parentKey'] ?? ''));
  if (address['addressChannel'] !== 'web' || !parent) throw new HttpsError('failed-precondition', `${cf}: not a web address`);
  return { url: String(address['url'] ?? ''), tenantId: viewer.tenantId, kind: parent[1] as SubjectKind, parentOkey: parent[2] };
}

async function loadSubjectName(address: WebAddress, cf: string): Promise<string> {
  const collection = address.kind === 'person' ? PersonCollection : OrgCollection;
  const subject = (await getFirestore().collection(collection).doc(address.parentOkey).get()).data();
  if (!subject || !Array.isArray(subject['tenants']) || !subject['tenants'].includes(address.tenantId)) {
    throw new HttpsError('not-found', `${cf}: subject not found`);
  }
  return address.kind === 'person' ? `${subject['firstName'] ?? ''} ${subject['lastName'] ?? ''}`.trim() : String(subject['name'] ?? '');
}

/** The client shows the message of `details.reason`; the log names the reason only, never the address or its content. */
function toHttpsError(error: unknown, cf: string): HttpsError {
  if (error instanceof HttpsError) return error;
  const { code } = error instanceof ExtractError ? error : toExtractError(error);
  logger.info(`${cf}: ${code}`);
  return new HttpsError('failed-precondition', `${cf}: ${code}`, { reason: code });
}

/** The model's answer, or `undefined` when Gemini is not used (no consent of the caller, budget used up, blocked by the operator, refused by Google). */
async function askModel(prompt: string, input: string, who: { tenantId: string; uid: string | undefined }, cf: string): Promise<{ answer: unknown } | undefined> {
  try {
    const result = await askGemini({
      ...who,
      feature: 'webExtract',
      apiKey: geminiApiKey.value(),
      request: {
        model: OCR_MODEL,
        contents: input,
        config: { systemInstruction: prompt, responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA, temperature: 0 },
      },
    });
    return result.blocked ? undefined : { answer: JSON.parse(result.response.text ?? '') };
  } catch (e) {
    // name and status only: the message of a parse error quotes the answer
    logger.warn(`${cf}: model call failed`, { name: (e as Error)?.name, status: (e as { status?: number })?.status });
    throw new ExtractError('failed');
  }
}

/** Reads the website of a stored web address and returns what it says about its owner. Stores nothing (spec 1.230 §4). */
export const extractWebAddress = onSecureCall('extractWebAddress',
  { region: 'europe-west6', enforceAppCheck: true, cors: true, secrets: [geminiApiKey], timeoutSeconds: 180, memory: '512MiB' },
  async (request: CallableRequest<ExtractWebAddressRequest>): Promise<ExtractWebAddressResponse> => {
    const cf = 'extractWebAddress';
    const address = await loadWebAddress(request, cf);
    const subjectName = await loadSubjectName(address, cf);
    try {
      const { pages, movedTo } = await readSite(address.url, new WebFetcher());
      const asked = await askModel(buildPrompt(address.kind, subjectName), buildPageInput(pages), { tenantId: address.tenantId, uid: request.auth?.uid }, cf);
      const extraction = validateExtraction(asked ? asked.answer : ruleAnswer(pages), { kind: address.kind, pages, movedTo, today: zurichStoreDate() });
      const imageUrls = [...extraction.imageUrls, ...extraction.persons.flatMap((p) => p.imageUrls)];
      const sign = (url: string): string => signImageUrl(geminiApiKey.value(), address.tenantId, request.data.addressKey, url);
      return { ...extraction, imageSignatures: Object.fromEntries(imageUrls.map((url) => [url, sign(url)])), ...(asked ? {} : { withoutAi: true }) };
    } catch (e) {
      throw toHttpsError(e, cf);
    }
  },
);

/** Returns the bytes of a portrait or logo found by extractWebAddress; the browser may not load it itself (spec 1.230 §7). */
export const fetchWebImage = onSecureCall('fetchWebImage',
  { region: 'europe-west6', enforceAppCheck: true, cors: true, secrets: [geminiApiKey], timeoutSeconds: 60, memory: '256MiB' },
  async (request: CallableRequest<FetchWebImageRequest>): Promise<FetchWebImageResponse> => {
    const cf = 'fetchWebImage';
    const { tenantId } = await loadWebAddress(request, cf);
    const { imageUrl, addressKey, signature } = request.data;
    if (typeof imageUrl !== 'string' || imageUrl.length > 2000) throw new HttpsError('invalid-argument', `${cf}: imageUrl`);
    if (!isImageSignature(signature, geminiApiKey.value(), tenantId, addressKey, imageUrl)) throw new HttpsError('permission-denied', `${cf}: signature`);
    try {
      const { body } = await new WebFetcher().fetch(imageUrl, MAX_IMAGE_BYTES + 1);
      const mimeType = body.length <= MAX_IMAGE_BYTES ? sniffImageType(body) : undefined;
      if (!mimeType) throw new ExtractError('failed');
      return { mimeType, base64: body.toString('base64') };
    } catch (e) {
      throw toHttpsError(e, cf);
    }
  },
);
