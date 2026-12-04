// apps/functions/src/uhu/report-trigger.ts
//
// onUhuReportCreated (spec 1.188 §16): a new report pushes and mails the operator admins (`users` whose tenants
// are exactly ['bka'] and `roles.admin`). Admins come from the `users` docs, never from claims. Best effort:
// a failed push or mail is logged without address and never fails the trigger. The report's free text and the
// reporter are not put into the push or the mail; the moderator reads them in the moderation page.

import { logger } from 'firebase-functions/v2';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';

import { OPERATOR_TENANT_ID } from '@okr/shared-util-core';
import { isOperatorUserData } from '@okr/shared-util-functions';
import { UHU_MODERATION_URL } from '@okr/social-uhu-util';

import { mailContext, sendMarketplaceMail, subjectLine } from '../marketplace/mail';
import { pushToPersons } from '../srv/push';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import { bestEffort, MAIL_SECRETS, REGION } from './shared';

const FN = 'onUhuReportCreated';
const MODERATION_PATH = UHU_MODERATION_URL;

const TARGET_LABEL: Record<string, string> = { helper: 'ein Profil', request: 'eine Anfrage', rating: 'eine Bewertung', entry: 'ein Beitrag in der Bibliothek' };

/** Person keys of the operator admins, from `users` (the `roles.admin` equality needs no composite index). */
export async function operatorAdminPersonKeys(): Promise<string[]> {
  const snap = await getFirestore().collection('users').where('roles.admin', '==', true).get();
  const keys = snap.docs
    .map((d) => d.data())
    .filter((u) => isOperatorUserData(u))
    .map((u) => (typeof u['personKey'] === 'string' ? u['personKey'] : ''))
    .filter((k) => k !== '');
  return [...new Set(keys)];
}

export async function handleUhuReportCreated(event: { params: { id: string }; data?: { data(): Record<string, unknown> | undefined } }): Promise<void> {
  const report = event.data?.data();
  if (!report) return;
  const what = TARGET_LABEL[String(report['target'])] ?? 'einen Inhalt';
  const personKeys = await operatorAdminPersonKeys();
  if (personKeys.length === 0) {
    logger.warn(`${FN}: no operator admin with a linked person to notify`);
    return;
  }
  await bestEffort(FN, 'push', () => pushToPersons(personKeys, {
    type: 'uhu',
    tenantId: OPERATOR_TENANT_ID,
    title: 'Neue Meldung bei «Nutzer helfen Nutzern»',
    body: `Es wurde ${what} gemeldet.`,
    url: MODERATION_PATH,
    channelId: `uhu-report-${event.params.id}`,
  }, FN));
  await bestEffort(FN, 'mail', async () => {
    const { appDomain, from } = await mailContext(OPERATOR_TENANT_ID);
    const deps = createFirestoreDeps();
    for (const personKey of personKeys) {
      const to = await deps.emailFor(personKey, OPERATOR_TENANT_ID);
      if (!to) continue;
      await sendMarketplaceMail(OPERATOR_TENANT_ID, from, {
        to,
        subject: subjectLine('Neue Meldung bei «Nutzer helfen Nutzern»'),
        content: `<p>Es wurde ${what} gemeldet.</p>\n<p><a href="https://${appDomain}${MODERATION_PATH}">Meldungen ansehen</a></p>`,
      }, FN);
    }
  });
}

export const onUhuReportCreated = onDocumentCreated(
  { document: 'uhu-reports/{id}', region: REGION, secrets: MAIL_SECRETS },
  (event) => handleUhuReportCreated(event as never),
);
