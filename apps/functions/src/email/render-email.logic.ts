// apps/functions/src/email/render-email.logic.ts
// Pure decisions of the email renderer. The Firestore-backed renderer builds on these.
import { EmailLayoutChoice, EmailLayoutKey, EmailPlainLayoutKey, type TemplateKind } from '@okr/shared-models';
import { forkKeyFor, mailLayoutWidth } from '@okr/shared-util-core';

/** The slice of a `templates/{id}` doc the renderer reads. Legacy docs have no `kind`. */
export interface StoredTemplate {
  kind?: TemplateKind;
  tenants?: string[];
  isArchived?: boolean;
  currentVersion?: number;
  sampleData?: string;
  /** emailLayout only: 700 for a wide layout; anything else (a legacy doc lacks it) is the normal width (`mailLayoutWidth`) */
  mailWidth?: unknown;
  /** emailLayout only: the footer that fills `{{{footer}}}`; '' or absent (a legacy doc) = none */
  footerKey?: string;
}

/** The `tenants` entry of a shared email template: the operator's, used by every tenant. */
export const SHARED_TEMPLATE_OWNER = 'system';

/**
 * A template is usable when it is of the wanted kind, published, not archived and owned exactly by
 * `owner`: the tenant for a fork key, `system` for a base key. Containing the owner is not enough. The
 * rules let a tenant create a doc under any key with a mixed `tenants`, and that tenant's edit must
 * not reach another tenant's mail (design 7.2).
 */
export function isUsableEmailTemplate(doc: StoredTemplate | undefined, owner: string, kind: TemplateKind): boolean {
  if (!doc) return false;
  if ((doc.kind ?? 'pdf') !== kind) return false;
  if (doc.isArchived === true) return false;
  if ((doc.currentVersion ?? 0) < 1) return false;
  return doc.tenants?.length === 1 && doc.tenants[0] === owner;
}

/** An emailLayout must carry the unescaped content slot, otherwise the body would vanish from the mail. */
export function layoutHasContent(source: string): boolean {
  return /\{\{\{\s*content\s*\}\}\}/.test(source);
}

/** Around the sanitised reset html, which has no document structure of its own left. */
function inResetShell(fragment: string): string {
  return '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>'
    + `<body style="margin:0;padding:0;background-color:#fff;">${fragment}</body></html>`;
}

/**
 * The token is, every time, the exact `href` of an `<a>`. Only sound on `sanitizeResetMail` output: it is
 * well-formed and escapes `<`, `>` and `"` inside attribute values, so a tag and an attribute can be read
 * off the string.
 */
function isOnlyALink(html: string, token: string): boolean {
  const occurrences = html.split(token).length - 1;
  const href = ` href="${token}"`;
  const links = (html.match(/<a\s[^<>]*>/g) ?? []).reduce((count, tag) => count + tag.split(href).length - 1, 0);
  return occurrences > 0 && links === occurrences;
}

/**
 * The token is there, and each time alone on its line, with only ascii spaces or tabs around it. Other
 * whitespace does not count: a client that linkifies the text half can read a url across a U+FEFF or
 * U+00A0 and would send the link to whoever the url names.
 */
function standsAlone(text: string, token: string): boolean {
  const occurrences = text.split(token).length - 1;
  const alone = text.replace(/\r\n/g, '\n').split('\n').filter((line) => line.replace(/^[ \t]+|[ \t]+$/g, '') === token).length;
  return occurrences > 0 && alone === occurrences;
}

/**
 * Swaps the token of a rendered reset mail for the real link, which never enters a template (a template
 * can read a variable character by character, so only the token may be readable to it). `mail.html` must
 * be the output of `sanitizeResetMail`; the result is that html in a fixed shell, so the bytes checked are
 * the bytes sent. `undefined` unless the token is only ever the `href` of an `<a>` in the html, stands
 * alone on its line in the text, and is not in the subject. So a template cannot lead the link anywhere but into a link.
 */
