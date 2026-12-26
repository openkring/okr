import { forkKeyFor, mailLayoutWidth } from '@okr/shared-util-core';
import { newTemplateVersion } from './pdf-template.util';
import {
  EmailLayoutChoice, EmailLayoutKey, EmailPlainLayoutKey, EmailTextPasswordResetKey, TemplateKind, TemplateModel, TemplateVersionModel,
} from '@okr/shared-models';

/** The kind of a template. Legacy docs have no `kind` and are PDF templates. */
export function templateKindOf(t: Pick<TemplateModel, 'kind'>): TemplateKind {
  return t.kind ?? 'pdf';
}

/** True for the email kinds (layout and text), false for PDF templates and footers. */
export function isEmailTemplate(t: Pick<TemplateModel, 'kind'>): boolean {
  const kind = templateKindOf(t);
  return kind === 'emailLayout' || kind === 'emailText';
}

/** True for the kinds written as html and text and previewed by the server: both email kinds and the footer. */
export function hasTextHalf(t: Pick<TemplateModel, 'kind'>): boolean {
  return isEmailTemplate(t) || templateKindOf(t) === 'footer';
}

/** What stops an email template or a footer from being published. */
export type EmailPublishProblem =
  | 'no_content' | 'no_link' | 'no_subject' | 'no_footer_content' | 'no_footer_html' | 'no_footer_text' | 'no_footer_chosen';

const CONTENT_SLOT = /\{\{\{\s*content\s*\}\}\}/;
const FOOTER_SLOT = /\{\{\{\s*footer\s*\}\}\}/;
const URL_SLOT = /\{\{\{?\s*url\s*\}\}\}?/;

function isKeyOrTenantCopy(okey: string, baseKey: string): boolean {
  return okey === baseKey || okey.startsWith(baseKey + '_');
}

/**
 * Why an email template or footer version cannot be published, or undefined if it can.
 * A layout needs the content slot in both halves, and the footer slot in both halves
 * exactly when it names a footer. The password-reset text needs the link in both halves
 * and a subject. A footer needs both halves. PDF templates and other texts are not checked.
 */
export function emailPublishProblem(
  template: Pick<TemplateModel, 'okey' | 'kind' | 'footerKey'>,
  version: Pick<TemplateVersionModel, 'html' | 'text' | 'subject'>
): EmailPublishProblem | undefined {
  const html = version.html ?? '';
  const text = version.text ?? '';
  if (templateKindOf(template) === 'footer') {
    return html.trim() && text.trim() ? undefined : 'no_footer_content';
  }
  if (templateKindOf(template) === 'emailLayout') {
    if (!CONTENT_SLOT.test(html) || !CONTENT_SLOT.test(text)) return 'no_content';
    // a layout read from Firestore may lack `footerKey`
    if (!template.footerKey) return FOOTER_SLOT.test(html) || FOOTER_SLOT.test(text) ? 'no_footer_chosen' : undefined;
    if (!FOOTER_SLOT.test(html)) return 'no_footer_html';
    if (!FOOTER_SLOT.test(text)) return 'no_footer_text';
  }
  if (templateKindOf(template) === 'emailText' && isKeyOrTenantCopy(template.okey, EmailTextPasswordResetKey)) {
    if (!URL_SLOT.test(html) || !URL_SLOT.test(text)) return 'no_link';
    if (!(version.subject ?? '').trim()) return 'no_subject';
  }
  return undefined;
}

/**
 * The standard layout is never deleted: without it a composer mail has no frame. Neither are the
 * shared templates: deleting a `system` doc changes nothing (`getDeletePatch`), and only a tenant's
 * own copy goes back to the shared text.
 */
export function canDeleteEmailTemplate(okey: string): boolean {
  return !isKeyOrTenantCopy(okey, EmailLayoutKey) && okey !== EmailPlainLayoutKey && okey !== EmailTextPasswordResetKey;
}

/**
 * What copying a shared email template does, given the tenant's document under the fixed id:
 * none yet creates it, a live one is opened, an archived one (a tenant's delete only archives)
 * is reset to the shared content. A live doc with neither a published nor a draft version is
 * what a copy interrupted midway leaves behind, so it is reset too instead of staying empty.
 */
export function emailCopyPlan(
  existing: Pick<TemplateModel, 'isArchived' | 'currentVersion' | 'draftVersion'> | undefined
): 'create' | 'open' | 'reset' {
  if (!existing) return 'create';
  if (existing.isArchived) return 'reset';
  return !existing.currentVersion && !existing.draftVersion ? 'reset' : 'open';
}

/**
 * The document id of a tenant's copy of an email template. A key that already names this
 * tenant's copy is returned unchanged, so copying a copy never gives `<okey>_scs_scs`.
 */
export function emailCopyKey(okey: string, tenantId: string): string {
  const suffix = '_' + tenantId;
  return okey.endsWith(suffix) ? okey : forkKeyFor(okey, tenantId);
}

