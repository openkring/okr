// apps/functions/src/email/render-footer.ts
// The only place that composes a footer (mail and guest view): filled first, then the html is cleaned.
import { logger } from 'firebase-functions/v2';
import { getAppEmailConfig } from '../auth/email-templates';
import { sanitizeFooter } from '../pdf/sanitize';
import { reportToSentry } from '../srv/sentry';
import { FooterFault, hasOnlySimpleTags, hasTooManyPlaceholders, holdsReserved, isPlainProgram, isTooLong } from './footer-check.logic';
import { keepsItsNesting, sharedMailVariables, SHARED_TEMPLATE_OWNER } from './render-email.logic';
import { compiled, firestoreTemplateReader, readOwned, Resolved, resolvedFrom, TemplateReader } from './template-reader';

export interface RenderedFooter {
  html: string;
  text: string;
}

/**
 * A fault in the footer template itself. A Handlebars message quotes the template source around the fault,
 * which can hold a mail address, so only the line of a parse error is kept: the message of this error is
 * safe to log and to hand out.
 */
export class FooterFaultError extends Error {
  constructor(public readonly fault: FooterFault, public readonly line?: string) {
    super(line ?? fault);
    this.name = 'FooterFaultError';
  }
}

/** The fault for anything Handlebars threw. */
function faultOf(error: unknown): FooterFaultError {
  return new FooterFaultError('render-failed', /^(?:Parse|Lexical) error on line \d+/.exec(error instanceof Error ? error.message : '')?.[0]);
}

/** Refuses a source before anything of it is compiled or run. Size and parentheses come first: parsing costs too. */
async function checkSource(source: string): Promise<void> {
  if (isTooLong(source) || hasTooManyPlaceholders(source)) throw new FooterFaultError('too-long');
  if (!hasOnlySimpleTags(source)) throw new FooterFaultError('not-plain');
  const { default: Handlebars } = await import('handlebars');
  let program: hbs.AST.Program;
  try {
    program = Handlebars.parse(source);
  } catch (error) {
    throw faultOf(error);
  }
  // A fresh environment has the built-in helpers only, as the one that compiles the footer.
  if (!isPlainProgram(program, new Set(Object.keys(Handlebars.create().helpers)))) throw new FooterFaultError('not-plain');
}

/** The two halves with the variables in. Every failure in here is the template's (`FooterFaultError`). */
async function fill(footer: Resolved, variables: Record<string, string>): Promise<RenderedFooter> {
  await checkSource(footer.html);
  await checkSource(footer.text);
  try {
    return { html: (await compiled(footer, 'html'))(variables), text: (await compiled(footer, 'text'))(variables) };
  } catch (error) {
    throw faultOf(error);
  }
}

async function filled(tenantId: string, footer: Resolved): Promise<RenderedFooter> {
  const { html, text } = await fill(footer, sharedMailVariables(await getAppEmailConfig(tenantId), true));
  if (isTooLong(html) || isTooLong(text)) throw new FooterFaultError('too-long');
  const clean = await sanitizeFooter(html);
  // The cleaned html too: what cleaning takes out can have stood in the middle of an address.
  if ([html, clean, text].some(holdsReserved)) throw new FooterFaultError('reserved-address');
  // The clipping box is what keeps the footer to itself: allowed styles (a huge padding or font on a link)
  // could otherwise paint, and catch clicks, over what stands around it. It is a <section>, not a <div>, and
  // <section> is not an allowed footer tag and must never become one. The box holds wherever flow content may
  // stand (a <div>, a table cell; a mail, the answer page, the guest page), because a footer that a browser
  // would nest otherwise than it is written is refused.
  // Limits: Outlook on the desktop ignores overflow, so there a style can still paint outside. And a layout that
  // puts the footer where no flow content may stand (straight into a <table>) moves the whole box.
  if (!keepsItsNesting(clean)) throw new FooterFaultError('misnested');
  return { html: `<section style="overflow:hidden">${clean}</section>`, text };
}

export const FOOTER_REPORTS_MAX = 200;
/** What this instance has sent to Sentry already, the oldest first. Exported for the tests, which clear it. */
export const footerReports = new Set<string>();

/** True for the first report of a footer with this reason. The set is bounded: the oldest entry makes room. */
function isFirstReport(footerKey: string, reason: string): boolean {
  const report = JSON.stringify([footerKey, reason]);
  if (footerReports.has(report)) return false;
  if (footerReports.size >= FOOTER_REPORTS_MAX) footerReports.delete(footerReports.values().next().value as string);
  footerReports.add(report);
  return true;
}

/**
 * A footer was left out: a log entry for every call, one Sentry event per instance, footer and reason, because the
 * guest view of a journal comes by here on every visit and must not wait for Sentry each time. `reason` must be safe
 * to log. Never throws.
 */
export async function reportFooterFault(tenantId: string, footerKey: string, reason: string): Promise<void> {
  logger.error('Footer template failed', { tenantId, footerKey, reason });
  if (!isFirstReport(footerKey, reason)) return;
  try {
    await reportToSentry({ message: 'Footer template failed', tags: { appId: tenantId, footerKey }, fingerprint: ['footer-template', footerKey] });
  } catch {
    // reporting must never break a mail or a page
  }
}

/** Never throws. No key = undefined without a log; an unusable or faulty footer = undefined, logged and reported (`reportFooterFault`). */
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
