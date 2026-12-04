// apps/functions/src/email/prospect-recipient.ts
//
// A prospect as a Versand recipient (spec 1.192 §6.4, D10): the key `prospect.<okey>`. A prospect is no member: it has
// no account, no `address-directory` entry and no postal Versand, so it is reached by E-Mail only. Its address is read
// here with the Admin SDK from `addresses` (`parentKey = 'prospect.<okey>'`) and goes into the mail job only — never back
// to the client, never into a log (privacy-model skill).
//
// Who may: an admin of the tenant (`users/{uid}.roles.admin`, never a claim), and one prospect per Versand with nobody
// beside it, because a follow-up is a personal mail. After the mail is handed to the provider, the prospect's timeline
// gets a `mail` comment and a `new` prospect moves to `contacted` (at send time: delivery webhooks carry only the address).
import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';

import { AddressCollection, ProspectCollection, type ProspectModel } from '@okr/shared-models';
import { isProspectRecipient, PROSPECT_RECIPIENT_PREFIX } from '@okr/shared-util-core';
import { isAgentAllowed, prospectStage } from '@okr/business-prospect-util';

import { systemComment } from '../business/prospect-timeline';

export { isProspectRecipient };

/** Firestore's `in` filter takes at most 30 values. */
const IN_CHUNK = 30;

// local, not mailing-recipients' chunk: that module reads prospect e-mails from here
function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The prospect okey of a recipient key, or '' when it is none (or no document id). */
function prospectOkey(key: string): string {
  if (!isProspectRecipient(key)) return '';
  const okey = key.slice(PROSPECT_RECIPIENT_PREFIX.length);
  return okey && !okey.includes('/') ? okey : '';
}

/**
 * The e-mail of each prospect key among `keys`: its live e-mail addresses of this tenant, the favourite first, else the
 * first by document id. Keys that are no prospect keys are left out. The values are never logged.
 */
export async function prospectEmailsByKey(db: Firestore, tenantId: string, keys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const parentKeys = [...new Set(keys.filter((key) => prospectOkey(key) !== ''))];
  for (const part of chunk(parentKeys, IN_CHUNK)) {
    const snap = await db.collection(AddressCollection).where('parentKey', 'in', part).get();
    const candidates = snap.docs
      .map((doc) => ({ id: doc.id, data: doc.data() }))
      .filter(({ data }) => data['addressChannel'] === 'email' && data['isArchived'] !== true
        && typeof data['email'] === 'string' && data['email'].length > 0
        && ((data['tenants'] ?? []) as string[]).includes(tenantId))
      .sort((a, b) => Number(b.data['isFavorite'] === true) - Number(a.data['isFavorite'] === true) || a.id.localeCompare(b.id));
    for (const { data } of candidates) {
      const parentKey = String(data['parentKey']);
      if (!out.has(parentKey)) out.set(parentKey, String(data['email']));
    }
  }
  return out;
}

/**
 * The prospect rules of a Versand; nothing to check without a prospect key. The caller must be an admin of the tenant
 * (`permission-denied`); the prospect must be the only recipient, live in the tenant, not withdrawn or archived, and have
 * an e-mail (`failed-precondition`). The messages never say whether a prospect exists in another tenant.
 */
export async function assertProspectRecipients(db: Firestore, tenantId: string, uid: string, keys: string[]): Promise<void> {
  const prospectKeys = keys.filter(isProspectRecipient);
  if (prospectKeys.length === 0) return;
  const caller = uid ? (await db.collection('users').doc(uid).get()).data() ?? {} : {};
  const roles = (caller['roles'] ?? {}) as Record<string, unknown>;
  if (roles['admin'] !== true || !((caller['tenants'] ?? []) as string[]).includes(tenantId)) {
    throw new HttpsError('permission-denied', 'Only an admin of the tenant may write to a prospect.');
  }
  if (new Set(keys).size > 1) {
    throw new HttpsError('failed-precondition', 'A Versand to a prospect goes to that one prospect only.');
  }
  const key = prospectKeys[0];
  const okey = prospectOkey(key);
  const prospect = okey ? (await db.collection(ProspectCollection).doc(okey).get()).data() as ProspectModel | undefined : undefined;
  if (!prospect || !(prospect.tenants ?? []).includes(tenantId) || !isAgentAllowed(prospect)) {
    throw new HttpsError('failed-precondition', 'This prospect cannot be written to.');
  }
  if (!(await prospectEmailsByKey(db, tenantId, [key])).has(key)) {
    throw new HttpsError('failed-precondition', 'This prospect has no e-mail address.');
  }
}

