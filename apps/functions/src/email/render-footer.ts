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
 * Why a footer failed, safe to log: a Handlebars fault quotes the template source around it, which can hold
 * a mail address, so only the line of a parse error is kept of any message.
 */
function faultReason(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^(?:Parse|Lexical) error on line \d+/.exec(message)?.[0] ?? 'render-failed';
}

async function filled(tenantId: string, footer: Resolved): Promise<RenderedFooter> {
  const variables = sharedMailVariables(await getAppEmailConfig(tenantId), true);
  const html = (await compiled(footer, 'html'))(variables);
  const text = (await compiled(footer, 'text'))(variables);
  // The clipping box is what keeps the footer to itself in page and mail: allowed styles (a huge padding
  // or font on a link) could otherwise paint, and catch clicks, over what stands around it.
  return { html: `<div style="overflow:hidden">${await sanitizeFooter(html)}</div>`, text };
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
    reason = faultReason(error);
  }
  logger.error('Footer template failed', { tenantId, footerKey, reason });
  try {
    await reportToSentry({ message: 'Footer template failed', tags: { appId: tenantId, footerKey }, fingerprint: ['footer-template', footerKey] });
  } catch {
    // reporting must never break a mail or a page
  }
  return undefined;
}

/**
 * One version, also a draft. Throws, so that the editor shows the fault, with a message that is safe to log
 * (`faultReason`). The caller has checked who may see it.
 */
export async function renderFooterVersion(tenantId: string, okey: string, version: number, read: TemplateReader = firestoreTemplateReader): Promise<RenderedFooter> {
  const { doc, version: stored } = await read(okey, version);
  if (doc?.kind !== 'footer' || !stored) throw new Error('The version is not a footer template');
  try {
    return await filled(tenantId, resolvedFrom(okey, version, stored, doc));
  } catch (error) {
    throw new Error(faultReason(error));
  }
}
