import { TemplateModel, TemplateVersionModel } from '@okr/shared-models';
import { escapeHtml, fill } from '@okr/shared-util-core';
import { isUsableTemplate, newEmailLayoutKey, randomTemplateId, templateKindOf } from './email-template.util';
import { copyTemplate, newTemplateVersion } from './pdf-template.util';

/** A footer a layout or a journal can choose: its template key and its name. */
export interface FooterOption {
  key: string;
  name: string;
}

/** The document id of a footer a tenant adds. The `_<tenant>` suffix is what the rules require of a non-pdf kind. */
export function newFooterKey(tenantId: string): string {
  return `footer-${randomTemplateId()}_${tenantId}`;
}

/** A new footer of one tenant under the given key. */
export function newFooter(tenantId: string, key: string, name: string): TemplateModel {
  const t = new TemplateModel(tenantId);
  t.okey = key;
  t.name = name;
  t.kind = 'footer';
  t.defaultOutputFormat = 'html';
  return t;
}

/** The first draft of a new footer: a simple table with inline styles, so that mail programs show it. */
export function starterFooterVersion(version: number): TemplateVersionModel {
  const v = newTemplateVersion(version);
  v.html = [
    '<table width="100%" cellpadding="0" cellspacing="0" style="font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;color:#666666">',
    '  <tr>',
    '    <td style="padding:16px 0;border-top:1px solid #dddddd;text-align:center">',
    '      <a href="{{app_url}}" style="color:#666666">{{app_name}}</a><br>',
    '      {{#if contact_email}}<a href="mailto:{{contact_email}}" style="color:#666666">{{contact_email}}</a><br>{{/if}}',
    '      © {{year}}',
    '    </td>',
    '  </tr>',
    '</table>',
  ].join('\n');
  v.text = [
    '{{app_name}}',
    '{{app_url}}',
    '{{#if contact_email}}{{contact_email}}{{/if}}',
    '© {{year}}',
  ].join('\n');
  return v;
}

/** The footers of this tenant that can be chosen, sorted by name. */
export function footerOptions(templates: TemplateModel[], tenantId: string): FooterOption[] {
  return templates
    .filter((t) => templateKindOf(t) === 'footer' && isUsableTemplate(t, tenantId))
    .map((t) => ({ key: t.okey, name: t.name || t.okey }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

/**
 * The options of a footer select: the footers usable by `owner` (the tenant, or `system` for a shared
 * template, which only shared footers fit). A stored footer that is none of them stays selectable, under its
 * name or else its key, so that opening the editor never loses it; `unavailableLabel` marks it, '' does not.
 */
export function footerChoices(
  templates: TemplateModel[], owner: string, storedKey: string | undefined, unavailableLabel: string
): FooterOption[] {
  const options = footerOptions(templates, owner);
  if (!storedKey || options.some((o) => o.key === storedKey)) return options;
  const name = templates.find((t) => t.okey === storedKey)?.name || storedKey;
  return [...options, { key: storedKey, name: unavailableLabel ? `${name} ${unavailableLabel}` : name }];
}

/** The names of the email layouts that use a footer, sorted, each once; archived ones are left out. */
export function layoutsWithFooter(templates: TemplateModel[], footerKey: string): string[] {
  const names = templates
    .filter((t) => templateKindOf(t) === 'emailLayout' && !t.isArchived && t.footerKey === footerKey)
    .map((t) => t.name || t.okey);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, 'de'));
}

/**
 * The question before a footer is deleted, naming the layouts that use it (`usedBy` holds `{names}`). The
 * alert renders its message as html, so the stored names are escaped.
 */
export function footerDeleteQuestion(layoutNames: string[], usedBy: string, question: string): string {
  if (layoutNames.length === 0) return question;
  return `${fill(usedBy, { names: layoutNames.map(escapeHtml).join(', ') })} ${question}`;
}

/** True for the kinds a tenant can add freely. An email text is only read under its fixed id, so a copy of one would never be sent. */
export function canCopyTemplate(t: Pick<TemplateModel, 'kind'>): boolean {
  return templateKindOf(t) !== 'emailText';
}

/**
 * The document a copy of a template starts as. It is the copying tenant's own, also when the source is shared:
 * the rules only let a template be created for one tenant. A layout and a footer need an id that names the
 * tenant; a PDF template gets a generated one.
 */
export function templateCopyFor(source: TemplateModel, nameSuffix: string, tenantId: string): TemplateModel {
  const copy = copyTemplate(source, nameSuffix);
  copy.tenants = [tenantId];
  const kind = templateKindOf(source);
  if (kind === 'footer') copy.okey = newFooterKey(tenantId);
  if (kind === 'emailLayout') copy.okey = newEmailLayoutKey(tenantId);
  return copy;
}

/**
 * True when the server refused a preview because of the template itself. A lost connection or
 * another failure has a different code and says nothing about the template.
 */
export function isTemplateFault(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === 'functions/failed-precondition';
}

/** The causes of a footer fault that have a sentence of their own; `render-failed` gets the general one. */
const FOOTER_FAULT_REASONS = ['too-long', 'not-plain', 'reserved-address', 'misnested'] as const;
export type FooterFaultReason = (typeof FOOTER_FAULT_REASONS)[number];

/** `details` of the preview error, `{ reason, line? }`; undefined from a server that sends none. */
function faultDetails(error: unknown): { reason?: unknown; line?: unknown } | undefined {
  const details = (error as { details?: unknown } | undefined)?.details;
  if (details === undefined || details === null) return undefined;
  return typeof details === 'object' ? details : {};
}

/** The cause the server names in the fault of a footer, or undefined for the general text. */
export function footerFaultReason(error: unknown): FooterFaultReason | undefined {
  const reason = faultDetails(error)?.reason;
  return FOOTER_FAULT_REASONS.find((known) => known === reason);
}

/**
 * The line the server names in the fault of a footer, or undefined when it names none. A server without
 * `details` names it in the message only.
 */
export function footerFaultLine(error: unknown): number | undefined {
  const details = faultDetails(error);
  if (details) {
    const { reason, line } = details;
    return reason === 'render-failed' && typeof line === 'number' && Number.isInteger(line) && line > 0 ? line : undefined;
  }
  const message = (error as { message?: unknown } | undefined)?.message;
  const line = typeof message === 'string' ? /^(?:Parse|Lexical) error on line (\d+)/.exec(message)?.[1] : undefined;
  return line ? Number(line) : undefined;
}
