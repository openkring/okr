// apps/functions/src/email/render-email.ts
// The only place that composes a mail: a layout (standard, plain or a chosen layout key) around either a text template
// or a composer body. Templates are found by fixed document id (design 7.2), never chosen per send.
import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions/v2';
import {
  EmailLayoutChoice,
  EmailLayoutKey,
  EmailPlainLayoutKey,
  EmailTextPasswordResetKey,
  TemplateKind,
} from '@okr/shared-models';
import { forkKeyFor, mailLayoutWidth } from '@okr/shared-util-core';
import { getAppEmailConfig } from '../auth/email-templates';
import { sanitizeEmailBody, sanitizeResetMail } from '../pdf/sanitize';
import { reportToSentry } from '../srv/sentry';
import { htmlToText } from './html-to-text';
import { keepsItsNesting, layoutHasContent, layoutTargetFor, layoutWidthVariables, mailGreetingOf, placeResetLink, receiptYearOf, sharedMailVariables, SHARED_TEMPLATE_OWNER } from './render-email.logic';
import { RenderedFooter, renderFooter, reportFooterFault } from './render-footer';
import { compiled, firestoreTemplateReader, readOwned, Resolved, resolvedFrom, TemplateReader } from './template-reader';

export { firestoreTemplateReader };
export type { TemplateReader };

export type EmailTemplateErrorCode = 'no-standard-layout' | 'no-layout' | 'no-text' | 'layout-without-content' | 'bad-preview' | 'no-content';

/** A template problem (missing, unusable, malformed). Messages never carry variables, links or addresses. */
export class EmailTemplateError extends Error {
  constructor(
    message: string,
    public readonly code: EmailTemplateErrorCode
  ) {
    super(message);
    this.name = 'EmailTemplateError';
  }
}

