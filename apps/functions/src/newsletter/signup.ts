// apps/functions/src/newsletter/signup.ts
//
// Newsletter sign-up through the form builder (spec 1.169 §5.2). `createNewsletterSignup` stores a PENDING
// `newsletterSignups` doc — no person yet; `onNewsletterSignupCreated` mails the signed confirmation link
// (double opt-in). Confirming (Task 6) turns the signup into a person + subscription. An unconfirmed
// signup is left as it is and expires (Task 8). The address is never written to a log.

import { createHash } from 'node:crypto';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { defineSecret, projectID } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

import { HttpsError } from 'firebase-functions/v2/https';

import { GroupCollection, type Field, type GroupModel } from '@okr/shared-models';
import { isSectionOnlyImplicit, newsletterScopeOf } from '@okr/shared-util-core';

import { getAppEmailConfig } from '../auth/email-templates';
import { sendEmailViaProvider } from '../auth/email-transport';
import { invitationLinkSecret } from '../calendar/answer-link';
import { renderEmail } from '../email/render-email';
import { escapeHtml, mailErrorCode } from '../forms/filler-confirmation';
import { checkRateLimit as checkBucketLimit } from '../publicApi/rateLimit';
import { toStoreDateTime } from '../srv/zurich-time';
import { newsletterBlockEnabled } from './access';
import { newsletterConfirmUrl, newsletterFunctionUrl } from './newsletter-link';
import { normalizeEmail } from './subscriber.logic';
import { NewsletterSignupCollection, type NewsletterSignupDoc } from './types';

const REGION = 'europe-west6';
const mailtrapApiKey = defineSecret('MAILTRAP_APIKEY');

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long the confirmation link lives. */
export const SIGNUP_VALID_DAYS = 7;
/** At most this many confirmation mails to one address per tenant per day. */
export const SIGNUP_MAIL_PER_ADDRESS = { limit: 3, windowMs: DAY_MS, failClosed: true as const };

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export interface CreateNewsletterSignupInput {
  tenantId: string;
  formKey: string;
  /** the submitted values; `groupKey` is the section's implicit value */
  values: Record<string, unknown>;
  now: Date;
  /** FK -> prospects: an invitation from the marketing agent; carried through the double opt-in */
  prospectKey?: string;
  /**
   * The extra newsletters (spec 1.213 §5.7), already checked against what the form offers
   * (`keptExtraGroupKeys`). Never the raw client value.
   */
  extraGroupKeys?: string[];
}

/** Stores the pending sign-up and returns its key (the signed confirm link carries it). */
export async function createNewsletterSignup(db: Firestore, input: CreateNewsletterSignupInput): Promise<string> {
  const { tenantId, formKey, values, now } = input;
  const email = normalizeEmail(text(values['email']));
  if (!EMAIL_SHAPE.test(email)) throw new HttpsError('invalid-argument', 'Invalid values for fields: email');
  const doc: NewsletterSignupDoc = {
    tenants: [tenantId],
    groupKey: text(values['groupKey']),
    formKey,
    firstName: text(values['firstName']),
    lastName: text(values['lastName']),
    email,
    city: text(values['city']),
    createdAt: toStoreDateTime(now),
    expiresAt: toStoreDateTime(new Date(now.getTime() + SIGNUP_VALID_DAYS * DAY_MS)),
    state: 'pending',
    ...(text(input.prospectKey) !== '' ? { prospectKey: text(input.prospectKey) } : {}),
    ...(input.extraGroupKeys && input.extraGroupKeys.length > 0 ? { extraGroupKeys: [...input.extraGroupKeys] } : {}),
  };
  const ref = db.collection(NewsletterSignupCollection).doc();
  await ref.set(doc);
  return ref.id;
}

export interface NewsletterBranchInput extends CreateNewsletterSignupInput {
  isSpam: boolean;
  /** the form definition's fields */
  fields: Field[] | undefined;
}

/**
 * The `submitForm` branch of the `newsletterSignups` mapping. The group may only come from a verified page
 * section: the form must carry a section-only implicit `groupKey` field and the section must have resolved a
 * value for it, else the form is closed (nothing stored, the filler sees it). The fixed newsletter must be a
 * live `public` newsletter of the tenant and the `newsletter` block on (spec 1.213 §5.7, §5.9), else the form is
 * closed too — spam alike, so a bot gets the person's answer. Spam stores nothing and gets a random id.
 * `values.groupKeys` (the extra newsletters ticked on the website) is reduced to what the form offers; anything
 * else is dropped silently, so a stale page never blocks the main subscription.
 */
