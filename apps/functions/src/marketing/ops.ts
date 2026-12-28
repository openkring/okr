// apps/functions/src/marketing/ops.ts
//
// The ops of `marketingAgent` (spec 1.192 §6.1–§6.2). Each Gemini op returns a DRAFT; nothing is written
// to the prospect or sent. Order per call:
//   caller check (admin of the prospect's tenant, prospect not withdrawn/archived; `draftNewsletter`: admin
//   of the platform tenant `kring`) → argument check (and the newsletter's group and articles)
//   → window quota (5 per 10 min per caller) → Gemini blocked? → monthly count < 10 else resource-exhausted
//   → work (website, Gemini) → on success incrementMonthlyCount → one `activities` audit doc.
// Gemini blocked (budget used up, operator block): the draft is made from the data itself (fallback.util.ts),
// `withoutAi: true`, no monthly cap check and nothing counted (spec 2026-12-16 §6.4). If Google refuses the call
// itself, the cap was already checked; that case is not counted either.
// A failure before or during the Gemini call is not counted. The audit doc carries the op and the
// prospect key only (`draftNewsletter`: `newsletter:<groupKey>`, which no prospect key can equal), never prompt text.

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import type { Schema } from '@google/genai';
import type { Firestore } from 'firebase-admin/firestore';
import { ActivityCollection, newsArticleUrl, SectionCollection, WebsiteCollection, type ArticleSection } from '@okr/shared-models';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';

import type { OpHandler } from '../_router';
import { checkWindowQuota, getMonthlyCount, incrementMonthlyCount } from '../_gateway/quota';
import type { GatewayContext, WindowLimit } from '../_gateway/provider';
import { askGemini, isGeminiBlocked } from '../_gemini';
import { OCR_MODEL } from '../ocr/gemini-extract';
import type { SiteFacts } from '../web-extract/rule-answer.util';
import { checkNewsletterGroup } from '../newsletter/signup';
import { PLATFORM_TENANT } from '../business/shared';
import { articleBlocks, enrichFromFacts, fixedFollowUp, timelineSummary } from './fallback.util';
import { loadAdminCaller, loadAgentCaller, realCallerDeps, type AdminCaller, type CallerDeps } from './caller';
import {
  articleSource, buildEnrichPrompt, buildFollowUpPrompt, buildNewsletterPrompt, buildSummaryPrompt, ENRICH_SCHEMA,
  FOLLOW_UP_KINDS, FOLLOW_UP_SCHEMA, NEWSLETTER_MAX_ARTICLES, NEWSLETTER_SCHEMA, parseEnrichResponse, parseFollowUpResponse,
  parseNewsletterResponse, type EnrichDraft, type FollowUpDraft, type FollowUpKind, type NewsletterDraft,
  type NewsletterSource, type TimelineEntry, type WebsitePage,
} from './prompts';
import { inviteProspectToNewsletter, type InviteState } from './invite';
import { normaliseUrl, readSiteFacts, readWebsite } from './website';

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

/** Who asks: their consent decides, their tenant is counted. */
type AiUser = { tenantId: string; uid: string };

