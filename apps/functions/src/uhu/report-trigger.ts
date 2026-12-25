// apps/functions/src/uhu/report-trigger.ts
//
// onUhuReportCreated (spec 1.188 §16): a new report pushes and mails the operator admins (`users` whose tenants
// are exactly ['bka'] and `roles.admin`) by mail, and those admins plus every `roles.uhuModerator` user by push.
// Users come from the `users` docs (one read, in moderator-notify), never from claims. Best effort:
// a failed push or mail is logged without address and never fails the trigger. The report's free text and the
// reporter are not put into the push or the mail; the moderator reads them in the moderation page.

import { logger } from 'firebase-functions/v2';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';

import { OPERATOR_TENANT_ID } from '@okr/shared-util-core';
import { UHU_MODERATION_URL } from '@okr/social-uhu-util';

import { mailContext, sendMarketplaceMail, subjectLine } from '../marketplace/mail';
import { pushToUhuModerators, type UhuModeratorTarget } from './moderator-notify';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import { bestEffort, MAIL_SECRETS, REGION } from './shared';

const FN = 'onUhuReportCreated';
const MODERATION_PATH = UHU_MODERATION_URL;

const TARGET_LABEL: Record<string, string> = { helper: 'ein Profil', request: 'eine Anfrage', rating: 'eine Bewertung', entry: 'ein Beitrag in der Bibliothek' };

export async function handleUhuReportCreated(event: { params: { id: string }; data?: { data(): Record<string, unknown> | undefined } }): Promise<void> {
  const report = event.data?.data();
  if (!report) return;
  const what = TARGET_LABEL[String(report['target'])] ?? 'einen Inhalt';
  // the moderators (operator admins and `roles.uhuModerator` users, each in their own tenant) get the push; the
  // same read yields the operator admins for the mail
  let targets: UhuModeratorTarget[] = [];
  await bestEffort(FN, 'push', async () => {
    const result = await pushToUhuModerators({
      source: 'uhu',
      type: 'uhu',
      title: 'Neue Meldung bei «Nutzer helfen Nutzern»',
      body: `Es wurde ${what} gemeldet.`,
      url: MODERATION_PATH,
      channelId: `uhu-report-${event.params.id}`,
    }, FN);
    targets = result.targets;
    // a throw (logged by bestEffort) or a failed tenant (logged by the push) is not «nobody to notify»
    if (targets.length === 0) logger.warn(`${FN}: no moderator with a linked person to notify`);
  });
  const personKeys = [...new Set(targets.filter((t) => t.isOperator).map((t) => t.personKey))];
  if (personKeys.length === 0) return;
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