/** The deliveries with a prospect reached by E-Mail only: its other channels are dropped, and so is a prospect without E-Mail. */
export function emailOnlyForProspects<T extends { personKey: string; channels: string[] }>(deliveries: T[]): T[] {
  return deliveries
    .map((d) => (isProspectRecipient(d.personKey) ? { ...d, channels: d.channels.filter((c) => c === 'email') } : d))
    .filter((d) => d.channels.length > 0);
}

/** The address fields a delivery row may carry; a prospect row has them blanked before it is stored. */
const DELIVERY_ADDRESS_FIELDS = ['email', 'address', 'to', 'street', 'zip', 'city', 'phone'];

/**
 * The deliveries as they may be stored: a `prospect.*` row keeps `personKey`, name and state (the anonymisation finds it
 * by key) but never its address (F2, spec 1.192): every address field it carries is set to ''. Person rows are unchanged.
 */
export function redactProspectAddresses<T extends { personKey: string }>(deliveries: T[]): T[] {
  return deliveries.map((d) => {
    if (!isProspectRecipient(d.personKey)) return d;
    const row = { ...d } as Record<string, unknown>;
    for (const field of DELIVERY_ADDRESS_FIELDS) if (field in row) row[field] = '';
    return row as T;
  });
}

/**
 * After a Versand's mail to a prospect was handed to the provider: a `mail` comment on its timeline, and `stage` from
 * `new` to `contacted`. Once per Versand and prospect: the comment's id names both, so a second run writes nothing.
 * A prospect that is gone or of another tenant gets nothing.
 */
export async function recordProspectMail(db: Firestore, args: {
  tenantId: string; mailingKey: string; prospectKey: string; subject: string; now: string;
}): Promise<void> {
  const { tenantId, mailingKey, prospectKey, subject, now } = args;
  const commentRef = db.collection('comments').doc(`${mailingKey}_${prospectKey}`);
  const prospectRef = db.collection(ProspectCollection).doc(prospectKey);
  await db.runTransaction(async (tx) => {
    const [comment, prospectSnap] = [await tx.get(commentRef), await tx.get(prospectRef)];
    if (comment.exists) return;
    const prospect = prospectSnap.data() as ProspectModel | undefined;
    if (!prospect || !(prospect.tenants ?? []).includes(tenantId)) {
      logger.warn(`recordProspectMail: prospect ${prospectKey} not found in tenant ${tenantId} (Versand ${mailingKey}); nothing recorded`);
      return;
    }
    tx.create(commentRef, systemComment(tenantId, prospectKey, `E-Mail gesendet: ${subject}`, now, 'mail'));
    if (prospectStage(prospect) === 'new') tx.update(prospectRef, { stage: 'contacted' });
  });
}

/**
 * `recordProspectMail` for every prospect key among `keys`, best effort: a failure is logged (no address) and never
 * fails the Versand, whose mail is already out.
 */
export async function recordProspectMails(db: Firestore, args: {
  tenantId: string; mailingKey: string; subject: string; keys: string[]; now: string;
}): Promise<void> {
  for (const key of args.keys) {
    const prospectKey = prospectOkey(key);
    if (!prospectKey) continue;
    try {
      await recordProspectMail(db, { tenantId: args.tenantId, mailingKey: args.mailingKey, prospectKey, subject: args.subject, now: args.now });
    } catch (error) {
      logger.warn(`recordProspectMail: timeline of prospect ${prospectKey} not updated (Versand ${args.mailingKey})`, { error: String((error as Error)?.message ?? error) });
    }
  }
}