export interface MarketingDeps extends CallerDeps {
  checkWindow: typeof checkWindowQuota;
  getMonthlyCount: typeof getMonthlyCount;
  incrementMonthlyCount: typeof incrementMonthlyCount;
  readTimeline: (tenantId: string, prospectKey: string) => Promise<TimelineEntry[]>;
  /** No Gemini for this caller (no consent, budget, operator block): the drafts are made without it. Records one blocked use unless only the consent is missing. */
  isBlocked: (who: AiUser) => Promise<boolean>;
  /** Gemini call; with a schema the answer is JSON text. `undefined`: blocked, or Google refused. */
  generate: (who: AiUser, prompt: string, schema?: Schema) => Promise<string | undefined>;
  readWebsite: (url: string, ctx: GatewayContext) => Promise<WebsitePage[]>;
  /** The site's own facts (name, place, contact), read under the same guards as `readWebsite`, without Gemini. */
  readSiteFacts: (url: string) => Promise<SiteFacts>;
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
    isBlocked: (who) => isGeminiBlocked({ ...who, feature: 'marketing' }),
    generate: async (who, prompt, schema) => {
      const result = await askGemini({
        ...who,
        feature: 'marketing',
        apiKey: apiKey(),
        request: {
          model: OCR_MODEL,
          contents: prompt,
          config: schema ? { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.4 } : { temperature: 0.4 },
        },
      });
      return result.blocked ? undefined : (result.response.text ?? '');
    },
    readWebsite: (url, ctx) => readWebsite(url, ctx),
    readSiteFacts: (url) => readSiteFacts(url),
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
async function readNewsletterSources(db: Firestore, tenantId: string, keys: string[]): Promise<{ sources: NewsletterSource[]; docs: Record<string, unknown>[] }> {
  const snaps = await Promise.all(keys.map((key) => db.collection(SectionCollection).doc(key).get()));
  const docs: Record<string, unknown>[] = [];
  const sources = snaps.map((snap) => {
    const data = snap.exists ? snap.data() : undefined;
    const tenants = data?.['tenants'];
    if (!data || data['type'] !== 'article' || data['state'] !== 'published' || data['isArchived'] === true
      || !Array.isArray(tenants) || !tenants.includes(tenantId)) {
      throw new HttpsError('permission-denied', 'Dieser Artikel ist nicht verfügbar.', { reason: 'article' });
    }
    docs.push({ ...data, okey: snap.id });
    return articleSource(data);
  });
  return { sources, docs };
}

/**
 * The public page of each article, for the draft without Gemini; '' = none. Read only then. The website of the tenant is the
 * `websites` doc with the tenant's key, as the mail editor reads it; a failed read means no links, not a failed draft.
 */
async function withArticleUrls(db: Firestore, tenantId: string, sources: NewsletterSource[], docs: Record<string, unknown>[]): Promise<NewsletterSource[]> {
  if (sources.length === 0) return sources;
  try {
    const snap = await db.collection(WebsiteCollection).doc(tenantId).get();
    const domain = snap.exists ? snap.data()?.['domain'] : undefined;
    const site = snap.exists ? { okey: snap.id, domain: typeof domain === 'string' ? domain : '' } : undefined;
    return sources.map((source, i) => ({ ...source, url: newsArticleUrl(site, docs[i] as unknown as ArticleSection) ?? '' }));
  } catch (err) {
    logger.error('marketingAgent: could not read the website for article links', err);
    return sources;
  }
}

function aiUser(caller: AdminCaller): AiUser {
  return { tenantId: caller.tenantId, uid: caller.uid };
}

/** Every op response carries the calls left this month for the caller's tenant (after this call). */
export interface QuotaLeft {
  quotaLeft: number;
}

export function makeMarketingOps(deps: MarketingDeps): Record<Op, OpHandler> {
  /**
   * Window, then the block check, then (only when Gemini may be used) the tenant's monthly cap; all before any upstream work.
   * `used` is the count so far; a blocked run only reads it, for the calls left, and never refuses on it.
   */
  async function checkQuota(caller: AdminCaller): Promise<{ ctx: GatewayContext; used: number; blocked: boolean }> {
    const ctx: GatewayContext = { tenantId: caller.tenantId, uid: caller.uid, isAdmin: true };
    await deps.checkWindow(MARKETING_PROVIDER_ID, ctx, MARKETING_WINDOW);
    const blocked = await deps.isBlocked(aiUser(caller));
    const used = await deps.getMonthlyCount(monthlyQuotaId(caller.tenantId), deps.now());
    if (!blocked && used >= MARKETING_MONTHLY_CAP) {
      throw new HttpsError('resource-exhausted', 'Das Kontingent des Assistenten für diesen Monat ist aufgebraucht.', {
        used, cap: MARKETING_MONTHLY_CAP,
      });
    }
    return { ctx, used, blocked };
  }

  /** The Gemini answer; `undefined` when it is blocked or Google refused: the caller makes the draft from the data. */
  async function generate(caller: AdminCaller, prompt: string, schema?: Schema): Promise<string | undefined> {
    try {
      return await deps.generate(aiUser(caller), prompt, schema);
    } catch (err) {
      logger.error('marketingAgent: Gemini call failed', err);
      throw new HttpsError('unavailable', 'Der Assistent ist gerade nicht erreichbar. Versuch es später nochmals.');
    }
  }

  /**
   * After a successful op: count it (not a run without Gemini), write the audit row (best-effort); returns the calls left this month.
   * `payload` is the prospect key, or `newsletter:<groupKey>` for a newsletter draft (no prospect).
   */
  async function finish(caller: AdminCaller, op: Op, used: number, payload: string, withoutAi: boolean): Promise<number> {
    const nowMs = deps.now();
    if (!withoutAi) await deps.incrementMonthlyCount(monthlyQuotaId(caller.tenantId), nowMs);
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
    return Math.max(0, MARKETING_MONTHLY_CAP - (withoutAi ? used : used + 1));
  }

  return {
    summarize: async (request: CallableRequest<{ prospectKey?: unknown }>): Promise<{ summary: string; withoutAi?: true } & QuotaLeft> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      const { used, blocked } = await checkQuota(caller);
      const timeline = await deps.readTimeline(caller.tenantId, caller.prospect.okey);
      const raw = blocked ? undefined : await generate(caller, buildSummaryPrompt(caller.prospect, timeline));
      if (raw === undefined) {
        const quotaLeft = await finish(caller, 'summarize', used, caller.prospect.okey, true);
        return { summary: timelineSummary(timeline), quotaLeft, withoutAi: true };
      }
      const summary = raw.trim();
      if (!summary) throw new HttpsError('internal', 'Die Antwort des Assistenten war leer. Versuch es nochmals.');
      const quotaLeft = await finish(caller, 'summarize', used, caller.prospect.okey, false);
      return { summary, quotaLeft };
    },

    draftFollowUp: async (request: CallableRequest<{ prospectKey?: unknown; kind?: unknown; hint?: unknown }>): Promise<FollowUpDraft & { withoutAi?: true } & QuotaLeft> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      const kind = request.data?.kind;
      if (typeof kind !== 'string' || !FOLLOW_UP_KINDS.includes(kind as FollowUpKind)) {
        throw new HttpsError('invalid-argument', `kind: one of ${FOLLOW_UP_KINDS.join(', ')}`);
      }
      const rawHint = request.data?.hint;
      if (rawHint !== undefined && rawHint !== null && typeof rawHint !== 'string') throw new HttpsError('invalid-argument', 'hint: text');
      const hint = typeof rawHint === 'string' ? rawHint.slice(0, HINT_MAX) : undefined;
      const { used, blocked } = await checkQuota(caller);
      const timeline = blocked ? [] : await deps.readTimeline(caller.tenantId, caller.prospect.okey);
      const raw = blocked ? undefined : await generate(caller, buildFollowUpPrompt(caller.prospect, timeline, kind as FollowUpKind, hint), FOLLOW_UP_SCHEMA);
      if (raw === undefined) {
        const quotaLeft = await finish(caller, 'draftFollowUp', used, caller.prospect.okey, true);
        return { ...fixedFollowUp(kind as FollowUpKind, caller.prospect.contactName), quotaLeft, withoutAi: true };
      }
      const draft = parseFollowUpResponse(raw);
      const quotaLeft = await finish(caller, 'draftFollowUp', used, caller.prospect.okey, false);
      return { ...draft, quotaLeft };
    },

