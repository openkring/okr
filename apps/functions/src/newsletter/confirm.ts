// apps/functions/src/newsletter/confirm.ts
//
// The link of the double-opt-in mail (spec 1.169 §5.3): `?s=<signupKey>&h=<signature>`. Unlike the
// unsubscribe link, confirming on GET is safe for link prefetch: a mail scanner only confirms an address
// whose owner received the mail at it, which is the very proof the double opt-in asks for. The sign-up doc
// is claimed inside subscribePerson's transaction, which serialises a double click.

import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { DocumentReference, Firestore, getFirestore } from 'firebase-admin/firestore';

import { ProspectCollection } from '@okr/shared-models';

import { invitationLinkSecret } from '../calendar/answer-link';
import { brandOf, NO_TENANT_LINKS, tenantLinks } from '../calendar/deliver';
import { answerResultPage, Brand } from '../calendar/mail';
import { ANSWER_PAGE_CSP } from '../email/mailing-answer.logic';
import { pageFrame } from '../email/mailing-answer';
import { toStoreDate, toStoreDateTime } from '../srv/zurich-time';
import { verifyNewsletterConfirm } from './newsletter-link';
import { checkExtraNewsletter, checkNewsletterGroup } from './signup';
import { subscribePerson } from './subscriber';
import { confirmOutcome, thanksMessage } from './confirm.logic';
import { NewsletterSignupCollection, NewsletterSignupDoc } from './types';

const CF_NAME = 'newsletterConfirm';
const TITLE = 'Newsletter';

function param(req: { query: Record<string, unknown> }, name: string): string {
  const value = req.query[name];
  return typeof value === 'string' ? value : '';
}

/**
 * True when the sign-up came from a marketing invitation (spec 1.192) whose prospect is withdrawn or no longer
 * exists. Defence in depth: `revokeProspect` deletes the pending sign-up, but a sign-up written before that
 * fix or racing the revoke must not subscribe the revoked lead either.
 */
async function prospectGone(db: Firestore, prospectKey: string | undefined): Promise<boolean> {
  if (!prospectKey) return false;
  const prospect = await db.collection(ProspectCollection).doc(prospectKey).get();
  return !prospect.exists || prospect.get('status') === 'withdrawn';
}

/** The extra newsletters of a signup that still pass the check (spec 1.213 §5.7), each once, with their names. */
async function liveExtras(db: Firestore, tenantId: string, signup: NewsletterSignupDoc): Promise<{ key: string; name: string }[]> {
  const keys = Array.isArray(signup.extraGroupKeys)
    ? [...new Set(signup.extraGroupKeys.filter((k): k is string => typeof k === 'string' && k !== '' && k !== signup.groupKey))]
    : [];
  const extras: { key: string; name: string }[] = [];
  for (const key of keys) {
    const check = await checkExtraNewsletter(db, tenantId, key);
    if (check.ok) extras.push({ key, name: check.name });
  }
  return extras;
}

/**
 * Turns a confirmed signup into its subscriptions and returns the names of the newsletters for the thank-you
 * page. The fixed newsletter goes first and claims the signup in its transaction, which serialises a double
 * click; the extra newsletters (re-checked: still live, public, group-owned, of the tenant) follow, each
 * idempotent (an active subscription is kept). When the claim was already taken by a parallel click, that
 * click subscribes the extras. A failing extra is logged and left out of the names; the others go on.
 */
