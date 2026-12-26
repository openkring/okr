// apps/functions/src/email/render-footer.ts
// The only place that composes a footer (mail and guest view): filled first, then the html is cleaned.
import { logger } from 'firebase-functions/v2';
import { getAppEmailConfig } from '../auth/email-templates';
import { sanitizeFooter } from '../pdf/sanitize';
import { reportToSentry } from '../srv/sentry';
import { SHARED_TEMPLATE_OWNER } from './render-email.logic';
import { compiled, firestoreTemplateReader, readOwned, Resolved, resolvedFrom, TemplateReader } from './template-reader';

export interface RenderedFooter {
  html: string;
  text: string;
}

async function filled(tenantId: string, footer: Resolved): Promise<RenderedFooter> {
  const cfg = await getAppEmailConfig(tenantId);
  const variables: Record<string, string> = {
    app_name: cfg.appName,
    app_url: `https://${cfg.appDomain}`,
    year: String(new Date().getFullYear()),
    contact_email: cfg.contactEmail,
  };
  const html = (await compiled(footer, 'html'))(variables);
  const text = (await compiled(footer, 'text'))(variables);
  return { html: await sanitizeFooter(html), text };
}

/** Never throws. No key = undefined without a log; an unusable or faulty footer = undefined, logged and sent to Sentry. */
export async function renderFooter(tenantId: string, footerKey: string | undefined, read: TemplateReader = firestoreTemplateReader): Promise<RenderedFooter | undefined> {
  if (!footerKey) return undefined;
  try {
    const footer = (await readOwned(read, footerKey, tenantId, 'footer')) ?? (await readOwned(read, footerKey, SHARED_TEMPLATE_OWNER, 'footer'));
    if (!footer) throw new Error('The footer template is not usable');
    return await filled(tenantId, footer);
  } catch (error) {
    logger.error('Footer template failed', { tenantId, footerKey, reason: error instanceof Error ? error.message : 'unknown' });
    try {
      await reportToSentry({ message: 'Footer template failed', tags: { appId: tenantId, footerKey }, fingerprint: ['footer-template', footerKey] });
    } catch {
      // reporting must never break a mail or a page
    }
    return undefined;
  }
}

/** One version, also a draft. Throws, so that the editor shows the fault. The caller has checked who may see it. */
export async function renderFooterVersion(tenantId: string, okey: string, version: number, read: TemplateReader = firestoreTemplateReader): Promise<RenderedFooter> {
  const { doc, version: stored } = await read(okey, version);
  if (doc?.kind !== 'footer' || !stored) throw new Error('The version is not a footer template');
  return filled(tenantId, resolvedFrom(okey, version, stored, doc));
}
