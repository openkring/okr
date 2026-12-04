// apps/functions/src/marketing/ops.ts
//
// The three ops of `marketingAgent` (spec 1.192 §6.1–§6.2). Each returns a DRAFT; nothing is written
// to the prospect or sent. Order per call:
//   caller check (admin of the prospect's tenant, prospect not withdrawn/archived) → argument check
//   → window quota (5 per 10 min per caller) → monthly count < 10 else resource-exhausted
//   → work (website, Gemini) → on success incrementMonthlyCount → one `activities` audit doc.
// A failure before or during the Gemini call is not counted. The audit doc carries the op and the
// prospect key only, never prompt text.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { GoogleGenAI, type Schema } from '@google/genai';
import { ActivityCollection } from '@okr/shared-models';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';

import type { OpHandler } from '../_router';
import { checkWindowQuota, getMonthlyCount, incrementMonthlyCount } from '../_gateway/quota';
import type { GatewayContext, WindowLimit } from '../_gateway/provider';
import { OCR_MODEL } from '../ocr/gemini-extract';
import { loadAgentCaller, realCallerDeps, type AgentCaller, type CallerDeps } from './caller';
import {
  buildEnrichPrompt, buildFollowUpPrompt, buildSummaryPrompt, ENRICH_SCHEMA, FOLLOW_UP_KINDS, FOLLOW_UP_SCHEMA,
  parseEnrichResponse, parseFollowUpResponse, type EnrichDraft, type FollowUpDraft, type FollowUpKind,
  type TimelineEntry, type WebsitePage,
} from './prompts';
import { normaliseUrl, readWebsite } from './website';

export const MARKETING_PROVIDER_ID = 'marketing-agent';
/** D12: 5–10 calls per month for `kring`; the cap is 10. Per provider = per tenant while only `kring` uses it. */
export const MARKETING_MONTHLY_CAP = 10;
export const MARKETING_WINDOW: WindowLimit = { limit: 5, windowMs: 10 * 60_000 };
export const TIMELINE_LIMIT = 20;
const HINT_MAX = 500;

export interface MarketingDeps extends CallerDeps {
  checkWindow: typeof checkWindowQuota;
  getMonthlyCount: typeof getMonthlyCount;
  incrementMonthlyCount: typeof incrementMonthlyCount;
  readTimeline: (tenantId: string, prospectKey: string) => Promise<TimelineEntry[]>;
  /** Gemini call; with a schema the answer is JSON text. */
  generate: (prompt: string, schema?: Schema) => Promise<string>;
  readWebsite: (url: string, ctx: GatewayContext) => Promise<WebsitePage[]>;
  writeActivity: (doc: Record<string, unknown>) => Promise<void>;
  now: () => number;
}

/** The last 20 timeline entries of a prospect, newest first (index: tenants, isArchived, parentKey, creationDateTime desc). */
async function readTimelineFromFirestore(tenantId: string, prospectKey: string): Promise<TimelineEntry[]> {
  const snap = await getFirestore().collection('comments')
    .where('tenants', 'array-contains', tenantId)
    .where('isArchived', '==', false)
    .where('parentKey', '==', `prospect.${prospectKey}`)
    .orderBy('creationDateTime', 'desc')
    .limit(TIMELINE_LIMIT)
    .get();
  return snap.docs.map((d) => ({
    date: String(d.get('creationDateTime') ?? ''),
    kind: String(d.get('tags') ?? ''),
    text: String(d.get('description') ?? ''),
  }));
}

export function makeRealDeps(apiKey: () => string): MarketingDeps {
  return {
    ...realCallerDeps,
    checkWindow: checkWindowQuota,
    getMonthlyCount,
    incrementMonthlyCount,
    readTimeline: readTimelineFromFirestore,
    generate: async (prompt, schema) => {
      const ai = new GoogleGenAI({ apiKey: apiKey() });
      const response = await ai.models.generateContent({
        model: OCR_MODEL,
        contents: prompt,
        config: schema ? { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.4 } : { temperature: 0.4 },
      });
      return response.text ?? '';
    },
    readWebsite: (url, ctx) => readWebsite(url, ctx),
    writeActivity: async (doc) => {
      await getFirestore().collection(ActivityCollection).add({ ...doc, createdAt: FieldValue.serverTimestamp() });
    },
    now: () => Date.now(),
  };
}

type Op = 'summarize' | 'draftFollowUp' | 'enrichFromWebsite';

