import { GeminiControlCollection, GeminiControlDoc, GeminiControlKey, GeminiUsageDoc } from '@okr/shared-models';
import { DateFormat, OPERATOR_TENANT_ID } from '@okr/shared-util-core';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { mailContext, sendMarketplaceMail } from '../marketplace/mail';
import { MAIL_SECRETS, REGION } from '../uhu/shared';
import { SYSTEM_AUTHOR } from '../workflow/activity';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import { activityRow } from './control.util';
import { utcStamp } from './usage.util';
import { collectAddresses, operatorPersonKeys, pageUrlFor } from './warning-recipients.util';
import { NewsItem, WarningMail, hasNews, newsItems } from './warning-mail.util';

const FN = 'onGeminiUsageWritten';
/** Firestore's code for "document already exists". */
const ALREADY_EXISTS = 6;

export interface WarningDeps {
  control(): Promise<Partial<GeminiControlDoc> | undefined>;
  /** Absolute link to the Gemini page on the operator's app. */
  pageUrl(): Promise<string>;
  /** Addresses of the operator admins. Empty when there is nobody to mail. */
  recipients(): Promise<string[]>;
  send(to: string, mail: WarningMail): Promise<boolean>;
  /** Creates the claim marker of the news in gemini-control (only the server can write there). False when it exists already. */
  claim(item: NewsItem): Promise<boolean>;
  /** The activity row of the news, under an automatic id. */
  logActivity(item: NewsItem): Promise<void>;
}

/**
 * Mails what is new in the usage document. Ordinary calls end at the first check. Each piece of news is claimed by
 * creating its marker under a fixed id in gemini-control before anything is sent, so a redelivered event mails nothing
 * and writes no second activity row. A
 * recipient whose mail fails does not stop the others; nothing here logs an address.
 */
export async function handleUsageWritten(before: Partial<GeminiUsageDoc> | undefined, after: GeminiUsageDoc | undefined, deps: WarningDeps): Promise<void> {
  if (!after || !hasNews(before, after)) return;

  let control: Partial<GeminiControlDoc> | undefined;
  try {
    control = await deps.control();
  } catch (err) {
    logger.error(`${FN}: control document not readable, amounts are shown at 1 USD = 1 CHF`, { message: (err as Error).message });
  }
  const items = newsItems(before, after, control, await deps.pageUrl());

  const toSend: NewsItem[] = [];
  for (const item of items) {
    try {
      if (!(await deps.claim(item))) continue;
    } catch (err) {
      // not claimed, so a redelivery may mail again: better than a missing warning
      logger.error(`${FN}: ${item.action} not claimed`, { message: (err as Error).message });
    }
    try {
      await deps.logActivity(item);
    } catch (err) {
      logger.error(`${FN}: ${item.action} not logged`, { message: (err as Error).message });
    }
    toSend.push(item);
  }
  if (toSend.length === 0) return;

  let recipients: string[];
  try {
    recipients = await deps.recipients();
  } catch (err) {
    logger.error(`${FN}: recipients not readable, ${toSend.length} mail(s) not sent`, { message: (err as Error).message });
    return;
  }
  if (recipients.length === 0) {
    logger.error(`${FN}: no operator address to mail, ${toSend.length} mail(s) not sent`);
    return;
  }
  let failed = 0;
  for (const item of toSend) {
    for (const to of recipients) {
      try {
        if (!(await deps.send(to, item.mail))) failed++;
      } catch {
        failed++; // the error text may carry the address
      }
    }
  }
  if (failed > 0) logger.error(`${FN}: ${failed} mail(s) not delivered`);
}

function liveDeps(): WarningDeps {
  const db = getFirestore();
  // `bka` cannot send mail (no sender of its own): the `kring` tenant sends them, as for the UHU reports
  let from: Promise<string> | undefined;
  return {
    async control() {
      return (await db.collection(GeminiControlCollection).doc(GeminiControlKey).get()).data() as Partial<GeminiControlDoc> | undefined;
    },
    async pageUrl() {
      try {
        const cfg = (await db.collection('app-config').doc(OPERATOR_TENANT_ID).get()).data();
        return pageUrlFor(cfg?.['appDomain'] as string | undefined);
      } catch {
        return pageUrlFor(undefined);
      }
    },
    async recipients() {
      const admins = await db.collection('users').where('roles.admin', '==', true).get();
      const deps = createFirestoreDeps();
      return collectAddresses(operatorPersonKeys(admins.docs.map((doc) => doc.data())), (personKey) => deps.emailFor(personKey, OPERATOR_TENANT_ID));
    },
    async send(to, mail) {
      from ??= mailContext('kring').then((ctx) => ctx.from);
      return sendMarketplaceMail('kring', await from, { to, subject: mail.subject, content: mail.content }, FN);
    },
    async claim(item) {
      try {
        // the rules deny every client write in gemini-control, so no client can claim in advance; `claim-` never meets `state`
        await db.collection(GeminiControlCollection).doc(item.claimId).create({ action: item.action, at: FieldValue.serverTimestamp() });
        return true;
      } catch (err) {
        if ((err as { code?: unknown }).code === ALREADY_EXISTS) return false;
        throw err;
      }
    },
    async logActivity(item) {
      const at = utcStamp(Date.now(), DateFormat.StoreDateTime);
      await db.collection('activities').add({
        ...activityRow({ action: item.action, payload: item.payload }, SYSTEM_AUTHOR, at),
        createdAt: FieldValue.serverTimestamp(),
      });
    },
  };
}

export const onGeminiUsageWritten = onDocumentWritten({ document: 'gemini-usage/{month}', region: REGION, secrets: MAIL_SECRETS }, async (event) => {
  await handleUsageWritten(
    event.data?.before.data() as Partial<GeminiUsageDoc> | undefined,
    event.data?.after.data() as GeminiUsageDoc | undefined,
    liveDeps(),
  );
});
