// apps/functions/src/marketing/ops.ts
//
// The ops of `marketingAgent` (spec 1.192 §6.1–§6.2). Each Gemini op returns a DRAFT; nothing is written
// to the prospect or sent. Order per call:
//   caller check (admin of the prospect's tenant, prospect not withdrawn/archived; `draftNewsletter`: admin
//   of the platform tenant `kring`) → argument check (and the newsletter's group and articles)
//   → window quota (5 per 10 min per caller) → monthly count < 10 else resource-exhausted
//   → work (website, Gemini) → on success incrementMonthlyCount → one `activities` audit doc.
// A failure before or during the Gemini call is not counted. The audit doc carries the op and the
// prospect key only (`draftNewsletter`: `newsletter:<groupKey>`, which no prospect key can equal), never prompt text.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { GoogleGenAI, type Schema } from '@google/genai';
import type { Firestore } from 'firebase-admin/firestore';
import { ActivityCollection, SectionCollection } from '@okr/shared-models';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';

import type { OpHandler } from '../_router';
import { checkWindowQuota, getMonthlyCount, incrementMonthlyCount } from '../_gateway/quota';
import type { GatewayContext, WindowLimit } from '../_gateway/provider';
import { OCR_MODEL } from '../ocr/gemini-extract';
import { checkNewsletterGroup } from '../newsletter/signup';
import { PLATFORM_TENANT } from '../business/shared';
import { loadAdminCaller, loadAgentCaller, realCallerDeps, type AdminCaller, type CallerDeps } from './caller';
import {
  articleSource, buildEnrichPrompt, buildFollowUpPrompt, buildNewsletterPrompt, buildSummaryPrompt, ENRICH_SCHEMA,
  FOLLOW_UP_KINDS, FOLLOW_UP_SCHEMA, NEWSLETTER_MAX_ARTICLES, NEWSLETTER_SCHEMA, parseEnrichResponse, parseFollowUpResponse,
  parseNewsletterResponse, type EnrichDraft, type FollowUpDraft, type FollowUpKind, type NewsletterDraft,
  type NewsletterSource, type TimelineEntry, type WebsitePage,
} from './prompts';
import { inviteProspectToNewsletter, type InviteState } from './invite';
import { normaliseUrl, readWebsite } from './website';

export const MARKETING_PROVIDER_ID = 'marketing-agent';

/**
 * Monthly counter id per tenant (`_apiQuota/marketing-agent:<tenantId>_<month>`): any tenant admin can
 * create a prospect, so a provider-wide counter would let one tenant use up another's calls.
 */
export function monthlyQuotaId(tenantId: string): string {
  return `${MARKETING_PROVIDER_ID}:${tenantId}`;
}
/** D12: 5–10 calls per month for `kring`; the cap is 10 per tenant and month. */
export const MARKETING_MONTHLY_CAP = 10;
export const MARKETING_WINDOW: WindowLimit = { limit: 5, windowMs: 10 * 60_000 };
export const TIMELINE_LIMIT = 20;
const HINT_MAX = 500;
const KEY = /^[A-Za-z0-9_-]{1,128}$/;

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
  db: () => Firestore;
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
    // tags may also carry `milestone:<kind>` ("call,milestone:website"): the agent sees the activity type only
    kind: String(d.get('tags') ?? '').split(',').map((t) => t.trim()).find((t) => t && !t.startsWith('milestone:')) ?? '',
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
    db: () => getFirestore(),
  };
}

type Op = 'summarize' | 'draftFollowUp' | 'enrichFromWebsite' | 'inviteToNewsletter' | 'draftNewsletter';

/**
 * The ticked articles of a newsletter draft: published `sections` of type `article` of the caller's tenant (the
 * picker offers no other). A missing key, another type, an unpublished or another tenant's article read the same
 * (permission-denied), so the op reveals nothing.
 */
async function readNewsletterSources(db: Firestore, tenantId: string, keys: string[]): Promise<NewsletterSource[]> {
  const snaps = await Promise.all(keys.map((key) => db.collection(SectionCollection).doc(key).get()));
  return snaps.map((snap) => {
    const data = snap.exists ? snap.data() : undefined;
    const tenants = data?.['tenants'];
    if (!data || data['type'] !== 'article' || data['state'] !== 'published' || data['isArchived'] === true
      || !Array.isArray(tenants) || !tenants.includes(tenantId)) {
      throw new HttpsError('permission-denied', 'Dieser Artikel ist nicht verfügbar.', { reason: 'article' });
    }
    return articleSource(data);
  });
}

