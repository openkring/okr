import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions/v2';
import type { Firestore } from 'firebase-admin/firestore';

import { JournalCollection, JournalPrivateCollection } from '@okr/shared-models';

import { EmailTemplateError, renderEmail, RenderEmailRequest, RenderedEmail } from '../email/render-email';

/**
 * `journals/{okey}/private/mailSender`: { from?, replyTo? }, the journal's own sender of its guest mails, e.g.
 * `"Antarktis 2027" <pinguin@bkaiser.com>`. Set by an operator; no client can read or write it. Not a field of the journal,
 * which its authors' devices write.
 */
export const JournalMailSenderDoc = 'mailSender';

/**
 * The sender fields of a guest mail's outbox payload; {} = the tenant's own sender. The outbox checks both addresses
 * before the send. Never throws: a sender that cannot be read must not keep the mail from going out.
 */
export async function journalMailSender(db: Firestore, journalKey: string): Promise<Record<string, string>> {
  try {
    const data = (await db.doc(`${JournalCollection}/${journalKey}/${JournalPrivateCollection}/${JournalMailSenderDoc}`).get()).data();
    const sender: Record<string, string> = {};
    for (const field of ['from', 'replyTo']) {
      const value: unknown = data?.[field];
      if (typeof value === 'string' && value.trim()) sender[field] = value.trim();
    }
    return sender;
  } catch (error) {
    logger.warn(`journal mail: the sender of ${journalKey} could not be read`, { error: String((error as Error)?.message ?? error) });
    return {};
  }
}

/** Base key of the travel-journal mail layout (seeded by scripts/seed-email-templates.mjs as `email-layout-journal_<tenant>`). */
export const JournalLayoutKey = 'email-layout-journal';

/**
 * The layouts a journal's guest mail may be framed in, first match wins: one made for this journal
 * (`email-layout-journal-<journalKey>_<tenant>`, so each trip can have its own banner), then the tenant's journal layout.
 */
export function journalLayoutKeys(journalKey: string, tenantId: string): string[] {
  return [`${JournalLayoutKey}-${journalKey}_${tenantId}`, `${JournalLayoutKey}_${tenantId}`];
}

/**
 * A notice's own banner (1.234): imgix crops the author's photo to the layout's banner (600 × 203, twice for sharp
 * screens) from its middle, so a photo of any shape fills it without white edges.
 */
export const NOTICE_BANNER_PARAMS = { w: 1200, h: 406, fit: 'crop', auto: 'format' } as const;

/** The banner url of a rendered journal layout: the `background` of its `journal-banner` cell; undefined without one. */
export function bannerUrlOf(html: string): string | undefined {
  const match = /<td\b[^>]*\bclass="journal-banner"[^>]*\bbackground="([^"]+)"/.exec(html);
  return match?.[1] || undefined;
}

/** The layout with another banner: every use of the old url (cell, CSS, Outlook's VML) is replaced; unchanged without one. */
export function withBanner(html: string, bannerUrl: string | undefined): string {
  const old = bannerUrlOf(html);
  if (!old || !bannerUrl) return html;
  const safe = bannerUrl.replace(/&(?!amp;)/g, '&amp;').replace(/["'<>()\s]/g, '');
  return html.split(old).join(safe);
}

/** Wraps the mail's own HTML in the rendered frame; the content replaces the token once (a `$` in it stays literal). */
export function frameWith(frameHtml: string, token: string): ((content: string) => string) | undefined {
  return frameHtml.split(token).length === 2 ? (content) => frameHtml.replace(token, () => content) : undefined;
}

/**
 * How a journal's guest mails are framed: in the template the author chose, else the first usable journal layout, or not at all (the bare HTML, as before
 * these layouts existed). The layout is rendered once, so a notice to many guests reads it once. Never throws: a
 * missing or broken layout must not keep a notice or an invitation from going out.
 */
export async function journalMailFrame(
  tenantId: string,
  journalKey: string,
  render: (req: RenderEmailRequest) => Promise<RenderedEmail> = renderEmail,
  bannerUrl?: string,
  chosenLayout?: string,
): Promise<(content: string) => string> {
  const token = `journal-content-${randomUUID()}`;
  // an email template the author chose comes first (1.234); if it cannot be used, the journal's layouts as before
  const layouts = chosenLayout ? [chosenLayout, ...journalLayoutKeys(journalKey, tenantId)] : journalLayoutKeys(journalKey, tenantId);
  for (const layout of layouts) {
    try {
      const frame = frameWith(withBanner((await render({ tenantId, layout, body: token })).html, bannerUrl), token);
      if (frame) return frame;
    } catch (error) {
      // no such layout is the normal case; anything else is worth a look, but the mail still goes out
      if (!(error instanceof EmailTemplateError)) logger.warn(`journal mail: layout ${layout} failed`, { error: String((error as Error)?.message ?? error) });
    }
  }
  return (content) => content;
}
