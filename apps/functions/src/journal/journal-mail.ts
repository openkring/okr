import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions/v2';

import { EmailTemplateError, renderEmail, RenderEmailRequest, RenderedEmail } from '../email/render-email';

/** Base key of the travel-journal mail layout (seeded by scripts/seed-email-templates.mjs as `email-layout-journal_<tenant>`). */
export const JournalLayoutKey = 'email-layout-journal';

/**
 * The layouts a journal's guest mail may be framed in, first match wins: one made for this journal
 * (`email-layout-journal-<journalKey>_<tenant>`, so each trip can have its own banner), then the tenant's journal layout.
 */
export function journalLayoutKeys(journalKey: string, tenantId: string): string[] {
  return [`${JournalLayoutKey}-${journalKey}_${tenantId}`, `${JournalLayoutKey}_${tenantId}`];
}

/** Wraps the mail's own HTML in the rendered frame; the content replaces the token once (a `$` in it stays literal). */
export function frameWith(frameHtml: string, token: string): ((content: string) => string) | undefined {
  return frameHtml.split(token).length === 2 ? (content) => frameHtml.replace(token, () => content) : undefined;
}

/**
 * How a journal's guest mails are framed: in the first usable journal layout, or not at all (the bare HTML, as before
 * these layouts existed). The layout is rendered once, so a notice to many guests reads it once. Never throws: a
 * missing or broken layout must not keep a notice or an invitation from going out.
 */
export async function journalMailFrame(
  tenantId: string,
  journalKey: string,
  render: (req: RenderEmailRequest) => Promise<RenderedEmail> = renderEmail,
): Promise<(content: string) => string> {
  const token = `journal-content-${randomUUID()}`;
  for (const layout of journalLayoutKeys(journalKey, tenantId)) {
    try {
      const frame = frameWith((await render({ tenantId, layout, body: token })).html, token);
      if (frame) return frame;
    } catch (error) {
      // no such layout is the normal case; anything else is worth a look, but the mail still goes out
      if (!(error instanceof EmailTemplateError)) logger.warn(`journal mail: layout ${layout} failed`, { error: String((error as Error)?.message ?? error) });
    }
  }
  return (content) => content;
}