/** An email layout a sender can choose besides `standard` and `plain`: the key the server resolves, and its name. */
export interface EmailLayoutOption {
  key: EmailLayoutChoice;
  name: string;
}

/** What a sender or a select may use, as on the server: published, live, and owned by exactly the tenant or by `system`. */
export function isUsableTemplate(t: Pick<TemplateModel, 'tenants' | 'isArchived' | 'currentVersion'>, tenantId: string): boolean {
  return !t.isArchived && (t.currentVersion ?? 0) > 0
    && t.tenants?.length === 1 && (t.tenants[0] === tenantId || t.tenants[0] === 'system');
}

/**
 * The tenant's further email layouts for the Vorlage select (spec 1.145), sorted by name. Only published, live
 * layouts owned exactly by the tenant or by `system` count, as on the server. Standard and plain stay out: the
 * select offers them first under their own labels. A tenant copy of a shared layout is offered once, under the
 * shared key, so the server picks the copy and falls back to the shared doc as for every 1.141 template.
 */
export function emailLayoutOptions(
  templates: Pick<TemplateModel, 'okey' | 'kind' | 'name' | 'tenants' | 'isArchived' | 'currentVersion'>[],
  tenantId: string
): EmailLayoutOption[] {
  const usable = templates.filter((t) =>
    templateKindOf(t) === 'emailLayout' && isUsableTemplate(t, tenantId)
    && !isKeyOrTenantCopy(t.okey, EmailLayoutKey) && !isKeyOrTenantCopy(t.okey, EmailPlainLayoutKey));
  const shared = new Set(usable.filter((t) => t.tenants[0] === 'system').map((t) => t.okey));
  const suffix = '_' + tenantId;
  const byKey = new Map<string, EmailLayoutOption>();
  for (const t of usable) {
    const base = t.okey.endsWith(suffix) ? t.okey.slice(0, -suffix.length) : '';
    const isCopy = !!base && shared.has(base);
    const key = isCopy ? base : t.okey;
    // the tenant's copy names the layout the tenant actually gets
    if (!byKey.has(key) || isCopy) byKey.set(key, { key, name: t.name || key });
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

/**
 * The preview with every link opening in a new tab: inside the sandboxed iframe a plain link could not
 * navigate at all. A `<base>` goes into the head (before the doctype it would switch to quirks mode).
 */
export function withLinksInNewTab(html: string): string {
  const base = '<base target="_blank">';
  const head = /<head[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + base + html.slice(head.index + head[0].length);
  return base + html;
}

/**
 * The document id of a layout a tenant adds itself (spec 1.145: any published layout of the tenant can be
 * chosen as a Vorlage). The `_<tenant>` suffix is what the rules require of an email kind and what the server
 * reads as the tenant's own doc. `email-layout-…` keeps it out of the standard (`email-layout_…`) family.
 */
export function newEmailLayoutKey(tenantId: string): string {
  return `email-layout-${randomTemplateId()}_${tenantId}`;
}

/** Eight random characters for the id of a template a tenant adds itself. */
export function randomTemplateId(): string {
  let id = '';
  while (id.length < 8) id += Math.random().toString(36).slice(2).replace(/[^a-z0-9]/g, '');
  return id.slice(0, 8);
}

/** A new email layout of one tenant under the given key. */
export function newEmailLayout(tenantId: string, key: string): TemplateModel {
  const t = new TemplateModel(tenantId);
  t.okey = key;
  t.kind = 'emailLayout';
  t.defaultOutputFormat = 'html';
  return t;
}

/**
 * The width on a desktop of the layout a mail is written in (`mailWidth` of its template), so the editor's canvas is as wide as the
 * mail. 'standard' is the tenant's own standard layout; a chosen key is the tenant's copy of it, else the doc itself (as the server
 * resolves it); 'plain' and an unknown layout are the normal width.
 */
export function layoutMailWidthOf(
  templates: Pick<TemplateModel, 'okey' | 'mailWidth'>[], layout: EmailLayoutChoice, tenantId: string,
): number {
  if (layout === 'plain') return mailLayoutWidth(undefined);
  const keys = layout === 'standard' ? [`${EmailLayoutKey}_${tenantId}`] : [`${layout}_${tenantId}`, layout];
  const found = keys.map((key) => templates.find((t) => t.okey === key)).find((t) => t !== undefined);
  return mailLayoutWidth(found?.mailWidth);
}

/** The first draft of a new layout: a plain frame around the content slot, so it can be published as it is. */
export function starterEmailLayoutVersion(version: number): TemplateVersionModel {
  const v = newTemplateVersion(version);
  v.html = [
    '<!doctype html>',
    '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>',
    '<body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#222">',
    '  <div style="max-width:{{mail_width}}px;margin:0 auto">{{{content}}}</div>',
    '</body></html>',
  ].join('\n');
  v.text = '{{{content}}}';
  return v;
}
