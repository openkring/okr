import { GeminiControlCollection, GeminiControlDoc, GeminiControlKey, GeminiUsageDoc } from '@okr/shared-models';
import { DateFormat, OPERATOR_TENANT_ID, publicAppOrigin } from '@okr/shared-util-core';
import { isOperatorUserData } from '@okr/shared-util-functions';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { mailContext, sendMarketplaceMail } from '../marketplace/mail';
import { MAIL_SECRETS, REGION } from '../uhu/shared';
import { SYSTEM_AUTHOR } from '../workflow/activity';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import { activityRow } from './control.util';
import { utcStamp } from './usage.util';
import { WarningMail, hasNews, hasNewLimitReached, newMails } from './warning-mail.util';

const FN = 'onGeminiUsageWritten';
const PAGE_PATH = '/aoc/gemini';

export interface WarningDeps {
  control(): Promise<Partial<GeminiControlDoc> | undefined>;
  /** Absolute link to the Gemini page on the operator's app. */
  pageUrl(): Promise<string>;
  /** Addresses of the operator admins. Empty when there is nobody to mail. */
  recipients(): Promise<string[]>;
  send(to: string, mail: WarningMail): Promise<boolean>;
  logAutoBlock(): Promise<void>;
}

/**
 * Mails what is new in the usage document. Ordinary calls end at the first check. A recipient whose mail fails does not
 * stop the others; nothing here logs an address.
 */
export async function handleUsageWritten(before: Partial<GeminiUsageDoc> | undefined, after: GeminiUsageDoc | undefined, deps: WarningDeps): Promise<void> {
  if (!after || !hasNews(before, after)) return;

  if (hasNewLimitReached(before, after)) {
    await deps.logAutoBlock().catch((err) => logger.error(`${FN}: automatic block not logged`, { message: (err as Error).message }));
  }

  let control: Partial<GeminiControlDoc> | undefined;
  try {
    control = await deps.control();
  } catch (err) {
    logger.error(`${FN}: control document not readable, amounts are shown at 1 USD = 1 CHF`, { message: (err as Error).message });
  }
  const mails = newMails(before, after, control, await deps.pageUrl());

  let recipients: string[];
  try {
    recipients = await deps.recipients();
  } catch (err) {
    logger.error(`${FN}: recipients not readable, ${mails.length} mail(s) not sent`, { message: (err as Error).message });
    return;
  }
  if (recipients.length === 0) {
    logger.error(`${FN}: no operator address to mail, ${mails.length} mail(s) not sent`);
    return;
  }
  let failed = 0;
  for (const mail of mails) {
    for (const to of recipients) {
      try {
        if (!(await deps.send(to, mail))) failed++;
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
        return `${publicAppOrigin(cfg?.['appDomain'] as string | undefined, OPERATOR_TENANT_ID)}${PAGE_PATH}`;
      } catch {
        return `${publicAppOrigin(undefined, OPERATOR_TENANT_ID)}${PAGE_PATH}`;
      }
    },
    async recipients() {
      const admins = await db.collection('users').where('roles.admin', '==', true).get();
      const personKeys = new Set<string>();
      for (const doc of admins.docs) {
        const user = doc.data();
        if (isOperatorUserData(user) && typeof user['personKey'] === 'string' && user['personKey']) personKeys.add(user['personKey']);
      }
      const deps = createFirestoreDeps();
      const addresses = new Map<string, string>();
      for (const personKey of personKeys) {
        const email = await deps.emailFor(personKey, OPERATOR_TENANT_ID);
        if (email) addresses.set(email.toLowerCase(), email);
      }
      return [...addresses.values()];
    },
    async send(to, mail) {
      from ??= mailContext('kring').then((ctx) => ctx.from);
      return sendMarketplaceMail('kring', await from, { to, subject: mail.subject, content: mail.content }, FN);
    },
    async logAutoBlock() {
      const at = utcStamp(Date.now(), DateFormat.StoreDateTime);
      await db.collection('activities').add({
        ...activityRow({ action: 'gemini-auto-block', payload: {} }, SYSTEM_AUTHOR, at),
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
