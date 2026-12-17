import { NewsletterSubscriptionModel, ProspectMilestone, ProspectMilestoneKind, ProspectModel, ProspectStage, PROSPECT_MILESTONE_KINDS, ProspectStatus, PROSPECT_STAGES, type TextBlock } from '@okr/shared-models';
import { addDuration, getTodayStr, isAfterOrEqualDate } from '@okr/shared-util-core';
import type { ProspectI18n } from './prospect-i18n';

/**
 * The deal-registration rules of C5 §3, as pure functions.
 *
 * All four decisions of §7 (agreed 2026-08-07) live here:
 *  - **conversion is observed, never self-declared** — only a C3 metering push naming the tenant
 *    converts a lead, so a partner cannot register revenue by asserting it;
 *  - **a claim protects the account for three months**, then returns it to open competition;
 *  - **a consent revocation beats an active claim, immediately**;
 *  - **a partner may decline early**, returning the lead at once instead of letting it rot.
 *
 * Dates are `DateFormat.StoreDate` strings throughout (`yyyymmdd…`) and are compared with the
 * shared date utilities — never with `Date` arithmetic of our own (CLAUDE.md).
 */

/** The D7 protection window (C5 §3). */
/** The platform tenant: only there the claim/partner, agent, Versand and chart parts of the CRM show (spec 1.209 §4.10). Same value as `PLATFORM_TENANT` in `apps/functions/src/business/shared.ts`. */
export const PLATFORM_TENANT = 'kring';

export const CLAIM_MONTHS = 3;

/** Retention of an unconverted lead, in months — the existing `APPLICATION_RECORD` tier (§7). */
export const PROSPECT_RETENTION_MONTHS = 24;

export interface ClaimResult {
  ok: boolean;
  /** Why a claim was refused — a partner-facing reason, not an exception. */
  reason?: 'not-open' | 'withdrawn' | 'already-claimed';
  prospect: ProspectModel;
}

/** A lead is claimable only while it is genuinely in the pool. */
export function canClaim(prospect: ProspectModel, today = getTodayStr()): boolean {
  if (prospect.revokedAt.length > 0) return false;
  if (prospect.status === 'open') return true;
  // A claim whose window has elapsed is claimable again even before the sweep has run: the
  // expiry is a fact about the date, not about whether a scheduled job has noticed it yet.
  return prospect.status === 'claimed' && isClaimExpired(prospect, today);
}

export function isClaimExpired(prospect: ProspectModel, today = getTodayStr()): boolean {
  if (prospect.status !== 'claimed' || prospect.claimExpiresAt.length === 0) return false;
  return isAfterOrEqualDate(today, prospect.claimExpiresAt);
}

/**
 * Claim a lead for a partner — this IS the deal registration (C5 §1), not a separate step.
 *
 * Returns a NEW model rather than mutating: the caller writes it, and a refused claim must leave
 * the stored record byte-identical so two partners racing on the same lead cannot both half-write.
 */
export function claimProspect(
  prospect: ProspectModel, partnerKey: string, today = getTodayStr(),
): ClaimResult {
  if (prospect.revokedAt.length > 0) {
    return { ok: false, reason: 'withdrawn', prospect };
  }
  if (!canClaim(prospect, today)) {
    return {
      ok: false,
      reason: prospect.status === 'claimed' ? 'already-claimed' : 'not-open',
      prospect,
    };
  }
  return {
    ok: true,
    prospect: {
      ...prospect,
      status: 'claimed',
      claimedByPartnerKey: partnerKey,
      claimedAt: today,
      claimExpiresAt: addDuration(today, { months: CLAIM_MONTHS }),
    },
  };
}

/**
 * Return an expired or declined claim to the pool.
 *
 * `expired` and a voluntary early decline produce the same end state — the lead is open again —
 * but only the expiry marks the record, because "this partner gave it back" and "this partner sat
 * on it for three months" are different facts about the partner, and the pool should not blur them.
 */
export function releaseClaim(prospect: ProspectModel, declined = false): ProspectModel {
  if (prospect.status !== 'claimed') return prospect;
  return {
    ...prospect,
    status: declined ? 'open' : 'expired',
    claimedByPartnerKey: '',
    claimedAt: '',
    claimExpiresAt: '',
  };
}

