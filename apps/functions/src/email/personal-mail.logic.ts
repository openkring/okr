// apps/functions/src/email/personal-mail.logic.ts
//
// A Versand that asks about events sends one mail per recipient, each with that person's signed answer link
// (design §5). Pure helpers for the personal path of `onMailing` / `onMailJob`; no Firestore, no provider.

import { randomUUID } from 'node:crypto';

import { HttpsError } from 'firebase-functions/v2/https';
import { Parser } from 'htmlparser2';

import { MAX_MAIL_REGISTRATIONS } from '@okr/shared-util-core';

import { escapeHtml } from '../calendar/mail';
import { eventRefusalOf, type AnswerRefusal } from '../calendar/refusal';
import type { AnswerableEvent } from '../calendar/invitation';

/** At most this many events one Versand asks about (the editor's limit of its Anmeldung blocks). */
export const MAX_ANSWER_EVENTS = MAX_MAIL_REGISTRATIONS;
/** At most this many email recipients with events: one 540 s `onMailJob` run at `PER_MAIL_PAUSE_MS`. */
export const MAX_PERSONAL_RECIPIENTS = 800;
/** Pause between two personal mails; keeps the provider's per-second limit. */
export const PER_MAIL_PAUSE_MS = 200;
/**
 * A personal send stops starting new mails after this long, so the 540 s run still has time to write
 * how far it got. Slow providers and big attachments can make 800 mails take longer than the run.
 */
export const PERSONAL_DEADLINE_MS = 480_000;

/** Whether a personal send has used up its time and must not start another mail. */
export function deadlineReached(startMs: number, nowMs: number, limitMs = PERSONAL_DEADLINE_MS): boolean {
  return nowMs - startMs > limitMs;
}

/** The job's end state when the deadline stopped the send: failed, with how many mails went out. */
export function deadlineOutcome(sent: number, total: number): { state: 'failed'; error: string } {
  return { state: 'failed', error: `${sent} von ${total} Mails gesendet – die Zeit hat nicht gereicht.` };
}

/** A block appended below the body of every personal mail; each has its own placeholder and per-entry url. */
export type PersonalBlock = 'answer' | 'unsubscribe';

export interface PersonalEntry {
  to: string;
  /** the signed answer link (block `answer`); absent on a newsletter send without events */
  answerUrl?: string;
  /** the signed unsubscribe link (block `unsubscribe`), set on a newsletter send only */
  unsubscribeUrl?: string;
  /** Extra mail headers for this recipient's mail (e.g. a personal `List-Unsubscribe`). */
  headers?: Record<string, string>;
}

export interface AnswerEventLine {
  name: string;
  when: string;
}

/** The calevent keys of a request: none = `[]`, each once, at most MAX_ANSWER_EVENTS, all strings. */
export function parseCaleventKeys(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((key) => typeof key !== 'string' || !key)) {
    throw new HttpsError('invalid-argument', 'caleventKeys must be a list of strings.');
  }
  const keys = [...new Set(raw as string[])];
  if (keys.length > MAX_ANSWER_EVENTS) throw new HttpsError('invalid-argument', `At most ${MAX_ANSWER_EVENTS} events.`);
  return keys;
}

/**
 * One entry per person with an address, in order. Never deduped by address: two persons sharing one
 * (a couple, a family) each get their own mail with their own link. `urlFor` gives the answer link (none
 * without events); `unsubscribeUrlFor` (a newsletter send) adds the person's unsubscribe link and its headers.
 */
export function personalEntries(
  personKeys: string[], emailByKey: Map<string, string>, urlFor: ((personKey: string) => string) | undefined,
  unsubscribeUrlFor?: (personKey: string) => string,
): PersonalEntry[] {
  const out: PersonalEntry[] = [];
  for (const key of personKeys) {
    const to = emailByKey.get(key);
    if (!to) continue;
    const unsubscribeUrl = unsubscribeUrlFor?.(key);
    out.push({
      to,
      ...(urlFor ? { answerUrl: urlFor(key) } : {}),
      ...(unsubscribeUrl ? { unsubscribeUrl, headers: unsubscribeHeaders(unsubscribeUrl) } : {}),
    });
  }
  return out;
}

