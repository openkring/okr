// apps/functions/src/marketing/invite.ts
//
// Op `inviteToNewsletter` (spec 1.192 phase 2): the marketing agent invites a prospect to a newsletter of the
// tenant. It stores a pending `newsletterSignups` doc carrying `prospectKey`; the existing double opt-in mail
// (`onNewsletterSignupCreated`) then asks the prospect to confirm. Nothing is subscribed here and no Gemini,
// quota or activity is involved. The prospect's address is read with the Admin SDK and never returned or logged.

import { HttpsError } from 'firebase-functions/v2/https';
import type { Firestore } from 'firebase-admin/firestore';

import { AddressCollection, NewsletterSubscriptionCollection } from '@okr/shared-models';

import { prospectEmailsByKey } from '../email/prospect-recipient';
import { checkNewsletterGroup, createNewsletterSignup, mailboxKey } from '../newsletter/signup';
import { normalizeEmail } from '../newsletter/subscriber.logic';
import { isActiveSubscription } from '../newsletter/tenant-link.logic';
import { NewsletterSignupCollection, type NewsletterSignupDoc } from '../newsletter/types';
import { toStoreDateTime } from '../srv/zurich-time';
import type { AgentCaller } from './caller';

export type InviteState = 'invited' | 'already-subscribed' | 'recently-invited';

const DAY_MS = 24 * 60 * 60 * 1000;
const KEY = /^[A-Za-z0-9_-]{1,128}$/;

/** `Anna Maria Muster` → first `Anna`, last `Maria Muster`; a single word is the first name. */
export function splitContactName(contactName: string): { firstName: string; lastName: string } {
  const [first = '', ...rest] = contactName.trim().split(/\s+/);
  return { firstName: first, lastName: rest.join(' ') };
}

/** True when a person of the tenant with this e-mail address has an active subscription to the group. */
async function isAlreadySubscribed(db: Firestore, tenantId: string, groupKey: string, email: string, typed: string): Promise<boolean> {
  const spellings = [...new Set([email, typed])];
  const snap = await db.collection(AddressCollection).where('addressChannel', '==', 'email').where('email', 'in', spellings).get();
  const personKeys = [...new Set(snap.docs.map((d) => d.data())
    .filter((a) => a['isArchived'] !== true && Array.isArray(a['tenants']) && (a['tenants'] as string[]).includes(tenantId))
    .map((a) => String(a['parentKey'] ?? ''))
    .filter((k) => k.startsWith('person.'))
    .map((k) => k.slice('person.'.length))
    .filter((k) => k !== ''))];
  for (const personKey of personKeys) {
    const subs = await db.collection(NewsletterSubscriptionCollection)
      .where('tenants', 'array-contains', tenantId)
      .where('personKey', '==', personKey)
      .where('groupKey', '==', groupKey)
      .get();
    if (subs.docs.some((d) => isActiveSubscription(d.data()))) return true;
  }
  return false;
}

/**
 * True when a live pending sign-up of this mailbox for this group was created or mailed in the last 24 h: the
 * double-opt-in mail would be dropped (one confirmation per mailbox and group per day), so no second one is made.
 */
async function wasInvitedRecently(db: Firestore, tenantId: string, groupKey: string, email: string, now: Date): Promise<boolean> {
  const since = toStoreDateTime(new Date(now.getTime() - DAY_MS));
  const current = toStoreDateTime(now);
  const base = () => db.collection(NewsletterSignupCollection).where('tenants', 'array-contains', tenantId).where('groupKey', '==', groupKey);
  // the mailbox key is set only once the mail went out; a signup not mailed yet is found by its address
  const [byMailbox, byEmail] = await Promise.all([base().where('mailboxKey', '==', mailboxKey(email)).get(), base().where('email', '==', email).get()]);
  return [...byMailbox.docs, ...byEmail.docs].some((d) => {
    const o = d.data() as Partial<NewsletterSignupDoc>;
    return o.state === 'pending' && (o.expiresAt ?? '') > current && (o.mailedAt || o.createdAt || '') >= since;
  });
}

export async function inviteProspectToNewsletter(db: Firestore, caller: AgentCaller, groupKey: unknown, now: Date): Promise<{ state: InviteState }> {
  if (typeof groupKey !== 'string' || !KEY.test(groupKey)) {
    throw new HttpsError('failed-precondition', 'Dieser Newsletter ist nicht verfügbar.', { reason: 'no-group' });
  }
  const { tenantId, prospect } = caller;
  const typed = (await prospectEmailsByKey(db, tenantId, [`prospect.${prospect.okey}`])).get(`prospect.${prospect.okey}`) ?? '';
  if (typed === '') {
    throw new HttpsError('failed-precondition', 'Für diesen Kontakt ist keine E-Mail-Adresse erfasst.', { reason: 'no-email' });
  }
  if (!(await checkNewsletterGroup(db, tenantId, groupKey)).ok) {
    throw new HttpsError('failed-precondition', 'Dieser Newsletter ist nicht verfügbar.', { reason: 'no-group' });
  }
  const email = normalizeEmail(typed);
  if (await isAlreadySubscribed(db, tenantId, groupKey, email, typed.trim())) return { state: 'already-subscribed' };
  if (await wasInvitedRecently(db, tenantId, groupKey, email, now)) return { state: 'recently-invited' };

  const { firstName, lastName } = splitContactName(prospect.contactName ?? '');
  await createNewsletterSignup(db, {
    tenantId, formKey: '', now, prospectKey: prospect.okey,
    values: { groupKey, email, firstName, lastName, city: '' },
  });
  return { state: 'invited' };
}