export async function submitNewsletterSignup(db: Firestore, input: NewsletterBranchInput): Promise<string> {
  const field = (Array.isArray(input.fields) ? input.fields : []).find((f) => f?.key === 'groupKey');
  const groupKey = text(input.values['groupKey']);
  if (!field || field.type !== 'implicit' || !isSectionOnlyImplicit(field) || groupKey === '') {
    logger.warn(`newsletter signup: form ${input.formKey} has no section-only groupKey — refused tenant=${input.tenantId}`);
    throw new HttpsError('failed-precondition', 'form-closed');
  }
  const fixed = await readFixedNewsletter(db, input.tenantId, groupKey);
  if (!fixed.open) {
    logger.warn(`newsletter signup: form ${input.formKey} — ${fixed.reason}, refused tenant=${input.tenantId}`);
    throw new HttpsError('failed-precondition', 'form-closed');
  }
  if (input.isSpam) return crypto.randomUUID();
  const extraGroupKeys = await keptExtraGroupKeys(db, input.tenantId, fixed, input.values['groupKeys']);
  return createNewsletterSignup(db, { ...input, extraGroupKeys });
}

/*-------------------- several newsletters on the website signup (spec 1.213 §5.7) --------------------*/

/** At most this many extra keys of a request are looked at; the rest is ignored. */
const MAX_REQUESTED_EXTRAS = 50;
/** At most this many group newsletters are offered on one form. */
const MAX_OPTIONS = 50;

/** One extra newsletter the website signup form offers: names only, nothing else of the group. */
export interface NewsletterOption {
  key: string;
  name: string;
  /** the owning group's name */
  ownerName: string;
}

/** A newsletter document a website visitor may pick as an extra: live, `public`, group-owned, of this tenant. */
function isOfferedGroupNewsletter(data: FirebaseFirestore.DocumentData | undefined, tenantId: string): boolean {
  if (!data) return false;
  const tenants = data['tenants'];
  return data['kind'] === 'newsletter'
    && data['isArchived'] !== true
    && Array.isArray(tenants) && tenants.includes(tenantId)
    && newsletterScopeOf(data as Pick<GroupModel, 'newsletterScope'>) === 'public'
    && data['parentModelType'] === 'group';
}

/**
 * The tenant's public group newsletters, sorted by name. Read by the `kind` and `newsletterScope` equalities
 * (single-field indexes, no composite index needed); tenant, archive and owner are filtered here.
 */