export function placeResetLink(mail: { html: string; text: string; subject: string }, token: string, link: string): { html: string; text: string } | undefined {
  if (mail.subject.includes(token) || !standsAlone(mail.text, token) || !isOnlyALink(mail.html, token)) return undefined;
  return {
    html: inResetShell(mail.html).split(token).join(link.replace(/&/g, '&amp;').replace(/"/g, '&quot;')),
    text: mail.text.split(token).join(link),
  };
}

// Table parts stand only where a browser keeps them. Anything else it re-nests, and a later end tag then closes
// an element further out than the one it was written for.
const TABLE_PARENTS: Record<string, string[]> = {
  caption: ['table'], colgroup: ['table'], thead: ['table'], tbody: ['table'], tfoot: ['table'],
  col: ['table', 'colgroup'], tr: ['table', 'thead', 'tbody', 'tfoot'], td: ['tr'], th: ['tr'],
};
const TABLE_ONLY = new Set(Object.values(TABLE_PARENTS).flat());
// Every void tag the two sanitisers allow; they write no end tag for it.
const VOID_TAG = /^(?:br|col|hr|img)$/;
const HEADING = /^h[1-6]$/;

/**
 * Whether a browser builds the elements of `html` as they are written, so that no element ends before its own
 * end tag. Only sound on `sanitizeResetMail` and `sanitizeFooter` output (their tags, `<` and `>` escaped everywhere else). Table
 * parts, list items and headings are the tags whose start or end can close a box around them.
 */
export function keepsItsNesting(html: string): boolean {
  const open: string[] = [];
  for (const [, slash, name] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)[^<>]*>/g)) {
    if (slash) {
      if (open.pop() !== name) return false;
      continue;
    }
    const parent = open[open.length - 1] ?? '';
    if (TABLE_PARENTS[name] ? !TABLE_PARENTS[name].includes(parent) : TABLE_ONLY.has(parent)) return false;
    if (name === 'li' && parent !== 'ul' && parent !== 'ol') return false;
    if (HEADING.test(name) && open.some((tag) => HEADING.test(tag))) return false;
    if (!VOID_TAG.test(name)) open.push(name);
  }
  return open.length === 0;
}

/** A document id a client may name as a layout: no path separator, no dots, nothing that reads as a query. */
const LAYOUT_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

/**
 * The layout a client asked for: `standard`, `plain`, or the key of an emailLayout template (spec 1.145).
 * Anything that is not a well-formed key (also none) is `standard`, as before layouts had keys.
 */
export function asLayoutChoice(value: unknown): EmailLayoutChoice {
  return typeof value === 'string' && LAYOUT_KEY.test(value) ? value : 'standard';
}

/** How the renderer finds a layout: one of the two fixed resolutions, or a template key. */
export type LayoutTarget = { mode: 'standard' } | { mode: 'plain' } | { mode: 'key'; key: string; own: boolean };

/**
 * Where a layout choice points. The ids of the standard and plain layouts (base or this tenant's copy) mean
 * those layouts, so the base key `email-layout` is never read. A key ending in `_<tenantId>` is the tenant's
 * own doc (`own`); any other key is a shared doc, which the tenant's copy `<key>_<tenantId>` overrides.
 */
export function layoutTargetFor(layout: unknown, tenantId: string): LayoutTarget {
  const choice = asLayoutChoice(layout);
  if (choice === 'standard' || choice === EmailLayoutKey || choice === forkKeyFor(EmailLayoutKey, tenantId)) return { mode: 'standard' };
  if (choice === 'plain' || choice === EmailPlainLayoutKey || choice === forkKeyFor(EmailPlainLayoutKey, tenantId)) return { mode: 'plain' };
  return { mode: 'key', key: choice, own: choice.endsWith('_' + tenantId) };
}

/** How far a layout's breakpoint stands beyond its width: below it, the layout is as wide as the screen (the seeded 500 / 520). */
export const MAIL_BREAKPOINT_MARGIN = 20;

/**
 * What a layout writes instead of a fixed width: `{{mail_width}}px` and `{{mail_breakpoint}}px` (the `@media` boundary). Filled
 * from the layout's own `mailWidth`, so a wide layout is drawn wide and the server lays its blocks out for that width.
 */
export function layoutWidthVariables(mailWidth: unknown): { mail_width: string; mail_breakpoint: string } {
  const width = mailLayoutWidth(mailWidth);
  return { mail_width: String(width), mail_breakpoint: String(width + MAIL_BREAKPOINT_MARGIN) };
}

/** What layouts, mail texts and footers know about the app. `contact_email` only where it is asked for. */
export function sharedMailVariables(app: { appName: string; appDomain: string; contactEmail: string }, includeContact?: boolean): Record<string, string> {
  return {
    app_name: app.appName,
    app_url: `https://${app.appDomain}`,
    year: String(new Date().getFullYear()),
    ...(includeContact ? { contact_email: app.contactEmail } : {}),
  };
}

/** Longest greeting a client may hand over: «Guten Tag» and a long first name. */
const MAX_GREETING = 100;

/**
 * The greeting a client sent for the layout's `{{greeting}}`, as one line of text. Anything that is not text gives '',
 * so the layout shows its own neutral greeting. The layout escapes it in the html half.
 */
export function mailGreetingOf(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_GREETING) : '';
}

/**
 * The year a receipt is for, as the layout's `{{receiptYear}}` («deine Zuwendungen im Jahr 2026»). The shared `{{year}}`
 * is the year of sending. Anything but four digits gives '', so the layout shows its own neutral wording.
 */
export function receiptYearOf(value: unknown): string {
  return typeof value === 'string' && /^\d{4}$/.test(value) ? value : '';
}