export interface RenderEmailRequest {
  tenantId: string;
  layout: EmailLayoutChoice;
  /** Okey of a shared text template, e.g. `EmailTextPasswordResetKey`. Wins over `body`. */
  textKey?: string;
  /** Composer body, already sanitised by the caller. */
  body?: string;
  /** For the text template only: the layout, also tenant-editable, sees the shared variables and the content. */
  variables?: Record<string, string>;
  attachmentName?: string;
  /** Fills `{{greeting}}` of the layout, e.g. «Liebe Anna» (a mail to one person only). Without it the variable is empty. */
  greeting?: string;
  /** Fills `{{receiptYear}}` of the layout, e.g. «2026» (a mail with a receipt). Without it the variable is empty. */
  receiptYear?: string;
  /** Passes `contact_email` to the layout (composer mail only). */
  includeContact?: boolean;
  /** Do not drop to the plain layout when the tenant has no standard layout. */
  noPlainFallback?: boolean;
  /** Renders this exact version (possibly a draft) in place of the resolved template of the same kind. Preview callable only. */
  previewVersion?: { okey: string; version: number };
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** The tenant's own doc first, then the shared one; the first usable, published one wins. */
async function resolveTemplate(read: TemplateReader, tenantId: string, kind: TemplateKind, baseKey: string): Promise<Resolved | undefined> {
  return (await readOwned(read, forkKeyFor(baseKey, tenantId), tenantId, kind)) ?? readOwned(read, baseKey, SHARED_TEMPLATE_OWNER, kind);
}

async function resolvePreview(read: TemplateReader, preview: { okey: string; version: number }): Promise<{ kind: TemplateKind; template: Resolved }> {
  const { doc, version } = await read(preview.okey, preview.version);
  const kind = doc?.kind;
  if (!version || (kind !== 'emailLayout' && kind !== 'emailText')) {
    throw new EmailTemplateError('The previewed version is not an email template', 'bad-preview');
  }
  return { kind, template: resolvedFrom(preview.okey, preview.version, version, doc) };
}

async function resolveLayout(read: TemplateReader, req: RenderEmailRequest, override?: Resolved): Promise<Resolved> {
  if (override) return override;
  const target = layoutTargetFor(req.layout, req.tenantId);
  if (target.mode === 'key') {
    // A chosen layout that cannot be used is refused: no silent fallback changes how the mail looks.
    const chosen = target.own
      ? await readOwned(read, target.key, req.tenantId, 'emailLayout')
      : await resolveTemplate(read, req.tenantId, 'emailLayout', target.key);
    if (!chosen) throw new EmailTemplateError('The chosen email layout is not usable', 'no-layout');
    return chosen;
  }
  if (target.mode === 'standard') {
    // Only the tenant's own doc: the standard layout has no shared doc (design 7.2).
    const standard = await readOwned(read, forkKeyFor(EmailLayoutKey, req.tenantId), req.tenantId, 'emailLayout');
    if (standard) return standard;
    if (req.noPlainFallback) throw new EmailTemplateError('The tenant has no standard email layout', 'no-standard-layout');
  }
  const plain = await resolveTemplate(read, req.tenantId, 'emailLayout', EmailPlainLayoutKey);
  if (!plain) throw new EmailTemplateError('No usable email layout', 'no-layout');
  return plain;
}

/**
 * The width on a desktop of the layout a mail is sent in, so its blocks are laid out for it (`mailContentWidth`). A layout that
 * cannot be resolved gives the normal width: the send itself refuses it later, with its own error.
 */
export async function layoutMailWidth(tenantId: string, layout: EmailLayoutChoice, read: TemplateReader = firestoreTemplateReader): Promise<number> {
  try {
    return (await resolveLayout(read, { tenantId, layout })).mailWidth;
  } catch (error) {
    if (error instanceof EmailTemplateError) return mailLayoutWidth(undefined);
    throw error;
  }
}

function attachmentNote(name: string, escape: (s: string) => string): { html: string; text: string } {
  return {
    html: `<p style="border-top:1px solid #eeeeee;padding-top:16px;color:#555555;font-size:14px;">📎 Beilage: <strong>${escape(name)}</strong></p>`,
    text: `📎 Beilage: ${name}`,
  };
}

/** A mail before its layout is filled: `framed` gives it with a footer or without one. */
interface UnframedEmail {
  footerKey: string;
  footer: RenderedFooter | undefined;
  framed: (footer: RenderedFooter | undefined) => Promise<RenderedEmail>;
}

export async function renderEmail(req: RenderEmailRequest, read: TemplateReader = firestoreTemplateReader): Promise<RenderedEmail> {
  const { footer, framed } = await prepareEmail(req, read);
  return framed(footer);
}

async function prepareEmail(req: RenderEmailRequest, read: TemplateReader): Promise<UnframedEmail> {
  const { default: Handlebars } = await import('handlebars');
  const cfg = await getAppEmailConfig(req.tenantId);

  const shared = sharedMailVariables(cfg, req.includeContact);
  // Shared variables come last: a caller must not spoof the footer or the app link.
  // The footer belongs to the layout alone: neither a caller nor an email text gets one.
  const textVars = { ...req.variables, ...shared, footer: '' };

  const preview = req.previewVersion ? await resolvePreview(read, req.previewVersion) : undefined;
  const layout = await resolveLayout(read, req, preview?.kind === 'emailLayout' ? preview.template : undefined);

  let subject = '';
  let contentHtml: string;
  let contentText: string;
  if (req.textKey) {
    const text = preview?.kind === 'emailText' ? preview.template : await resolveTemplate(read, req.tenantId, 'emailText', req.textKey);
    if (!text) throw new EmailTemplateError('No usable email text', 'no-text');
    contentHtml = (await compiled(text, 'html'))(textVars);
    contentText = (await compiled(text, 'text'))(textVars);
    subject = (await compiled(text, 'subject'))(textVars);
  } else if (req.body !== undefined) {
    contentHtml = req.body;
    contentText = htmlToText(req.body);
  } else {
    throw new EmailTemplateError('Neither a text template nor a body was given', 'no-content');
  }

  if (req.attachmentName) {
    const note = attachmentNote(req.attachmentName, Handlebars.escapeExpression);
    contentHtml += note.html;
    contentText = [contentText, note.text].filter(Boolean).join('\n\n');
  }

  if (!layoutHasContent(layout.html) || !layoutHasContent(layout.text)) {
    throw new EmailTemplateError('The email layout has no content slot', 'layout-without-content');
  }
  const own = { ...shared, ...layoutWidthVariables(layout.mailWidth), greeting: req.greeting ?? '', receiptYear: req.receiptYear ?? '' };
  return {
    footerKey: layout.footerKey,
    // never sees the content or a caller's variable: `renderFooter` fills it with the shared ones only
    footer: await renderFooter(req.tenantId, layout.footerKey, read),
    framed: async (footer) => ({
      subject,
      html: (await compiled(layout, 'html'))({ ...own, content: contentHtml, footer: footer?.html ?? '' }),
      text: (await compiled(layout, 'text'))({ ...own, content: contentText, footer: footer?.text ?? '' }),
    }),
  };
}

/**
 * A composer body in its layout: the body is sanitised here (never trust the client's HTML), the tenant's
 * contact address goes into the footer, and the result carries both halves. A failure throws; the sender
 * sees an error and nothing is sent (design 8).
 */
export async function composeBody(
  tenantId: string,
  input: { body: string; layout?: EmailLayoutChoice; attachmentName?: unknown; greeting?: unknown; receiptYear?: unknown },
  read: TemplateReader = firestoreTemplateReader
): Promise<RenderedEmail> {
  const body = await sanitizeEmailBody(input.body);
  // The name arrives from a client on every path: anything but real text means no note.
  const attachmentName = typeof input.attachmentName === 'string' ? input.attachmentName.trim() : '';
  // Checked after sanitising: a body of nothing but dropped tags would go out as an empty framed mail,
  // unless the attachment note gives it content.
  if (!attachmentName && !htmlToText(body) && !/<img\s[^>]*\bsrc=/i.test(body)) throw new EmailTemplateError('The mail body is empty', 'no-content');
  return renderEmail(
    { tenantId, layout: input.layout ?? 'standard', body, attachmentName: attachmentName || undefined, greeting: mailGreetingOf(input.greeting), receiptYear: receiptYearOf(input.receiptYear), includeContact: true },
    read
  );
}

/**
 * The reset mail from our own templates, or `undefined` when the caller should fall to the next
 * source. A password reset must never fail because of a template, so this never throws.
 *
 * Templates are tenant-editable and the link opens any account, so they render a random token as `url`.
 * The html is then sanitised to a strict allowlist, and only that output is sent. The link replaces the
 * token last, and only where `placeResetLink` allows (design 7.5).
 *
 * The layout's footer is cleaned and checked with the rest. A footer that spoils the check, or that a browser
 * would not keep inside its box (it could then cover the link), is left out: the mail goes out without it.
 */
export async function renderPasswordResetEmail(
  tenantId: string,
  variables: Record<string, string>,
  read: TemplateReader = firestoreTemplateReader
): Promise<RenderedEmail | undefined> {
  const fail = async (reason: string, code: string): Promise<undefined> => {
    // No link, no address in the log: only what identifies the cause.
    logger.error('Password-reset email template failed', { tenantId, reason, code });
    await reportToSentry({
      message: 'Password-reset email template failed',
      tags: { appId: tenantId, code },
      fingerprint: ['password-reset-template', code],
    });
    return undefined;
  };

  try {
    const link = variables['url'] ?? '';
    // No scheme and no colon: the sanitiser has to keep it as an href.
    const token = `okr-reset-${randomUUID()}`;
    const { footerKey, footer, framed } = await prepareEmail(
      { tenantId, layout: 'standard', textKey: EmailTextPasswordResetKey, noPlainFallback: true, variables: { ...variables, url: token } },
      read
    );
    const place = async (used: RenderedFooter | undefined): Promise<{ mail?: RenderedEmail; nested: boolean }> => {
      const mail = await framed(used);
      const html = await sanitizeResetMail(mail.html, !!used);
      const nested = keepsItsNesting(html);
      if (!link || (used && !nested)) return { nested };
      const halves = placeResetLink({ ...mail, html }, token, link);
      return { mail: halves && { ...halves, subject: mail.subject }, nested };
    };
    // Without its message, which can quote the template.
    const complete = footer && (await place(footer).catch(() => 'failed' as const));
    const withFooter = complete === 'failed' ? undefined : complete?.mail;
    const bare = withFooter ? undefined : await place(undefined);
    const placed = withFooter ?? bare?.mail;
    if (!placed) return await fail('The rendered mail has no valid place for the link', 'link-refused');
    // The caller needs a subject: an empty one would make the send throw with no fallback.
    // A template's line breaks or doubled spaces have no place in a header.
    const subject = placed.subject.replace(/\s+/g, ' ').trim();
    if (!subject) return await fail('The rendered mail has no subject', 'subject-missing');
    if (footer && !withFooter) {
      const layoutFault = bare?.nested ? 'not-safe-in-reset-mail' : 'layout-misnested';
      await reportFooterFault(tenantId, footerKey, complete === 'failed' ? 'layout-failed-with-footer' : layoutFault);
    }
    return { ...placed, subject };
  } catch (error) {
    if (error instanceof EmailTemplateError && error.code === 'no-standard-layout') {
      logger.info('Password reset: tenant has no standard email layout yet', { tenantId });
      return undefined;
    }
    const code = error instanceof EmailTemplateError ? error.code : 'render-failed';
    return await fail(error instanceof Error ? error.message : 'unknown', code);
  }
}