/** After a sweep, `expired` leads are back in the pool — the status is a record of what happened. */
export function isInPool(prospect: ProspectModel, today = getTodayStr()): boolean {
  if (prospect.revokedAt.length > 0 || prospect.status === 'converted') return false;
  return prospect.status === 'open' || prospect.status === 'expired'
    || (prospect.status === 'claimed' && isClaimExpired(prospect, today));
}

/**
 * Mark a lead converted — **only** from an observed C3 metering push (§7).
 *
 * `tenantId` is the partner tenant that appeared in the payload; the claim holder must match, or
 * the push is naming a lead that is not theirs and the conversion is refused. That is the whole
 * anti-self-declaration property: a partner cannot convert a lead they do not hold.
 */
export function convertProspect(
  prospect: ProspectModel, partnerKey: string, tenantId: string, today = getTodayStr(),
): ProspectModel | undefined {
  if (prospect.status !== 'claimed' || prospect.claimedByPartnerKey !== partnerKey) return undefined;
  return {
    ...prospect,
    status: 'converted',
    convertedTenantId: tenantId,
    convertedAt: today,
  };
}

/**
 * Apply a consent revocation. Effective against bkaiser **immediately**, whatever the claim state.
 *
 * The record is kept in `withdrawn` (not deleted here) for exactly as long as it takes to notify
 * the claiming partner — `partnerToNotify` is that address. Their own copy is their own duty: they
 * became an independent controller the moment they received the lead (Vertragswerk Teil III.2),
 * and bkaiser cannot delete data inside a partner's installation. The erasure of the prospect's own
 * data in `kring` runs through `subject-data-map.ts` like every other subject.
 */
export function revokeConsent(
  prospect: ProspectModel, today = getTodayStr(),
): { prospect: ProspectModel; partnerToNotify: string } {
  const partnerToNotify = prospect.status === 'claimed' ? prospect.claimedByPartnerKey : '';
  return {
    prospect: {
      ...prospect,
      status: 'withdrawn',
      revokedAt: today,
      claimedByPartnerKey: '',
      claimedAt: '',
      claimExpiresAt: '',
    },
    partnerToNotify,
  };
}

/**
 * Row-level visibility (C5 §5): a partner sees the open pool and their own claims, **never**
 * another partner's claim. Enforced again in the query/rules — this function is what the UI and
 * the callable agree on, not the security boundary by itself.
 */
export function isVisibleToPartner(
  prospect: ProspectModel, partnerKey: string, today = getTodayStr(),
): boolean {
  if (prospect.revokedAt.length > 0) return false;
  if (prospect.claimedByPartnerKey === partnerKey) return true;
  return isInPool(prospect, today);
}

/** The date an unconverted lead may be deleted — retention runs from the last contact (§7). */
export function retentionDueDate(lastContactAt: string): string {
  return addDuration(lastContactAt, { months: PROSPECT_RETENTION_MONTHS });
}

/** Statuses that keep a lead out of the pool for good — useful for list filters and counts. */
export const TERMINAL_STATUSES: readonly ProspectStatus[] = ['converted', 'withdrawn'];

/** Fields a CRM write (rules, Task 2) may touch. */
export const CRM_EDITABLE_FIELDS: readonly string[] = [
  'stage', 'lostReason', 'nextStep', 'nextStepDate', 'website', 'city', 'orgSize', 'enrichedAt',
  'summary', 'summaryAt', 'name', 'notes', 'tags', 'contactName', 'segment', 'index',
  'personKey', 'locationKey', 'source', 'milestones',
];

/** Effective stage: a stage set by hand wins; a converted legacy doc without `stage` is a customer, any other new. */
export function prospectStage(p: ProspectModel): ProspectStage {
  return p.stage || (p.status === 'converted' ? 'customer' : 'new');
}

/** True when the next step is due (today or earlier) and the lead is not in a terminal state. */
export function isDue(p: ProspectModel, today = getTodayStr()): boolean {
  if (!p.nextStepDate) return false;
  if (p.status === 'withdrawn' || p.isArchived) return false;
  const stage = prospectStage(p);
  if (stage === 'customer' || stage === 'lost') return false;
  return p.nextStepDate <= today;
}

/** The agent must never act on a withdrawn or archived lead. */
export function isAgentAllowed(p: ProspectModel): boolean {
  return p.status !== 'withdrawn' && !p.isArchived;
}

