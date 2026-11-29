// apps/functions/src/marketplace/mail.ts
//
// The marketplace mails (spec 1.183 §8.2, §13): the e-mail relay of an inquiry, its copy to the sender,
// and the approved / rejected notice. Every user text (title, names, message) is escaped before it enters
// the HTML; the body then goes through renderEmail, which sanitises it and frames it in the tenant's
// standard layout. A layout failure never loses a mail: the bare body is sent instead (as publicApi /contact).
// No address and no message text is ever logged.

import { logger } from 'firebase-functions/v2';
import { getListingPath } from '@okr/social-marketplace-util';

import { getAppEmailConfig, getEmailProvider } from '../auth/email-templates';
import { sendEmailViaProvider } from '../auth/email-transport';
import { escapeHtml } from '../calendar/mail';
import { htmlToText } from '../email/html-to-text';
import { renderEmail } from '../email/render-email';

/** Escaped, line breaks kept. */
function paragraph(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br>');
}

function linkButton(url: string, label: string): string {
  return `<p><a href="${escapeHtml(url)}">${escapeHtml(label)}</a></p>`;
}

/** The absolute link to a listing on the tenant's public app host (app-config `appDomain`, never localhost). */
export function listingUrl(appDomain: string, boardKey: string, listingKey: string): string {
  return `https://${appDomain}${getListingPath(boardKey, listingKey)}`;
}

/** A mail subject is one header line: CR/LF (and any other line break) become a space, the ends are trimmed. */
export function subjectLine(text: string): string {
  return text.replace(/[\r\n\u0085\u2028\u2029]+/g, ' ').trim();
}

export function inquirySubject(title: string): string {
  return subjectLine(`Anfrage zu deinem Inserat «${subjectLine(title)}»`);
}

export function inquiryCopySubject(authorName: string): string {
  return subjectLine(`Deine Nachricht an ${subjectLine(authorName)}`);
}

/** The approved / rejected notice subject. */
export function decisionSubject(approved: boolean): string {
  return subjectLine(approved ? APPROVED_TITLE : REJECTED_TITLE);
}

export interface InquiryMailParams { title: string; senderName: string; authorName: string; message: string; url: string }

/** To the author: who wrote, the message, the listing link; a reply goes straight to the sender (Reply-To). */
export function inquiryMailContent(p: InquiryMailParams): string {
  return [
    `<p>${escapeHtml(p.senderName)} hat dir zu deinem Inserat «${escapeHtml(p.title)}» geschrieben:</p>`,
    `<blockquote style="margin:12px 0;padding:8px 12px;border-left:3px solid #cccccc;">${paragraph(p.message)}</blockquote>`,
    '<p>Wenn du auf diese E-Mail antwortest, geht deine Antwort direkt an diese Person.</p>',
    linkButton(p.url, 'Inserat ansehen'),
  ].join('\n');
}

/** The sender's copy. */
export function inquiryCopyContent(p: InquiryMailParams): string {
  return [
    `<p>Du hast ${escapeHtml(p.authorName)} zum Inserat «${escapeHtml(p.title)}» geschrieben:</p>`,
    `<blockquote style="margin:12px 0;padding:8px 12px;border-left:3px solid #cccccc;">${paragraph(p.message)}</blockquote>`,
    '<p>Wenn die Person antwortet, erhältst du ihre Antwort per E-Mail.</p>',
    linkButton(p.url, 'Inserat ansehen'),
  ].join('\n');
}

export const APPROVED_TITLE = 'Inserat freigegeben';
export const REJECTED_TITLE = 'Inserat zurückgeschickt';

export function approvedText(title: string): string {
  return `Dein Inserat «${title}» ist jetzt im Marktplatz sichtbar.`;
}

/** Ruling F10: a rejection carries no note — the author asks the board admins. */
export function rejectedText(title: string): string {
  return `Die Verantwortlichen des Marktplatzes haben dein Inserat «${title}» zur Überarbeitung zurückgeschickt. Frag sie, wenn etwas unklar ist.`;
}

export function decisionMailContent(approved: boolean, title: string, url: string): string {
  return [
    `<p>${escapeHtml(approved ? approvedText(title) : rejectedText(title))}</p>`,
    linkButton(url, 'Inserat ansehen'),
  ].join('\n');
}

export interface MarketplaceMail {
  to: string;
  subject: string;
  /** Escaped HTML built by one of the content functions above. */
  content: string;
  replyTo?: string;
}

/** The tenant's app host and sender, read once per trigger run. */
export async function mailContext(tenantId: string): Promise<{ appDomain: string; from: string }> {
  const cfg = await getAppEmailConfig(tenantId);
  return { appDomain: cfg.appDomain, from: cfg.from };
}

/**
 * Send one mail through the tenant's provider, from the tenant's own sender. Returns false on failure
 * (logged without the address); never throws.
 */
export async function sendMarketplaceMail(tenantId: string, from: string, mail: MarketplaceMail, context: string): Promise<boolean> {
  let html = mail.content;
  let text = htmlToText(mail.content);
  try {
    const rendered = await renderEmail({ tenantId, layout: 'standard', body: mail.content });
    html = rendered.html;
    text = rendered.text;
  } catch (err) {
    logger.warn(`${context}: email layout failed for ${tenantId}, sending the plain body`, err);
  }
  try {
    const provider = await getEmailProvider(tenantId);
    await sendEmailViaProvider(provider, {
      from,
      to: [mail.to],
      subject: subjectLine(mail.subject),
      html,
      text,
      ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
    });
    return true;
  } catch (err) {
    logger.error(`${context}: sending an email failed (${tenantId}): ${redactAddresses(String((err as Error)?.message ?? err))}`);
    return false;
  }
}

/** A provider error may echo the recipient; the log never carries an address. */
export function redactAddresses(text: string): string {
  return text.replace(/[^\s@<>"',;:()[\]]+@[^\s@<>"',;:()[\]]+/g, '<address>');
}