export async function subscribeSignup(
  db: Firestore, ref: DocumentReference, signup: NewsletterSignupDoc, tenantId: string, groupName: string, now: Date,
): Promise<string[]> {
  const base = {
    tenantId, firstName: signup.firstName, lastName: signup.lastName, email: signup.email, city: signup.city,
    source: 'form' as const, formKey: signup.formKey,
    confirmedAt: toStoreDateTime(now), dateOfEntry: toStoreDate(now), prospectKey: signup.prospectKey ?? '',
  };
  // subscribePerson sets the sign-up to 'confirmed' in its own transaction (claimRef). A shared email or possible
  // duplicates become a task for the member admins.
  const main = await subscribePerson(db, { ...base, groupKey: signup.groupKey, groupName, claimRef: ref });
  logger.info(`${CF_NAME}: confirmed one sign-up (tenant ${tenantId}, ${main.outcome})`);
  const extras = await liveExtras(db, tenantId, signup);
  // `alreadySubscribed` without a matched person means the claim was taken (SubscribeResult.matchedExisting)
  if (main.outcome === 'alreadySubscribed' && !main.matchedExisting) return [groupName, ...extras.map((e) => e.name)];
  const names = [groupName];
  // one admin-task set per signup: the first subscription that is new notifies, the others stay quiet
  let notified = main.outcome === 'subscribed';
  for (const extra of extras) {
    try {
      const result = await subscribePerson(db, { ...base, groupKey: extra.key, groupName: extra.name, notifyAdmins: !notified });
      if (result.outcome === 'subscribed') notified = true;
      names.push(extra.name);
    } catch (err) {
      logger.error(`${CF_NAME}: extra newsletter failed (tenant ${tenantId})`, err);
    }
  }
  return names;
}

export const newsletterConfirm = onRequest(
  { region: 'europe-west6', secrets: [invitationLinkSecret, 'SENTRY_FUNCTIONS_DSN'], cors: false, maxInstances: 10 },
  async (req, res) => {
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Content-Security-Policy', ANSWER_PAGE_CSP);
    if (req.method !== 'GET' && req.method !== 'POST') { res.set('Allow', 'GET, POST'); res.status(405).send(''); return; }

    let brand: Brand = { appName: '' };
    try {
      const signupKey = param(req, 's');
      const sig = param(req, 'h');
      const secret = invitationLinkSecret.value();
      const show = (message: string, status = 200): void => {
        res.status(status).send(answerResultPage({ ...brand, title: TITLE, message }));
      };
      const INVALID = 'Dieser Link ist ungültig.';
      // Fail closed: without a secret no signature can be trusted — no reads, no writes.
      if (secret === '' || signupKey === '') { show(INVALID, 403); return; }

      const db = getFirestore();
      const ref = db.collection(NewsletterSignupCollection).doc(signupKey);
      const snap = await ref.get();
      const signup = snap.exists ? (snap.data() as NewsletterSignupDoc) : undefined;
      const tenantId = signup?.tenants?.[0] ?? '';
      const links = tenantId ? await tenantLinks(tenantId) : NO_TENANT_LINKS;
      brand = { ...brandOf(links), ...(tenantId ? { frame: await pageFrame(tenantId) } : {}) };

      const sigOk = verifyNewsletterConfirm(signupKey, sig, secret);
      const group = signup && sigOk ? await checkNewsletterGroup(db, tenantId, signup.groupKey) : { ok: false as const };
      const now = new Date();
      const outcome = confirmOutcome(signup, sigOk, group.ok, now, await prospectGone(db, signup?.prospectKey));

      if (outcome === 'invalid' || !signup || !group.ok) { show(INVALID, 403); return; }
      if (outcome === 'expired') { show('Dieser Bestätigungslink ist abgelaufen. Melde dich bitte noch einmal an.'); return; }
      if (outcome === 'alreadyConfirmed') {
        show(thanksMessage([group.name, ...(await liveExtras(db, tenantId, signup)).map((e) => e.name)]));
        return;
      }
      // every result shows the thank-you page
      show(thanksMessage(await subscribeSignup(db, ref, signup, tenantId, group.name, now)));
    } catch (err) {
      // Never log the key, signature, name or address — only that it failed.
      logger.error(`${CF_NAME}: failed`, err);
      if (res.headersSent) return;
      res.status(500).send(answerResultPage({ ...brand, title: 'Das hat nicht geklappt', message: 'Versuch es bitte nochmals.' }));
    }
  },
);