/** Any live lead may change its stage by hand, a converted one included (spec 1.209). */
export function isStageChangeable(p: ProspectModel): boolean {
  return isAgentAllowed(p);
}

/** Sources only the Cloud Functions write (signup origin, form default); never accepted from a client write. */
export const FUNCTION_SOURCES: readonly string[] = ['self-signup', 'kring.ch'];
export const SOURCE_MAX_LENGTH = 40;

/**
 * Whether a client may write `source` (spec 1.209 §4.4: a free list per tenant) — a short string that is
 * not a function-written value. Mirror: `prospectSourceOk` in firestore.rules.
 */
export function isWritableSource(source: unknown): source is string {
  return typeof source === 'string' && source.length >= 1 && source.length <= SOURCE_MAX_LENGTH && !FUNCTION_SOURCES.includes(source);
}

/** A self-signup lead keeps its source (it is evidence of consent); manual ones may be corrected. */
export function isSourceEditable(source: string): boolean {
  return source !== 'self-signup';
}

/** Text of the system comment written on a stage change, e.g. `Stufe: Demo → Trial`. */
export function stageChangeText(
  from: ProspectStage, to: ProspectStage, labels: Record<ProspectStage, string>,
): string {
  return `Stufe: ${labels[from]} → ${labels[to]}`;
}

export function countByStage(ps: ProspectModel[]): Record<ProspectStage, number> {
  const counts = Object.fromEntries(PROSPECT_STAGES.map(s => [s, 0])) as Record<ProspectStage, number>;
  for (const p of ps) counts[prospectStage(p)]++;
  return counts;
}

// --- marketing agent (spec 1.192 §6) ---

/** The three kinds of follow-up the agent drafts (`marketingAgent` op `draftFollowUp`). */
export type FollowUpKind = 'after-demo' | 'after-call' | 'reminder';
export const FOLLOW_UP_KINDS: readonly FollowUpKind[] = ['after-demo', 'after-call', 'reminder'];

/** The prospect fields «Website auslesen» may suggest. */
export type EnrichableField = 'name' | 'segment' | 'city' | 'orgSize' | 'website';
export const ENRICHABLE_FIELDS: readonly EnrichableField[] = ['name', 'segment', 'city', 'orgSize', 'website'];

/** What the callable returns besides the draft: the requests left this month. `withoutAi`: made without Gemini; missing means false. */
export interface AgentQuota { quotaLeft: number; withoutAi?: boolean }
export interface AgentSummary extends AgentQuota { summary: string }
/** `body` is simple `<p>` html, escaped by the server. */
export interface AgentFollowUp extends AgentQuota { subject: string; body: string }
export interface AgentEnrichment extends AgentQuota {
  fields: Partial<Record<EnrichableField, string>>;
  email?: string;
  phone?: string;
}
/** One drafted article block of a newsletter; `html` is escaped `<p>` html from the server. */
export interface AgentNewsletterBlock { title: string; html: string }
export interface AgentNewsletter extends AgentQuota { subject: string; blocks: AgentNewsletterBlock[] }
export type AgentDraft = AgentSummary | AgentFollowUp | AgentEnrichment | AgentNewsletter;

/** One line of the website diff: the stored value and the suggestion. */
export interface EnrichmentRow {
  field: EnrichableField | 'email' | 'phone';
  oldValue: string;
  newValue: string;
}

/** What the user accepted from a website diff. */
export interface EnrichmentChoice {
  fields: Partial<Record<EnrichableField, string>>;
  email?: string;
  phone?: string;
}

const digitsOf = (s: string): string => s.replace(/\D/g, '');

/**
 * The rows worth asking about: a suggestion that is not empty and differs from what is stored.
 * An e-mail or phone already among the prospect's addresses is not offered again; `oldValue` of
 * those rows is the first known one, for orientation only (a new one is added, never replaced).
 */