export async function publicGroupNewsletterOptions(db: Firestore, tenantId: string): Promise<NewsletterOption[]> {
  if (tenantId === '') return [];
  const snap = await db.collection(GroupCollection)
    .where('kind', '==', 'newsletter')
    .where('newsletterScope', '==', 'public')
    .get();
  return snap.docs
    .map((d) => ({ key: d.id, data: d.data() }))
    .filter(({ data }) => isOfferedGroupNewsletter(data, tenantId))
    .map(({ key, data }) => ({ key, name: text(data['name']), ownerName: text(data['parentName']) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de') || a.key.localeCompare(b.key))
    .slice(0, MAX_OPTIONS);
}

type FixedNewsletter = { open: true; key: string; orgOwned: boolean } | { open: false; reason: string };

/** The page's fixed newsletter: a live `public` newsletter of the tenant, with the `newsletter` block on. */
async function readFixedNewsletter(db: Firestore, tenantId: string, groupKey: string): Promise<FixedNewsletter> {
  if (groupKey === '') return { open: false, reason: 'no newsletter' };
  if (!(await newsletterBlockEnabled(db, tenantId))) return { open: false, reason: 'newsletter block off' };
  const snap = await db.collection(GroupCollection).doc(groupKey).get();
  const g = snap.data();
  const tenants = g?.['tenants'];
  if (!snap.exists || !g || g['kind'] !== 'newsletter' || g['isArchived'] === true || !Array.isArray(tenants) || !tenants.includes(tenantId)) {
    return { open: false, reason: 'no live newsletter' };
  }
  if (newsletterScopeOf(g as Pick<GroupModel, 'newsletterScope'>) !== 'public') return { open: false, reason: 'newsletter not public' };
  return { open: true, key: groupKey, orgOwned: g['parentModelType'] === 'org' };
}

/** The offered extras of a fixed newsletter: only next to an org-owned one, never the fixed one itself. */
async function optionsBeside(db: Firestore, tenantId: string, fixed: FixedNewsletter): Promise<NewsletterOption[]> {
  if (!fixed.open || !fixed.orgOwned) return [];
  return (await publicGroupNewsletterOptions(db, tenantId)).filter((o) => o.key !== fixed.key);
}

/**
 * The extra newsletters a form shows next to its fixed newsletter `groupKey` (for `getFormDefinition`): the
 * tenant's public group newsletters when the fixed one is a live, public, org-owned newsletter and the block is
 * on; else none.
 */
export async function newsletterOptionsFor(db: Firestore, tenantId: string, groupKey: string): Promise<NewsletterOption[]> {
  return optionsBeside(db, tenantId, await readFixedNewsletter(db, tenantId, groupKey));
}

/** The requested extra keys that the form offers, each once, in request order; anything else dropped. */
async function keptExtraGroupKeys(db: Firestore, tenantId: string, fixed: FixedNewsletter, requested: unknown): Promise<string[]> {
  if (!Array.isArray(requested) || requested.length === 0) return [];
  const wanted = [...new Set(requested.slice(0, MAX_REQUESTED_EXTRAS).filter((k): k is string => typeof k === 'string' && k !== ''))];
  if (wanted.length === 0) return [];
  const offered = new Set((await optionsBeside(db, tenantId, fixed)).map((o) => o.key));
  return wanted.filter((k) => offered.has(k));
}

/**
 * An extra newsletter of a signup, re-checked at confirmation: still live, `public`, group-owned and of the
 * tenant. Returns its name.
 */
export async function checkExtraNewsletter(db: Firestore, tenantId: string, groupKey: string): Promise<NewsletterGroupCheck> {
  if (groupKey === '') return { ok: false };
  const snap = await db.collection(GroupCollection).doc(groupKey).get();
  const g = snap.data();
  if (!snap.exists || !isOfferedGroupNewsletter(g, tenantId)) return { ok: false };
  return { ok: true, name: text(g?.['name']), subTitle: text(g?.['subTitle']) };
}

export type NewsletterGroupCheck = { ok: true; name: string; subTitle: string } | { ok: false };

/** A live newsletter group of this tenant: kind 'newsletter', not archived, `tenants` contains the tenant. */
export async function checkNewsletterGroup(db: Firestore, tenantId: string, groupKey: string): Promise<NewsletterGroupCheck> {
  if (groupKey === '') return { ok: false };
  const snap = await db.collection(GroupCollection).doc(groupKey).get();
  const g = snap.data();
  if (!snap.exists || !g) return { ok: false };
  const tenants = g['tenants'];
  if (g['kind'] !== 'newsletter' || g['isArchived'] === true || !Array.isArray(tenants) || !tenants.includes(tenantId)) return { ok: false };
  return { ok: true, name: text(g['name']), subTitle: text(g['subTitle']) };
}

/**
 * The canonical mailbox of an address: lowercase, no `+tag`, and for gmail.com / googlemail.com no dots in the
 * local part and googlemail.com mapped to gmail.com. Variants of one mailbox share one limit; never stored as
 * the address (the mail goes to the address as typed).
 */
export function mailboxKey(email: string): string {
  const lower = normalizeEmail(email);
  const at = lower.lastIndexOf('@');
  if (at <= 0) return lower;
  let local = lower.slice(0, at).split('+')[0];
  let domain = lower.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

/** The per-address limit key: the address is never in clear in the counter. */
function addressLimitKey(tenantId: string, email: string): string {
  return createHash('sha256').update(`${tenantId}|${mailboxKey(email)}`).digest('hex');
}

/** True when another live signup of this mailbox for this group already got a mail in the last 24 h. */
async function alreadyMailedRecently(db: Firestore, tenantId: string, signupKey: string, signup: NewsletterSignupDoc, now: Date): Promise<boolean> {
  const snap = await db.collection(NewsletterSignupCollection)
    .where('mailboxKey', '==', mailboxKey(signup.email))
    .where('groupKey', '==', signup.groupKey)
    .where('tenants', 'array-contains', tenantId)
    .get();
  const since = toStoreDateTime(new Date(now.getTime() - DAY_MS));
  const current = toStoreDateTime(now);
  return snap.docs.some((d) => {
    const o = d.data() as Partial<NewsletterSignupDoc>;
    return d.id !== signupKey && o.state === 'pending' && (o.mailedAt ?? '') >= since && (o.expiresAt ?? '') > current;
  });
}

function confirmationBody(name: string, subTitle: string, confirmUrl: string): string {
  const subject = subTitle !== '' ? ` (${escapeHtml(subTitle)})` : '';
  return [
    `<p>Du hast dich für den Newsletter <strong>${escapeHtml(name)}</strong>${subject} angemeldet. Damit wir dir den Newsletter schicken dürfen, bestätige bitte deine Anmeldung.</p>`,
    `<p><a href="${escapeHtml(confirmUrl)}" style="display:inline-block;padding:12px 24px;background:#1a73e8;color:#ffffff;text-decoration:none;border-radius:4px;">Anmeldung bestätigen</a></p>`,
    '<p>Wenn du dich nicht angemeldet hast, kannst du diese Mail ignorieren.</p>',
  ].join('\n');
}

export interface SignupMailContext {
  secret: string;
  projectId: string;
  /** for tests; defaults to the current time */
  now?: Date;
}

/**
 * Mails the confirmation link of a fresh sign-up. Sends nothing, and leaves the doc `pending`, when the
 * link secret is missing, the group is no live newsletter of the tenant, or the address hit its daily limit.
 * Logs tenant + reason only, never the address.
 */
export async function sendSignupConfirmation(db: Firestore, signupKey: string, signup: NewsletterSignupDoc, ctx: SignupMailContext): Promise<void> {
  const CF_NAME = 'onNewsletterSignupCreated';
  const tenantId = signup.tenants?.length === 1 ? signup.tenants[0] : '';
  if (tenantId === '') {
    logger.error(`${CF_NAME}: signup without exactly one tenant — no mail`);
    return;
  }
  if (ctx.secret === '') {
    logger.error(`${CF_NAME}: the link secret is not set — no mail tenant=${tenantId}`);
    return;
  }
  const group = await checkNewsletterGroup(db, tenantId, signup.groupKey);
  if (!group.ok) {
    logger.warn(`${CF_NAME}: no live newsletter group — no mail tenant=${tenantId}`);
    return;
  }
  if (await alreadyMailedRecently(db, tenantId, signupKey, signup, ctx.now ?? new Date())) {
    logger.warn(`${CF_NAME}: a confirmation for this mailbox and group was mailed in the last 24 h — no mail tenant=${tenantId}`);
    return;
  }
  const limit = await checkBucketLimit('newsletterSignupMail', addressLimitKey(tenantId, signup.email), SIGNUP_MAIL_PER_ADDRESS);
  if (!limit.allowed) {
    logger.warn(`${CF_NAME}: ${limit.unavailable ? 'limit unavailable' : 'address limit reached'} — no mail tenant=${tenantId}`);
    return;
  }
  try {
    const confirmUrl = newsletterConfirmUrl(newsletterFunctionUrl(ctx.projectId, 'newsletterConfirm'), signupKey, ctx.secret);
    const body = confirmationBody(group.name, group.subTitle, confirmUrl);
    const { html } = await renderEmail({ tenantId, layout: 'standard', body });
    const from = (await getAppEmailConfig(tenantId)).from;
    await sendEmailViaProvider('mailtrap_api', {
      from,
      to: [signup.email],
      subject: `Bitte bestätige deine Anmeldung zum Newsletter ${group.name}`,
      html,
    });
  } catch (e) {
    // a short code only: the provider's response can echo the address
    logger.error(`${CF_NAME}: failed to send confirmation tenant=${tenantId} code=${mailErrorCode(e)}`);
    return;
  }
  logger.info(`${CF_NAME}: confirmation sent tenant=${tenantId}`);
  try {
    await db.collection(NewsletterSignupCollection).doc(signupKey).update({
      mailboxKey: mailboxKey(signup.email),
      mailedAt: toStoreDateTime(ctx.now ?? new Date()),
    });
  } catch {
    // the mail is out; only the 24 h dedupe marker is missing
    logger.error(`${CF_NAME}: marker write failed after a successful send tenant=${tenantId}`);
  }
}

export const onNewsletterSignupCreated = onDocumentCreated(
  { document: `${NewsletterSignupCollection}/{signupKey}`, region: REGION, secrets: [invitationLinkSecret, mailtrapApiKey, 'SENTRY_FUNCTIONS_DSN'] },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    await sendSignupConfirmation(getFirestore(), snap.id, snap.data() as NewsletterSignupDoc, {
      secret: invitationLinkSecret.value(),
      projectId: projectID.value(),
    });
  },
);
