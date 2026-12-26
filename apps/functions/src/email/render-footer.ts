// apps/functions/src/email/render-footer.ts
// The only place that composes a footer (mail and guest view): filled first, then the html is cleaned.
import { logger } from 'firebase-functions/v2';
import { getAppEmailConfig } from '../auth/email-templates';
import { sanitizeFooter } from '../pdf/sanitize';
import { reportToSentry } from '../srv/sentry';
import { sharedMailVariables, SHARED_TEMPLATE_OWNER } from './render-email.logic';
import { compiled, firestoreTemplateReader, readOwned, Resolved, resolvedFrom, TemplateReader } from './template-reader';

export interface RenderedFooter {
  html: string;
  text: string;
}

/**
 * A fault in the footer template itself (it does not parse or does not run). A Handlebars message quotes the
 * template source around the fault, which can hold a mail address, so only the line of a parse error is
 * kept: the message of this error is safe to log and to hand out.
 */
export class FooterFaultError extends Error {
  public readonly line: string | undefined;

  constructor(error: unknown) {
    const line = /^(?:Parse|Lexical) error on line \d+/.exec(error instanceof Error ? error.message : '')?.[0];
    super(line ?? 'render-failed');
    this.name = 'FooterFaultError';
    this.line = line;
  }
}

/** The two halves with the variables in. Every failure in here is the template's (`FooterFaultError`). */
async function fill(footer: Resolved, variables: Record<string, string>): Promise<RenderedFooter> {
  try {
    return { html: (await compiled(footer, 'html'))(variables), text: (await compiled(footer, 'text'))(variables) };
  } catch (error) {
    throw new FooterFaultError(error);
  }
}

async function filled(tenantId: string, footer: Resolved): Promise<RenderedFooter> {
  const { html, text } = await fill(footer, sharedMailVariables(await getAppEmailConfig(tenantId), true));
  // The clipping box is what keeps the footer to itself: allowed styles (a huge padding or font on a link)
  // could otherwise paint, and catch clicks, over what stands around it. It is a <section>, not a <div>,
  // because a footer can close a <div> it never opened: the browser re-nests misplaced table markup, and a
  // `</div>` of the footer's then ends ours. <section> is not an allowed footer tag and must never become one.
  // Limits: the section only holds when the footer alone is the innerHTML of an element such as a <div>. Joined
  // into a larger html string or inside a table cell, stray table parts (`<td>`, `<col>`) can leave it, and Outlook
  // on the desktop ignores overflow. So in a mail this is no hard boundary (the reset mail checks more, see
  // `keepsItsNesting`).
  return { html: `<section style="overflow:hidden">${await sanitizeFooter(html)}</section>`, text };
}

/** A footer was left out: one log entry and one Sentry event. `reason` must be safe to log. Never throws. */
export async function reportFooterFault(tenantId: string, footerKey: string, reason: string): Promise<void> {
  logger.error('Footer template failed', { tenantId, footerKey, reason });
  try {
    await reportToSentry({ message: 'Footer template failed', tags: { appId: tenantId, footerKey }, fingerprint: ['footer-template', footerKey] });
  } catch {
    // reporting must never break a mail or a page
  }
}

/** Never throws. No key = undefined without a log; an unusable or faulty footer = undefined, logged and sent to Sentry. */
export async function renderFooter(tenantId: string, footerKey: string | undefined, read: TemplateReader = firestoreTemplateReader): Promise<RenderedFooter | undefined> {
  if (!footerKey) return undefined;
  let reason = 'not-usable';
  try {
    const found = await read(footerKey);
    const once: TemplateReader = async () => found;
    const footer = (await readOwned(once, footerKey, tenantId, 'footer')) ?? (await readOwned(once, footerKey, SHARED_TEMPLATE_OWNER, 'footer'));
    if (footer) return await filled(tenantId, footer);
  } catch (error) {
    // Only a `FooterFaultError` has a message that may be logged.
    reason = error instanceof FooterFaultError ? error.message : 'render-failed';
  }
  await reportFooterFault(tenantId, footerKey, reason);
  return undefined;
}

/**
 * One version, also a draft. Throws, so that the editor shows the fault: `FooterFaultError` for the
 * template's own, anything else as it came. The caller has checked who may see it.
 */
export async function renderFooterVersion(tenantId: string, okey: string, version: number, read: TemplateReader = firestoreTemplateReader): Promise<RenderedFooter> {
  const { doc, version: stored } = await read(okey, version);
  if (doc?.kind !== 'footer' || !stored) throw new Error('The version is not a footer template');
  return filled(tenantId, resolvedFrom(okey, version, stored, doc));
}