export function makeMarketingOps(deps: MarketingDeps): Record<Op, OpHandler> {
  /** Window, then the monthly cap; both before any upstream work. */
  async function checkQuota(caller: AgentCaller): Promise<GatewayContext> {
    const ctx: GatewayContext = { tenantId: caller.tenantId, uid: caller.uid, isAdmin: true };
    await deps.checkWindow(MARKETING_PROVIDER_ID, ctx, MARKETING_WINDOW);
    const used = await deps.getMonthlyCount(MARKETING_PROVIDER_ID, deps.now());
    if (used >= MARKETING_MONTHLY_CAP) {
      throw new HttpsError('resource-exhausted', 'Das Kontingent des Assistenten für diesen Monat ist aufgebraucht.', {
        used, cap: MARKETING_MONTHLY_CAP,
      });
    }
    return ctx;
  }

  async function generate(prompt: string, schema?: Schema): Promise<string> {
    try {
      return await deps.generate(prompt, schema);
    } catch (err) {
      logger.error('marketingAgent: Gemini call failed', err);
      throw new HttpsError('unavailable', 'Der Assistent ist gerade nicht erreichbar. Versuch es später nochmals.');
    }
  }

  /** After a successful op: count it, then write the audit row (best-effort). */
  async function finish(caller: AgentCaller, op: Op): Promise<void> {
    const nowMs = deps.now();
    await deps.incrementMonthlyCount(MARKETING_PROVIDER_ID, nowMs);
    const timestamp = getTodayStr(DateFormat.StoreDateTime);
    try {
      await deps.writeActivity({
        tenants: [caller.tenantId],
        isArchived: false,
        timestamp,
        scope: 'marketing-agent',
        action: op,
        roleNeeded: 'admin',
        payload: caller.prospect.okey,
        author: caller.author,
        index: `t:${timestamp} c:marketing-agent a:${op} p:${caller.author.label}`,
      });
    } catch (err) {
      logger.error('marketingAgent: could not write activity', err);
    }
  }

  return {
    summarize: async (request: CallableRequest<{ prospectKey?: unknown }>): Promise<{ summary: string }> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      await checkQuota(caller);
      const timeline = await deps.readTimeline(caller.tenantId, caller.prospect.okey);
      const summary = (await generate(buildSummaryPrompt(caller.prospect, timeline))).trim();
      if (!summary) throw new HttpsError('internal', 'Die Antwort des Assistenten war leer. Versuch es nochmals.');
      await finish(caller, 'summarize');
      return { summary };
    },

    draftFollowUp: async (request: CallableRequest<{ prospectKey?: unknown; kind?: unknown; hint?: unknown }>): Promise<FollowUpDraft> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      const kind = request.data?.kind;
      if (typeof kind !== 'string' || !FOLLOW_UP_KINDS.includes(kind as FollowUpKind)) {
        throw new HttpsError('invalid-argument', `kind: one of ${FOLLOW_UP_KINDS.join(', ')}`);
      }
      const rawHint = request.data?.hint;
      if (rawHint !== undefined && rawHint !== null && typeof rawHint !== 'string') throw new HttpsError('invalid-argument', 'hint: text');
      const hint = typeof rawHint === 'string' ? rawHint.slice(0, HINT_MAX) : undefined;
      await checkQuota(caller);
      const timeline = await deps.readTimeline(caller.tenantId, caller.prospect.okey);
      const raw = await generate(buildFollowUpPrompt(caller.prospect, timeline, kind as FollowUpKind, hint), FOLLOW_UP_SCHEMA);
      const draft = parseFollowUpResponse(raw);
      await finish(caller, 'draftFollowUp');
      return draft;
    },

    enrichFromWebsite: async (request: CallableRequest<{ prospectKey?: unknown; url?: unknown }>): Promise<EnrichDraft> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      if (typeof request.data?.url !== 'string' || request.data.url.trim() === '') {
        throw new HttpsError('invalid-argument', 'Bitte gib eine Website-Adresse an.');
      }
      const url = normaliseUrl(request.data.url);
      const ctx = await checkQuota(caller);
      const pages = await deps.readWebsite(url, ctx);
      const raw = await generate(buildEnrichPrompt(caller.prospect, pages), ENRICH_SCHEMA);
      const draft = parseEnrichResponse(raw, url);
      await finish(caller, 'enrichFromWebsite');
      return draft;
    },
  };
}