export function enrichmentRows(
  p: ProspectModel, draft: Pick<AgentEnrichment, 'fields' | 'email' | 'phone'>,
  knownEmails: string[] = [], knownPhones: string[] = [],
): EnrichmentRow[] {
  const rows: EnrichmentRow[] = [];
  for (const field of ENRICHABLE_FIELDS) {
    const newValue = String(draft.fields?.[field] ?? '').trim();
    const oldValue = String(p[field] ?? '');
    if (newValue && newValue !== oldValue) rows.push({ field, oldValue, newValue });
  }
  const email = (draft.email ?? '').trim();
  if (email && !knownEmails.some(e => e.trim().toLowerCase() === email.toLowerCase())) {
    rows.push({ field: 'email', oldValue: knownEmails[0] ?? '', newValue: email });
  }
  const phone = (draft.phone ?? '').trim();
  if (phone && !knownPhones.some(t => digitsOf(t) === digitsOf(phone))) {
    rows.push({ field: 'phone', oldValue: knownPhones[0] ?? '', newValue: phone });
  }
  return rows;
}

/** The accepted rows as a choice: prospect fields apart from the contact data. */
export function enrichmentChoice(rows: EnrichmentRow[]): EnrichmentChoice {
  const choice: EnrichmentChoice = { fields: {} };
  for (const row of rows) {
    if (row.field === 'email') choice.email = row.newValue;
    else if (row.field === 'phone') choice.phone = row.newValue;
    else choice.fields[row.field] = row.newValue;
  }
  return choice;
}

/** Which plain message a failed agent call gets. */
export type AgentErrorKind = 'quota' | 'not_allowed' | 'article' | 'website' | 'url' | 'no_email' | 'no_group' | 'other';

/**
 * Maps a callable error (code with or without the `functions/` prefix, plus `details.reason`) to a
 * message kind. The server's codes (apps/functions/src/marketing):
 * - `resource-exhausted`: the monthly quota or the rate window;
 * - `permission-denied`, and `failed-precondition` **without** a reason: not an admin, or the lead is
 *   withdrawn / archived (caller.ts);
 * - website op, `failed-precondition` **with** a reason (blocked, too-large, content-type, robots) or
 *   `unavailable` with one (unreachable): the site could not be read (website.ts);
 * - website op, `invalid-argument`: the address is missing or not valid;
 * - `unavailable` without a reason is the assistant itself being down (ops.ts), never the website;
 * - newsletter invitation, `failed-precondition` with reason `no-email` / `no-group` (invite.ts);
 * - newsletter draft, `permission-denied` with reason `article`: a ticked article is not usable (ops.ts) — any
 *   other refusal of the draft (not an admin, not the platform tenant) stays `not_allowed`.
 */
