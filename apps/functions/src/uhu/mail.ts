// apps/functions/src/uhu/mail.ts
//
// The «new request» mail to the helper (spec 1.188 §15), sent the marketplace way (marketplace/mail.ts):
// the helper's favourite e-mail of their club, every user text escaped, the tenant's standard layout and
// sender, the bare body when the layout fails. No address and no request text is ever logged.

import { escapeHtml } from '../calendar/mail';
import { mailContext, sendMarketplaceMail, subjectLine } from '../marketplace/mail';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import { uhuRequestPath } from './shared';

export function newRequestSubject(title: string): string {
  return subjectLine(`Neue Anfrage: ${subjectLine(title)}`);
}

export function newRequestContent(p: { requesterName: string; title: string; description: string; url: string }): string {
  return [
    `<p>${escapeHtml(p.requesterName)} bittet dich um Hilfe: «${escapeHtml(p.title)}».</p>`,
    p.description
      ? `<blockquote style="margin:12px 0;padding:8px 12px;border-left:3px solid #cccccc;">${escapeHtml(p.description).replace(/\r?\n/g, '<br>')}</blockquote>`
      : '',
    '<p>In der App kannst du die Anfrage annehmen oder ablehnen.</p>',
    `<p><a href="${escapeHtml(p.url)}">Anfrage ansehen</a></p>`,
  ].filter(Boolean).join('\n');
}

/** Mail the helper about a new request. Returns false (logged, no address) when it was not sent; never throws. */
export async function mailNewRequest(
  helperTenant: string, helperPersonKey: string,
  p: { requestKey: string; requesterName: string; title: string; description: string },
  context: string,
): Promise<boolean> {
  if (!helperTenant) return false;
  const to = await createFirestoreDeps().emailFor(helperPersonKey, helperTenant);
  if (!to) {
    console.info(`${context}: helper has no e-mail address in their club, push only`);
    return false;
  }
  const { appDomain, from } = await mailContext(helperTenant);
  const url = `https://${appDomain}${uhuRequestPath(p.requestKey)}`;
  return sendMarketplaceMail(helperTenant, from, {
    to,
    subject: newRequestSubject(p.title),
    content: newRequestContent({ requesterName: p.requesterName, title: p.title, description: p.description, url }),
  }, context);
}