/** Every op response carries the calls left this month for the caller's tenant (after this call). */
export interface QuotaLeft {
  quotaLeft: number;
}

export function makeMarketingOps(deps: MarketingDeps): Record<Op, OpHandler> {
  /** Window, then the tenant's monthly cap; both before any upstream work. Returns the count used so far. */
  async function checkQuota(caller: AdminCaller): Promise<{ ctx: GatewayContext; used: number }> {
    const ctx: GatewayContext = { tenantId: caller.tenantId, uid: caller.uid, isAdmin: true };
    await deps.checkWindow(MARKETING_PROVIDER_ID, ctx, MARKETING_WINDOW);
    const used = await deps.getMonthlyCount(monthlyQuotaId(caller.tenantId), deps.now());
    if (used >= MARKETING_MONTHLY_CAP) {
      throw new HttpsError('resource-exhausted', 'Das Kontingent des Assistenten für diesen Monat ist aufgebraucht.', {
        used, cap: MARKETING_MONTHLY_CAP,
      });
    }
    return { ctx, used };
  }

  async function generate(prompt: string, schema?: Schema): Promise<string> {
    try {
      return await deps.generate(prompt, schema);
    } catch (err) {
      logger.error('marketingAgent: Gemini call failed', err);
      throw new HttpsError('unavailable', 'Der Assistent ist gerade nicht erreichbar. Versuch es später nochmals.');
    }
  }

  /**
   * After a successful op: count it, write the audit row (best-effort); returns the calls left this month.
   * `payload` is the prospect key, or `newsletter:<groupKey>` for a newsletter draft (no prospect).
   */
  async function finish(caller: AdminCaller, op: Op, used: number, payload: string): Promise<number> {
    const nowMs = deps.now();
    await deps.incrementMonthlyCount(monthlyQuotaId(caller.tenantId), nowMs);
    const timestamp = getTodayStr(DateFormat.StoreDateTime);
    try {
      await deps.writeActivity({
        tenants: [caller.tenantId],
        isArchived: false,
        timestamp,
        scope: 'marketing-agent',
        action: op,
        roleNeeded: 'admin',
        payload,
        author: caller.author,
        index: `t:${timestamp} c:marketing-agent a:${op} p:${caller.author.label}`,
      });
    } catch (err) {
      logger.error('marketingAgent: could not write activity', err);
    }
    return Math.max(0, MARKETING_MONTHLY_CAP - (used + 1));
  }

  return {
    summarize: async (request: CallableRequest<{ prospectKey?: unknown }>): Promise<{ summary: string } & QuotaLeft> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      const { used } = await checkQuota(caller);
      const timeline = await deps.readTimeline(caller.tenantId, caller.prospect.okey);
      const summary = (await generate(buildSummaryPrompt(caller.prospect, timeline))).trim();
      if (!summary) throw new HttpsError('internal', 'Die Antwort des Assistenten war leer. Versuch es nochmals.');
      const quotaLeft = await finish(caller, 'summarize', used, caller.prospect.okey);
      return { summary, quotaLeft };
    },

    draftFollowUp: async (request: CallableRequest<{ prospectKey?: unknown; kind?: unknown; hint?: unknown }>): Promise<FollowUpDraft & QuotaLeft> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      const kind = request.data?.kind;
      if (typeof kind !== 'string' || !FOLLOW_UP_KINDS.includes(kind as FollowUpKind)) {
        throw new HttpsError('invalid-argument', `kind: one of ${FOLLOW_UP_KINDS.join(', ')}`);
      }
      const rawHint = request.data?.hint;
      if (rawHint !== undefined && rawHint !== null && typeof rawHint !== 'string') throw new HttpsError('invalid-argument', 'hint: text');
      const hint = typeof rawHint === 'string' ? rawHint.slice(0, HINT_MAX) : undefined;
      const { used } = await checkQuota(caller);
      const timeline = await deps.readTimeline(caller.tenantId, caller.prospect.okey);
      const raw = await generate(buildFollowUpPrompt(caller.prospect, timeline, kind as FollowUpKind, hint), FOLLOW_UP_SCHEMA);
      const draft = parseFollowUpResponse(raw);
      const quotaLeft = await finish(caller, 'draftFollowUp', used, caller.prospect.okey);
      return { ...draft, quotaLeft };
    },

    enrichFromWebsite: async (request: CallableRequest<{ prospectKey?: unknown; url?: unknown }>): Promise<EnrichDraft & QuotaLeft> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      if (typeof request.data?.url !== 'string' || request.data.url.trim() === '') {
        throw new HttpsError('invalid-argument', 'Bitte gib eine Website-Adresse an.');
      }
      const url = normaliseUrl(request.data.url);
      const { ctx, used } = await checkQuota(caller);
      const pages = await deps.readWebsite(url, ctx);
      const raw = await generate(buildEnrichPrompt(caller.prospect, pages), ENRICH_SCHEMA);
      const draft = parseEnrichResponse(raw, url);
      const quotaLeft = await finish(caller, 'enrichFromWebsite', used, caller.prospect.okey);
      return { ...draft, quotaLeft };
    },

    // no Gemini, no window or monthly quota and no activity row: it only stores a pending sign-up (invite.ts)
    inviteToNewsletter: async (request: CallableRequest<{ prospectKey?: unknown; groupKey?: unknown }>): Promise<{ state: InviteState }> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      return inviteProspectToNewsletter(deps.db(), caller, request.data?.groupKey, new Date(deps.now()));
    },

    // no prospect: the ticked `kring` articles and the hint are the only sources. Every argument, the group and the
    // articles are checked before the quota, so a bad request spends nothing.
    draftNewsletter: async (request: CallableRequest<{ groupKey?: unknown; hint?: unknown; articleKeys?: unknown }>): Promise<NewsletterDraft & QuotaLeft> => {
      const caller = await loadAdminCaller(request, deps);
      // the platform's own newsletter from its own `kring` articles (spec 1.192 §9): another tenant's admin is refused
      if (caller.tenantId !== PLATFORM_TENANT) throw new HttpsError('permission-denied', 'Nur für Admins von Kring.');
      const { groupKey, hint: rawHint, articleKeys: rawKeys } = request.data ?? {};
      if (typeof groupKey !== 'string' || !KEY.test(groupKey)) throw new HttpsError('invalid-argument', 'groupKey is required');
      if (rawHint !== undefined && rawHint !== null && typeof rawHint !== 'string') throw new HttpsError('invalid-argument', 'hint: text');
      const hint = typeof rawHint === 'string' ? rawHint.trim().slice(0, HINT_MAX) : '';
      if (rawKeys !== undefined && rawKeys !== null && !Array.isArray(rawKeys)) throw new HttpsError('invalid-argument', 'articleKeys: list');
      const keys = (rawKeys ?? []) as unknown[];
      if (keys.some((k) => typeof k !== 'string' || !KEY.test(k))) throw new HttpsError('invalid-argument', 'articleKeys: keys');
      const articleKeys = [...new Set(keys as string[])];
      if (articleKeys.length > NEWSLETTER_MAX_ARTICLES) throw new HttpsError('invalid-argument', `articleKeys: at most ${NEWSLETTER_MAX_ARTICLES}`);
      if (articleKeys.length === 0 && hint === '') throw new HttpsError('invalid-argument', 'Wähle einen Artikel oder gib einen Hinweis an.');

      const db = deps.db();
      const group = await checkNewsletterGroup(db, caller.tenantId, groupKey);
      if (!group.ok) throw new HttpsError('failed-precondition', 'Dieser Newsletter ist nicht verfügbar.', { reason: 'no-group' });
      const sources = await readNewsletterSources(db, caller.tenantId, articleKeys);

      const { used } = await checkQuota(caller);
      const raw = await generate(buildNewsletterPrompt(sources, hint, group.name), NEWSLETTER_SCHEMA);
      const draft = parseNewsletterResponse(raw);
      const quotaLeft = await finish(caller, 'draftNewsletter', used, `newsletter:${groupKey}`);
      return { ...draft, quotaLeft };
    },
  };
}