export function agentErrorKind(code: string | undefined, op?: string, reason?: string): AgentErrorKind {
  const c = (code ?? '').replace(/^functions\//, '');
  const website = op === 'enrichFromWebsite';
  if (c === 'resource-exhausted') return 'quota';
  if (c === 'permission-denied') return op === 'draftNewsletter' && reason === 'article' ? 'article' : 'not_allowed';
  if (c === 'failed-precondition' && reason === 'no-email') return 'no_email';
  if (c === 'failed-precondition' && reason === 'no-group') return 'no_group';
  if (c === 'failed-precondition') return website && !!reason ? 'website' : 'not_allowed';
  if (c === 'unavailable') return website && !!reason ? 'website' : 'other';
  if (c === 'invalid-argument' && website) return 'url';
  return 'other';
}

/** Overdue first: the due list sorted by `nextStepDate`, then by name. */
export function sortByNextStep(ps: ProspectModel[]): ProspectModel[] {
  return [...ps].sort((a, b) =>
    (a.nextStepDate || '99999999').localeCompare(b.nextStepDate || '99999999') || a.name.localeCompare(b.name));
}

/** The prospect's newsletter line: no subscription, at least one active, or only ended ones. */
export type NewsletterState = 'none' | 'active' | 'ended';

/**
 * State of a prospect's subscriptions (`newsletterSubscriptions` with `prospectKey`). A subscription is active
 * while it is not archived and has no `dateOfExit`; legacy docs may lack the field, so it is read as ''.
 */
export function newsletterState(subs: NewsletterSubscriptionModel[]): NewsletterState {
  if (subs.length === 0) return 'none';
  return subs.some((s) => !s.isArchived && (s.dateOfExit ?? '') === '') ? 'active' : 'ended';
}

/** What the `inviteToNewsletter` op answers. */
export type NewsletterInviteState = 'invited' | 'already-subscribed' | 'recently-invited';

// --- newsletter draft (op `draftNewsletter`, spec 1.192 phase 2) ---

/** At most this many articles go into one draft (the server refuses more). */
export const NEWSLETTER_MAX_ARTICLES = 5;
/** The picker offers the latest this many articles of the tenant. */
export const NEWSLETTER_ARTICLE_CHOICES = 10;
/** The hint is cut to this length by the server. */
export const NEWSLETTER_HINT_MAX = 500;

/** One article the newsletter picker offers. `date` is the StoreDate it was published, or ''. */
export interface NewsletterArticleOption { key: string; title: string; date: string }

/** A draft needs a ticked article or a hint, and at most `NEWSLETTER_MAX_ARTICLES` articles. */
export function canDraftNewsletter(articleKeys: readonly string[], hint: string): boolean {
  if (articleKeys.length > NEWSLETTER_MAX_ARTICLES) return false;
  return articleKeys.length > 0 || hint.trim() !== '';
}

/**
 * The picker's rows from the tenant's articles, already sorted newest first (`articlesToInsert`): the first
 * `max`, titled by their title or else their key.
 */
export function newsletterArticleOptions(
  articles: readonly { okey: string; title?: string; properties?: object }[], max = NEWSLETTER_ARTICLE_CHOICES,
): NewsletterArticleOption[] {
  return articles.slice(0, max).map(a => {
    const date = (a.properties as { datePublished?: unknown } | undefined)?.datePublished;
    return { key: a.okey, title: (a.title ?? '').trim() || a.okey, date: typeof date === 'string' ? date : '' };
  });
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The drafted blocks as text blocks of the Versand editor: the title (escaped) as a heading over its html. */
export function newsletterMailBlocks(blocks: readonly AgentNewsletterBlock[], newId: () => string): TextBlock[] {
  return blocks.map(b => {
    const title = b.title.trim();
    return { id: newId(), type: 'text', html: `${title ? `<h2>${escapeHtml(title)}</h2>` : ''}${b.html}` };
  });
}

/** The milestones of a lead in delivery order, one per kind (the first wins). Legacy docs have none. */
export function milestonesOf(p: ProspectModel): ProspectMilestone[] {
  const seen = new Map<ProspectMilestoneKind, ProspectMilestone>();
  for (const m of p.milestones ?? []) if (!seen.has(m.kind)) seen.set(m.kind, m);
  return PROSPECT_MILESTONE_KINDS.flatMap((k) => seen.get(k) ?? []);
}

/** Adds an empty milestone of `kind`, or removes it when present. The result is in delivery order. */
export function toggleMilestone(ms: ProspectMilestone[], kind: ProspectMilestoneKind): ProspectMilestone[] {
  if (ms.some((m) => m.kind === kind)) return ms.filter((m) => m.kind !== kind);
  const added: ProspectMilestone = { kind, effortDays: 0, tenantId: '', dueDate: '', doneDate: '' };
  return PROSPECT_MILESTONE_KINDS.flatMap((k) => (k === kind ? [added] : ms.filter((m) => m.kind === k)));
}

/** Sum of the effort of the given milestones, in days. */
export function totalEffort(ms: ProspectMilestone[]): number {
  return ms.reduce((sum, m) => sum + (m.effortDays || 0), 0);
}

/** The tenant a lead went live in, once the `live` milestone has both a tenant and a done date. */
export function liveTenant(p: ProspectModel): { tenantId: string; doneDate: string } | undefined {
  const live = milestonesOf(p).find((m) => m.kind === 'live');
  return live && live.tenantId && live.doneDate ? { tenantId: live.tenantId, doneDate: live.doneDate } : undefined;
}

/** The plain-language name of a milestone kind, from the resolved i18n strings. */
export function milestoneKindLabel(i18n: Pick<ProspectI18n, 'milestone_kind_website' | 'milestone_kind_prototype' | 'milestone_kind_migration' | 'milestone_kind_live'>, kind: ProspectMilestoneKind): string {
  return { website: i18n.milestone_kind_website, prototype: i18n.milestone_kind_prototype,
    migration: i18n.milestone_kind_migration, live: i18n.milestone_kind_live }[kind]();
}

/** What `prospectUserHistory` returns for the CRM chart: users per month plus the go-live markers. */
export interface UserHistory {
  /** yyyyMM, ascending. */
  months: string[];
  /** Total users of all tenants per month, same length as `months`. */
  totals: number[];
  /** Tenants that went live, with the month of the `live` milestone (yyyyMM). */
  live: { tenantId: string; month: string; name: string; logoUrl: string }[];
}