    enrichFromWebsite: async (request: CallableRequest<{ prospectKey?: unknown; url?: unknown }>): Promise<EnrichDraft & { withoutAi?: true } & QuotaLeft> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      if (typeof request.data?.url !== 'string' || request.data.url.trim() === '') {
        throw new HttpsError('invalid-argument', 'Bitte gib eine Website-Adresse an.');
      }
      const url = normaliseUrl(request.data.url);
      const { ctx, used, blocked } = await checkQuota(caller);
      let raw: string | undefined;
      if (!blocked) {
        const pages = await deps.readWebsite(url, ctx);
        raw = await generate(caller, buildEnrichPrompt(caller.prospect, pages), ENRICH_SCHEMA);
      }
      if (raw === undefined) {
        // the site is read again, now for its own facts: the text cache keeps no html, and this path is rare
        const facts = await deps.readSiteFacts(url);
        const quotaLeft = await finish(caller, 'enrichFromWebsite', used, caller.prospect.okey, true);
        return { ...enrichFromFacts(facts, url), quotaLeft, withoutAi: true };
      }
      const draft = parseEnrichResponse(raw, url);
      const quotaLeft = await finish(caller, 'enrichFromWebsite', used, caller.prospect.okey, false);
      return { ...draft, quotaLeft };
    },

    // no Gemini, no window or monthly quota and no activity row: it only stores a pending sign-up (invite.ts)
    inviteToNewsletter: async (request: CallableRequest<{ prospectKey?: unknown; groupKey?: unknown }>): Promise<{ state: InviteState }> => {
      const caller = await loadAgentCaller(request, request.data?.prospectKey, deps);
      return inviteProspectToNewsletter(deps.db(), caller, request.data?.groupKey, new Date(deps.now()));
    },

    // no prospect: the ticked `kring` articles and the hint are the only sources. Every argument, the group and the
    // articles are checked before the quota, so a bad request spends nothing.
    draftNewsletter: async (request: CallableRequest<{ groupKey?: unknown; hint?: unknown; articleKeys?: unknown }>): Promise<NewsletterDraft & { withoutAi?: true } & QuotaLeft> => {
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
      const { sources, docs } = await readNewsletterSources(db, caller.tenantId, articleKeys);

      const { used, blocked } = await checkQuota(caller);
      const raw = blocked ? undefined : await generate(caller, buildNewsletterPrompt(sources, hint, group.name), NEWSLETTER_SCHEMA);
      if (raw === undefined) {
        const quotaLeft = await finish(caller, 'draftNewsletter', used, `newsletter:${groupKey}`, true);
        return { ...articleBlocks(await withArticleUrls(db, caller.tenantId, sources, docs), hint), quotaLeft, withoutAi: true };
      }
      const draft = parseNewsletterResponse(raw);
      const quotaLeft = await finish(caller, 'draftNewsletter', used, `newsletter:${groupKey}`, false);
      return { ...draft, quotaLeft };
    },
  };
}