/** The entries split into mail jobs of at most `size`: one `onMailJob` run sends at most MAX_PERSONAL_RECIPIENTS. */
export function chunkPersonal<T>(entries: T[], size = MAX_PERSONAL_RECIPIENTS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < entries.length; i += size) out.push(entries.slice(i, i + size));
  return out;
}

/** The links of the two blocks; `composeSample` and `fillUrl` find them in the text half by these. */
export const ANSWER_LINK_LABEL = 'An- oder abmelden';
export const UNSUBSCRIBE_LINK_LABEL = 'Newsletter abbestellen';

/** The newsletter footer line under the mail body: the person's own link to sign off. */
export function unsubscribeBlockHtml(url: string): string {
  return `<p style="text-align:center;font-size:12px;color:#6e7781;">`
    + `<a href="${escapeHtml(url)}" style="color:#6e7781;">${UNSUBSCRIBE_LINK_LABEL}</a></p>`;
}

/** The one-click unsubscribe headers (RFC 8058) of a newsletter mail. */
export function unsubscribeHeaders(url: string): Record<string, string> {
  return { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
}

/** The block under the mail body: the events and the button to the personal answer page. */
export function answerBlockHtml(url: string, events: AnswerEventLine[]): string {
  const lines = events.map((e) => `${escapeHtml(e.when)} · ${escapeHtml(e.name)}`).join('<br>');
  return `<p>Melde dich hier für die Anlässe an oder ab:</p>`
    + `<p>${lines}</p>`
    + `<p><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 20px;background:#1f6feb;color:#ffffff;`
    + `text-decoration:none;border-radius:6px;">${ANSWER_LINK_LABEL}</a></p>`;
}

/** The job's end state: `failed` only when nothing went out; any failure is named in `error`. */
export function personalOutcome(sent: number, failed: number): { state: 'sent' | 'failed'; error?: string } {
  const state = sent === 0 && failed > 0 ? 'failed' : 'sent';
  return failed > 0 ? { state, error: `${failed} von ${sent + failed} Mails konnten nicht gesendet werden.` } : { state };
}

/**
 * Where the button of an Anmeldung block leads while the mail is stored. It is no secret: only `ownAnswerLinks` acts on it,
 * and a mail that carries it anywhere else is refused.
 */
export const ANSWER_URL_PLACEHOLDER = 'https://answer.invalid/__OKR_ANSWER_URL__';

/** Reserved like `ANSWER_URL_PLACEHOLDER`: mail jobs used it for the unsubscribe link, so nothing may hold it. */
export const UNSUBSCRIBE_URL_PLACEHOLDER = 'https://unsubscribe.invalid/__OKR_UNSUBSCRIBE_URL__';

/** The reserved address of each block. */
export const BLOCK_PLACEHOLDER: Record<PersonalBlock, string> = { answer: ANSWER_URL_PLACEHOLDER, unsubscribe: UNSUBSCRIBE_URL_PLACEHOLDER };

const BLOCK_LABEL: Record<PersonalBlock, string> = { answer: ANSWER_LINK_LABEL, unsubscribe: UNSUBSCRIBE_LINK_LABEL };

/**
 * The address the links of our own blocks take while one mail job is composed: new for each job, so that no layout and
 * no body can name it. `fillUrl` puts each person's signed link in its place.
 */
export function newStandIn(block: PersonalBlock): string {
  return `https://${block}.invalid/${randomUUID()}`;
}

/** The drawn button of an Anmeldung block (mail-block-templates.ts), up to its address and from there on. */
const OWN_ANSWER_BUTTON = new RegExp(
  `(<div\\b[^<>]*>\\s*<a\\b[^<>]*\\bhref=")${ANSWER_URL_PLACEHOLDER.replace(/\./g, '\\.')}("[^<>]*>${ANSWER_LINK_LABEL}</a>\\s*</div>)`, 'g');

/** The body with the buttons of its Anmeldung blocks leading to `standIn`. The placeholder in any other place stays. */
export function ownAnswerLinks(body: string, standIn: string): string {
  return body.replace(OWN_ANSWER_BUTTON, (_button, before: string, after: string) => before + standIn + after);
}

/** What our blocks write into their links. Anything else (`ping`, say) could tell another host where the link leads. */
const OWN_LINK_ATTRIBUTES = new Set(['href', 'target', 'style']);
/** Elements that hold content no check sees or change others. No mail needs them. */
const REFUSED_ELEMENTS = new Set([
  'iframe', 'noembed', 'noframes', 'xmp', 'plaintext', 'frameset', 'object', 'embed',
  'set', 'animate', 'animatetransform', 'animatemotion',
]);
/** An address that runs as a program. */
const ACTIVE_ADDRESS = /^(?:javascript|vbscript|data:text\/html)/i;
/** Elements whose content the parser reads as plain text; inside a drawing or a select a browser reads it as html. */
const PLAIN_TEXT = new Set(['script', 'style', 'textarea', 'title']);
const READS_PLAIN_TEXT_AS_HTML = new Set(['svg', 'math', 'select']);

/** Attributes as every parser reads them: a name, then a quoted value, a value without quotes, or none. */
const ATTRIBUTES = String.raw`(?:(?:[ \t\r\n\f]+|(?<=["']))[^\s"'<>/=]+(?:[ \t\r\n\f]*=[ \t\r\n\f]*(?:"[^"]*"|'[^']*'|[^\s"'<>=\x60]+))?)*[ \t\r\n\f]*`;
/**
 * One piece of html that every parser reads alike. Only html made of nothing but these is safe to place a link in: a
 * list of what parsers read differently would never be complete.
 */
const WELL_FORMED = new RegExp([
  String.raw`[^<]+`,
  String.raw`<(?![a-z/!?])`,
  // an element with plain text in it, which holds no end tag but its own
  String.raw`<(script|style|textarea|title)(?=[ \t\r\n\f>])${ATTRIBUTES}>(?:(?!</)[^])*</\1[ \t\r\n\f]*>`,
  String.raw`<(?!(?:script|style|textarea|title)[\s/>])[a-z][a-z0-9:_-]*(?=[\s/>])${ATTRIBUTES}/?>`,
  String.raw`</[a-z][a-z0-9:_-]*[ \t\r\n\f]*>`,
  String.raw`<!--(?!-?>)(?:(?!--!?>)[^])*-->`,
  String.raw`<!doctype[ \t\r\n\f][^<>]*>`,
  String.raw`<!\[(?:if [^\]<>]*|endif)\]>`,
  String.raw`<\?xml[^<>]*>`,
].join('|'), 'iy');
/** Characters that have no place in html; the parser takes some of them for a `<`. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\x00-\x08\x0b\x0e-\x1f]/;

/** Whether the html, from start to end, is made of well-formed pieces only. */
function isWellFormed(html: string): boolean {
  if (CONTROL_CHARACTER.test(html)) return false;
  WELL_FORMED.lastIndex = 0;
  let at = 0;
  while (at < html.length) {
    if (!WELL_FORMED.test(html)) return false;
    at = WELL_FORMED.lastIndex;
  }
  return true;
}

/** What Outlook reads as html inside a comment. */
const OUTLOOK_CONDITION = /^(\[if [^\]<>]*\]>)([\s\S]*)<!\[endif\]\s*$/i;
/** The comments around html that Outlook skips: `<!--[if !mso]><!-->` and `<!--<![endif]-->`. */
const OUTLOOK_SKIP = /^(?:\[if [^\]<>]*\]>\s*(?:<!(?:--)?\s*)?|\s*<!\[endif\]\s*)$/i;
/** Any trace of a condition. Outlook looks for the end of one everywhere, even inside a tag or another comment. */
const CONDITION_MARK = /\[\s*(?:if|endif)\b/i;

/** Font services a layout may load a style sheet from. Any other style sheet could read the links, unseen by us. */
const FONT_SHEET = /^https:\/\/(?:fonts\.googleapis\.com|fonts\.gstatic\.com|fonts\.bunny\.net|use\.typekit\.net)\//i;
/** Selectors on a link address that tell nothing about it: that there is one, or its scheme (`tel`, `mailto`). */
const HARMLESS_HREF_SELECTOR = /\[\s*href\s*(?:\^=\s*(["']?)[a-z]*:?\1\s*)?\]/gi;

/**
 * Whether style rules could tell another host what a link holds: `a[href*="ab"]` can load an image, or show one, only
 * when the address has these characters.
 */
function readsLinks(css: string): boolean {
  const plain = css.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|\s)?|([^\r\n\f]))/gi, (_escape, hex?: string, char?: string) => {
    const code = hex ? parseInt(hex, 16) : 0;
    return char ?? (code <= 0x10ffff ? String.fromCodePoint(code) : '');
  });
  if (/href/i.test(plain.replace(HARMLESS_HREF_SELECTOR, ''))) return true;
  return plain.split(/@import/i).slice(1).some((rule) => !FONT_SHEET.test(rule.replace(/^\s*(?:url\(\s*)?["']?/i, '')));
}

/**
 * The start of every `standIn` that is the complete `href` of a link as our blocks write it. `unsafe` is set for markup
 * that a browser may read differently from the parser, and for style rules that could pass the links on.
 */
function scanLinks(html: string, standIn: string): { found: number[]; unsafe: boolean } {
  const found: number[] = [];
  const opened = new Set<string>();
  let unsafe = !isWellFormed(html);
  let textStart = 0;
  // a program that runs scripts ends a noscript at the first `</noscript`, even inside an attribute or a comment
  const endsNoscript = (part: string): boolean => opened.has('noscript') && /<\/noscript/i.test(part);

  const parser = new Parser({
    onopentag: (name, attributes) => {
      const tag = html.slice(parser.startIndex, parser.endIndex + 1);
      if (REFUSED_ELEMENTS.has(name) || endsNoscript(tag) || tag.includes('<![')) unsafe = true;
      if (PLAIN_TEXT.has(name) && tag.endsWith('/>')) unsafe = true;
      if (name === 'script' && attributes['type']?.toLowerCase() !== 'application/ld+json') unsafe = true;
      if (Object.entries(attributes).some(([key, value]) => /^on/i.test(key) || ACTIVE_ADDRESS.test(value.replace(/[\p{Cc}\s]/gu, '')))) unsafe = true;
      if (name === 'link' && /stylesheet/i.test(attributes['rel'] ?? '') && !FONT_SHEET.test((attributes['href'] ?? '').trim())) unsafe = true;
      opened.add(name);
      textStart = parser.endIndex + 1;
      const at = tag.indexOf(standIn);
      if (at < 0 || name !== 'a' || attributes['href'] !== standIn) return;
      if (tag.indexOf(standIn, at + 1) >= 0 || Object.keys(attributes).some((key) => !OWN_LINK_ATTRIBUTES.has(key))) return;
      found.push(parser.startIndex + at);
    },
    onclosetag: (name) => {
      if (!PLAIN_TEXT.has(name)) return;
      const text = html.slice(textStart, Math.max(textStart, parser.startIndex));
      if (endsNoscript(text) || text.includes('<![') || (name === 'script' && text.includes('<'))) unsafe = true;
      if (/[<&]/.test(text) && [...READS_PLAIN_TEXT_AS_HTML].some((element) => opened.has(element))) unsafe = true;
      if (name === 'style' && readsLinks(text)) unsafe = true;
    },
    oncomment: (comment) => {
      if (endsNoscript(comment)) unsafe = true;
      const condition = OUTLOOK_CONDITION.exec(comment);
      if (!condition) {
        if (CONDITION_MARK.test(comment) && !OUTLOOK_SKIP.test(comment)) unsafe = true;
        return;
      }
      const start = parser.startIndex + '<!--'.length + condition[1].length;
      const inner = scanLinks(condition[2], standIn);
      if (inner.unsafe) unsafe = true;
      found.push(...inner.found.map((at) => start + at));
    },
  });
  parser.end(html);
  return { found, unsafe };
}

/**
 * The start of every `standIn` in the html, or undefined when one of them stands anywhere else than in a link of ours
 * (another attribute, a longer address, visible text, a comment), or when the html around them is not safe.
 */
function linkPositions(html: string, standIn: string): number[] | undefined {
  const { found, unsafe } = scanLinks(html, standIn);
  return !unsafe && found.length > 0 && found.length === html.split(standIn).length - 1 ? found : undefined;
}

/**
 * One person's mail out of the shared composition: the links of `block`, which lead to `standIn`, get the person's `url`
 * (escaped in html, raw in text). A layout is tenant-editable and the url is signed, so it goes nowhere else:
 * undefined when a half has no such link, or has `standIn` in any other place. In the text a link is
 * `<label> (<address>)`; the blank in the label keeps it apart from an address that stands before it.
 */
export function fillUrl(rendered: { html: string; text?: string }, block: PersonalBlock, standIn: string, url: string): { html: string; text?: string } | undefined {
  const positions = linkPositions(rendered.html, standIn);
  if (!positions) return undefined;
  let html = '';
  let from = 0;
  for (const at of positions) {
    html += rendered.html.slice(from, at) + escapeHtml(url);
    from = at + standIn.length;
  }
  html += rendered.html.slice(from);
  if (rendered.text === undefined) return { html };
  const parts = rendered.text.split(`${BLOCK_LABEL[block]} (${standIn})`);
  if (parts.length < 2 || parts.some((part) => part.includes(standIn))) return undefined;
  return { html, text: parts.join(`${BLOCK_LABEL[block]} (${url})`) };
}

/**
 * Why an event cannot be asked about at send time (undefined = fine): the tenant check, a personal event
 * (no calendar: only its organiser and invitees may see it, never a Versand list), then the answer rules.
 */
export function sendableEventRefusal(event: AnswerableEvent | undefined, tenantId: string, today: string): AnswerRefusal | undefined {
  if (!event?.tenants?.includes(tenantId)) return 'eventGone';
  if (!Array.isArray(event.calendars) || event.calendars.length === 0) return 'eventGone';
  return eventRefusalOf(event, today);
}

/** The sender's message for an event `sendMailing` refuses: names the event, so they know which to remove. */
export function refusedEventMessage(name: string | undefined): string {
  const label = (name ?? '').trim();
  return label
    ? `Der Anlass «${label}» kann nicht mehr beantwortet werden (nicht mehr vorhanden, abgesagt, geschlossen oder vorbei). Entferne ihn bitte aus dem Versand.`
    : 'Ein Anlass kann nicht mehr beantwortet werden (nicht mehr vorhanden, abgesagt, geschlossen oder vorbei). Entferne ihn bitte aus dem Versand.';
}

/** A non-PII code for a failed send: the error class and an HTTP status or error code when it carries one. */
export function sendErrorCode(error: unknown): string {
  const e = error as { name?: unknown; code?: unknown; status?: unknown; responseCode?: unknown } | undefined;
  const name = typeof e?.name === 'string' ? e.name : 'Error';
  const detail = [e?.status, e?.responseCode, e?.code].find((v) => typeof v === 'number' || typeof v === 'string');
  const mailtrap = error instanceof Error ? /^Mailtrap API error (\d{3})/.exec(error.message)?.[1] : undefined;
  return [name, detail ?? mailtrap].filter((v) => v !== undefined).join(' ').slice(0, 60);
}

/** Whether a body already holds the answer link itself (the Anmeldung blocks of a mail page): then no answer block is appended. */
export function hasInlineAnswer(body: string): boolean {
  return body.includes(ANSWER_URL_PLACEHOLDER);
}

/** The answer block that goes below `body`: none when the body holds the answer link itself, or there are no events. */
export function appendedAnswerHtml(body: string, url: string, events: AnswerEventLine[]): string {
  return hasInlineAnswer(body) || events.length === 0 ? '' : answerBlockHtml(url, events);
}

/** The link of an Anmeldung block as the renderer draws it (mail-block-templates.ts), after the sanitizer. */
const ANSWER_BUTTON = /<div\b[^>]*>\s*<a\b[^>]*\bhref="https:\/\/answer\.invalid\/__OKR_ANSWER_URL__"[^>]*>[\s\S]*?<\/a>\s*<\/div>/g;

/**
 * The body without the answer links of its Anmeldung blocks: for the copies that are nobody's own (web version, Mitteilung, a mail
 * without personal links). Fails closed: a placeholder that is left (markup the pattern does not know) throws, so it never goes out.
 */
export function withoutAnswerButtons(body: string): string {
  if (!hasInlineAnswer(body)) return body;
  const out = body.replace(ANSWER_BUTTON, '');
  if (hasInlineAnswer(out)) throw new Error('An answer link of an Anmeldung could not be taken out of the mail.');
  return out;
}
