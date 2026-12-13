// apps/functions/src/calendar/mail.ts
//
// HTML for the calendar notification emails and the answer pages (spec 1.73 §2–§5).
// Pure string builders: every piece of user text goes through escapeHtml, the rest is fixed
// copy. Inline styles only — mail clients drop <style> blocks (the Versand answer page, a web
// page, is the one exception: its buttons need a hover state).
//
// Every mail and every answer page opens with the same tenant banner (a light tint of the brand colour + logo), so
// the landing page visibly belongs to the mail that led there. The banner is a table with
// `bgcolor` because Outlook renders through Word, which ignores a <div> background.

import { convertDateFormatToString, DateFormat } from '@okr/shared-util-core';

import { brandColorOf, DEFAULT_BRAND_COLOR, textColorOn, tintOf } from '../_shared/brand-color';
import { AnswerRefusal, REFUSAL_TEXT } from './refusal';

// the colour rules moved to _shared/brand-color; re-exported so the importers of this file stay as they are
export { brandColorOf, DEFAULT_BRAND_COLOR, textColorOn, tintOf };

/** The tenant's look: app-config `appName`, `brandColor` and the raster logo beside `logoUrl`. */
export interface Brand {
  appName: string;
  /** '#rrggbb'; anything else falls back to DEFAULT_BRAND_COLOR (it lands in a style attribute). */
  brandColor?: string;
  /** Absolute raster URL; '' = banner without logo. */
  logoUrl?: string;
  /**
   * A whole page frame with PAGE_CONTENT_SLOT where the body goes (the tenant's standard email layout,
   * rendered server-side). Set, it replaces the banner and page shell; a frame without the slot is ignored.
   */
  frame?: string;
}

/** Where a page body goes in `Brand.frame`. An HTML comment, so a frame rendered without a body shows nothing. */
export const PAGE_CONTENT_SLOT = '<!--okr-page-content-->';

export interface EventSummary extends Brand {
  eventName: string;
  when: string;
  location: string;
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string | undefined): string {
  return (text ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** Escaped, with line breaks kept. */
function paragraphText(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br>');
}

export function eventWhen(startDate: string | undefined, startTime: string | undefined): string {
  if (!startDate) return '';
  const date = convertDateFormatToString(startDate, DateFormat.StoreDate, DateFormat.ViewDate, false);
  return startTime ? `${date}, ${startTime}` : date;
}

const BUTTON = 'display:inline-block;padding:10px 18px;margin:4px 8px 4px 0;border-radius:6px;text-decoration:none;font-weight:600;';
export const SECONDARY = `${BUTTON}background:#eef1f5;color:#1f2328;`;

export function primaryStyle(brand: Brand): string {
  const color = brandColorOf(brand.brandColor);
  return `${BUTTON}background:${color};color:${textColorOn(color)};`;
}

export function button(href: string, label: string, style: string): string {
  return `<a href="${escapeHtml(href)}" style="${style}">${escapeHtml(label)}</a>`;
}

function eventBlock(p: EventSummary): string {
  const rows = [
    `<strong>${escapeHtml(p.eventName)}</strong>`,
    p.when ? escapeHtml(p.when) : '',
    p.location ? escapeHtml(p.location) : '',
  ].filter(Boolean).join('<br>');
  return `<p style="margin:16px 0;padding:12px 16px;background:#f6f8fa;border-radius:6px;">${rows}</p>`;
}

/** The banner's share of the brand colour: a light tint, so a logo in the brand colour stays visible on it. */
export const BANNER_TINT = 0.2;

function banner(brand: Brand): string {
  const color = tintOf(brandColorOf(brand.brandColor), BANNER_TINT);
  const logo = brand.logoUrl
    ? `<img src="${escapeHtml(brand.logoUrl)}" width="48" height="48" alt="" style="display:inline-block;vertical-align:middle;width:48px;height:48px;border:0;border-radius:8px;margin-right:12px;padding:4px;background:#ffffff;">`
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${color}" style="background:${color};border-radius:8px;margin:0 0 24px;">`
    + `<tr><td style="padding:16px 20px;">${logo}`
    + `<span style="vertical-align:middle;font-size:18px;font-weight:600;color:${textColorOn(color)};">${escapeHtml(brand.appName)}</span>`
    + `</td></tr></table>`;
}

/** The page shell (tenant frame or banner) around `body`; shared with the course answer page (1.152). */
export function layout(brand: Brand, body: string): string {
  // slice, not replace: a body with '$&' must not be read as a replacement pattern
  const slot = brand.frame?.indexOf(PAGE_CONTENT_SLOT) ?? -1;
  if (brand.frame && slot >= 0) return brand.frame.slice(0, slot) + body + brand.frame.slice(slot + PAGE_CONTENT_SLOT.length);
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(brand.appName)}</title></head>`
    + `<body style="margin:0;padding:24px 16px;background:#ffffff;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2328;line-height:1.5;">`
    + `<div style="max-width:560px;margin:0 auto;">`
    + banner(brand)
    + body
    + `</div></body></html>`;
}

/**
 * «Antworten» leads to the answer page (a mail link cannot answer by itself: scanners open every
 * link, see answer.ts); «In den Kalender» serves the event's .ics, for clients that hide the attachment.
 */
export function invitationEmail(p: EventSummary & { inviterName: string; note: string; respondUrl: string; calendarUrl: string; isOnlineMeeting: boolean }): { subject: string; html: string } {
  const subject = p.when ? `Einladung: ${p.eventName}, ${p.when}` : `Einladung: ${p.eventName}`;
  const note = p.note.trim() ? `<p>${paragraphText(p.note.trim())}</p>` : '';
  const online = p.isOnlineMeeting
    ? '<p>Das Treffen findet online statt. Über den Knopf unten kommst du zur Teilnahme und ab 15 Minuten vor Beginn in den Video-Raum.</p>'
    : '';
  const html = layout(p,
    `<p>${escapeHtml(p.inviterName)} lädt dich ein:</p>`
    + eventBlock(p)
    + online
    + note
    + `<p>Nimmst du teil?</p>`
    + `<p>${button(p.respondUrl, 'Antworten', primaryStyle(p))}${button(p.calendarUrl, 'In den Kalender', SECONDARY)}</p>`);
  return { subject, html };
}

/** To the organisers, when somebody answers an invitation (`calevent.notifyOnAnswer`). */
export function invitationAnswerEmail(p: EventSummary & { inviteeName: string; answer: 'accepted' | 'declined'; eventUrl: string }): { subject: string; html: string } {
  const verb = p.answer === 'accepted' ? 'zugesagt' : 'abgesagt';
  const subject = `${p.inviteeName} hat für ${p.eventName} ${verb}`;
  const html = layout(p,
    `<p>${escapeHtml(p.inviteeName)} hat ${verb}.</p>`
    + eventBlock(p)
    + `<p>${button(p.eventUrl, 'Anlass öffnen', primaryStyle(p))}</p>`);
  return { subject, html };
}

/**
 * Spec 1.226: to a person who has just become organiser, with the editor's own text (editable in the app),
 * or the daily reminder before their date. The text is user input: escaped, line breaks kept.
 */
export function organiserEmail(p: EventSummary & { subject: string; message: string; eventUrl: string }): { subject: string; html: string } {
  const html = layout(p,
    `<p>${paragraphText(p.message)}</p>`
    + eventBlock(p)
    + (p.eventUrl ? `<p>${button(p.eventUrl, 'Anlass öffnen', primaryStyle(p))}</p>` : ''));
  return { subject: p.subject, html };
}

type CommentMail = EventSummary & { authorName: string; comment: string; eventUrl: string };

/**
 * The comment mail WITHOUT a frame: subject plus the content block. The caller sets it into the
 * tenant layout the Versand chose, or the standard one (spec 1.147 §5.1, `renderEmail`).
 */
export function commentEmailContent(p: CommentMail): { subject: string; content: string } {
  return {
    subject: `${p.authorName} hat ${p.eventName} kommentiert`,
    content: `<p>${escapeHtml(p.authorName)} hat einen Kommentar geschrieben:</p>`
      + `<p style="margin:16px 0;padding:12px 16px;border-left:3px solid #d0d7de;">${paragraphText(p.comment)}</p>`
      + eventBlock(p)
      + `<p>${button(p.eventUrl, 'Anlass öffnen', primaryStyle(p))}</p>`,
  };
}

/** The comment mail in the built-in banner frame — the fallback when no tenant layout is usable. */
export function commentEmail(p: CommentMail): { subject: string; html: string } {
  const { subject, content } = commentEmailContent(p);
  return { subject, html: layout(p, content) };
}

const CHAT_TIME = new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** The digest of a chat (spec 1.139 §5). One-way: the button leads to the chat, replies go nowhere. */
export function chatDigestEmail(p: Brand & {
  chatName: string; chatUrl: string; more: number; messages: { senderName: string; ts: number; text: string }[];
}): { subject: string; html: string } {
  const subject = `Neue Nachrichten in ${p.chatName}`;
  const lines = p.messages.map((m) =>
    `<p style="margin:12px 0;padding:0 0 0 12px;border-left:3px solid #d0d7de;">`
    + `<strong>${escapeHtml(m.senderName)}</strong> <span style="color:#57606a;">${escapeHtml(CHAT_TIME.format(m.ts))}</span><br>`
    + `${paragraphText(m.text)}</p>`).join('');
  const more = p.more > 0 ? `<p style="color:#57606a;">… und ${p.more} weitere</p>` : '';
  const html = layout(p,
    `<p>Neue Nachrichten in <strong>${escapeHtml(p.chatName)}</strong>:</p>`
    + more + lines
    + `<p>${button(p.chatUrl, 'Im Chat öffnen', primaryStyle(p))}</p>`
    + `<p style="color:#57606a;font-size:13px;">Antworten auf diese E-Mail kommen nicht im Chat an. Ob du Neuigkeiten per E-Mail erhältst, stellst du in deinem Profil ein.</p>`);
  return { subject, html };
}

const CURRENT_ANSWER: Record<string, string> = {
  accepted: 'Du hast bereits zugesagt. Du kannst deine Antwort hier ändern.',
  declined: 'Du hast bereits abgesagt. Du kannst deine Antwort hier ändern.',
};

/** What the answer page says about an online meeting's video room (spec 1.191 §7); none for any other event. */
export type MeetingBlock = { kind: 'before'; opensAt: string } | { kind: 'open'; joinUrl: string } | { kind: 'over' };

/** «Der Video-Raum öffnet am 01.12.2026 um 18:45.» — `opensAt` is a StoreDateTime, Zurich wall clock. */
export function meetingOpensText(opensAt: string): string {
  const date = convertDateFormatToString(opensAt, DateFormat.StoreDateTime, DateFormat.ViewDate, false);
  const time = convertDateFormatToString(opensAt, DateFormat.StoreDateTime, DateFormat.Time, false);
  return `Der Video-Raum öffnet am ${date} um ${time}.`;
}

export const MEETING_OVER_TEXT = 'Das Treffen ist vorbei.';

function meetingBlock(p: Brand & { meeting?: MeetingBlock; calendarUrl?: string }): string {
  const m = p.meeting;
  if (!m) return '';
  if (m.kind === 'open') return `<p>${button(m.joinUrl, 'Beitreten', primaryStyle(p))}</p>`;
  if (m.kind === 'over') return `<p>${escapeHtml(MEETING_OVER_TEXT)}</p>`;
  const calendar = p.calendarUrl ? `<p>${button(p.calendarUrl, 'In den Kalender', SECONDARY)}</p>` : '';
  return `<p>${escapeHtml(meetingOpensText(m.opensAt))} Öffne diesen Link zu dieser Zeit nochmals.</p>${calendar}`;
}

/**
 * The answer page behind «Antworten». One form, one submit button per allowed answer — the
 * pressed button's name/value carries the answer. `answers` is both for a current link, only the
 * signed one for a legacy link. An online meeting adds its block above the form (spec 1.191 §7); an
 * invitation that can no longer be answered but can still be joined comes with `answers: []` and
 * `answerNote` (the refusal text) instead of the form.
 */
export function answerPage(p: EventSummary & {
  answers: ('accept' | 'decline')[]; state?: string; postUrl: string; invitationKey: string; signature: string;
  meeting?: MeetingBlock; answerNote?: string; calendarUrl?: string;
}): string {
  const canAnswer = p.answers.length > 0;
  const current = canAnswer && p.state ? CURRENT_ANSWER[p.state] : undefined;
  const submit = (answer: 'accept' | 'decline', label: string, style: string): string =>
    p.answers.includes(answer)
      ? `<button type="submit" name="a" value="${answer}" style="${style}border:0;cursor:pointer;font-size:16px;font-family:inherit;">${label}</button>`
      : '';
  const form = canAnswer
    ? `<form method="post" action="${escapeHtml(p.postUrl)}">`
      + `<input type="hidden" name="i" value="${escapeHtml(p.invitationKey)}">`
      + `<input type="hidden" name="s" value="${escapeHtml(p.signature)}">`
      + submit('accept', 'Ich nehme teil', primaryStyle(p))
      + submit('decline', 'Ich nehme nicht teil', SECONDARY)
      + `</form>`
    : '';
  return layout(p,
    `<h1 style="font-size:20px;margin:0 0 8px;">${canAnswer ? 'Nimmst du teil?' : 'Deine Einladung'}</h1>`
    + eventBlock(p)
    + meetingBlock(p)
    + (p.answerNote ? `<p style="color:#57606a;">${escapeHtml(p.answerNote)}</p>` : '')
    + (current ? `<p style="color:#57606a;">${current}</p>` : '')
    + form);
}

const MAILING_STATE: Record<'accepted' | 'waiting' | 'declined' | 'open', string> = {
  accepted: 'angemeldet',
  waiting: 'auf der Warteliste',
  declined: 'abgemeldet',
  open: 'noch offen',
};

export interface MailingAnswerEvent {
  caleventKey: string;
  name: string;
  when: string;
  location: string;
  state: 'accepted' | 'waiting' | 'declined' | 'open';
  /** The comments the person already left on this event, oldest first (`when` already formatted). */
  comments?: { text: string; when: string }[];
  refusal?: AnswerRefusal;
}

/** How long a comment from the answer page may be; the endpoint cuts a longer one. */
export const MAILING_COMMENT_MAX = 500;

/**
 * The answer buttons' look. A web page, not a mail, so a <style> block works (ANSWER_PAGE_CSP allows
 * inline styles) and the buttons get a hover state: grey until hovered (brand tint) or chosen (brand colour).
 */
function mailingAnswerStyle(brand: Brand): string {
  const color = brandColorOf(brand.brandColor);
  return '<style>'
    + '.okr-answer-btn{display:inline-block;padding:10px 18px;margin:4px 8px 4px 0;border-radius:6px;font-weight:600;font-size:16px;font-family:inherit;cursor:pointer;'
    + 'background:#d0d7de;color:#1f2328;border:1px solid #8c959f;}'
    + `.okr-answer-btn:hover,.okr-answer-btn:focus-visible{background:${tintOf(color, 0.25)};border-color:${color};color:#1f2328;}`
    + `.okr-answer-btn.is-chosen{background:${color};border-color:${color};color:${textColorOn(color)};}`
    // the comment box, drawn like the app's comment composer: rounded box, text on top, round send button below right
    + '.okr-composer{margin:12px 0 0;border:1px solid #d0d7de;border-radius:14px;background:#fff;padding:8px 8px 8px 12px;}'
    + `.okr-composer:focus-within{border-color:${color};box-shadow:0 0 0 3px ${tintOf(color, 0.2)};}`
    + '.okr-composer textarea{display:block;width:100%;box-sizing:border-box;border:0;outline:0;padding:4px 0;font-size:16px;line-height:1.4;font-family:inherit;resize:none;background:transparent;}'
    + '.okr-composer-row{display:flex;justify-content:flex-end;}'
    + `.okr-send{width:44px;height:44px;border-radius:50%;border:0;padding:0;cursor:pointer;background:${color};color:${textColorOn(color)};display:flex;align-items:center;justify-content:center;}`
    + '.okr-composer:has(textarea:placeholder-shown) .okr-send{opacity:0.45;}'
    + '.okr-own-comment{margin:10px 0 0;padding:8px 12px;background:#fff;border:1px solid #d0d7de;border-radius:10px;}'
    + '.okr-own-comment small{display:block;color:#57606a;}'
    + '</style>';
}

/** The send icon of the app's comment composer (a paper plane), inline: the page loads no images but the logo. */
const SEND_ICON = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M3 4l18 8-18 8 3-8-3-8z"/><path d="M6 12h15"/></svg>';

/**
 * The answer page behind a Versand's personal link: one block per event with two forms. The answer
 * form has one submit button per answer (the pressed button's `a` is the answer, `e` the event); the
 * button of the current answer is drawn in the brand colour. The comment form (`a=comment`, text in
 * `c`) writes a comment on the event, which the app shows in the event's comment list; the person's
 * earlier comments are listed above it. An event that can no longer be answered shows the refusal
 * title instead of both forms.
 */
export function mailingAnswerPage(p: Brand & { firstName: string; postUrl: string; mailingKey: string; personKey: string; signature: string; message?: string; events: MailingAnswerEvent[] }): string {
  const hidden = (event: MailingAnswerEvent): string =>
    `<input type="hidden" name="m" value="${escapeHtml(p.mailingKey)}">`
    + `<input type="hidden" name="p" value="${escapeHtml(p.personKey)}">`
    + `<input type="hidden" name="s" value="${escapeHtml(p.signature)}">`
    + `<input type="hidden" name="e" value="${escapeHtml(event.caleventKey)}">`;
  const submit = (answer: 'accept' | 'decline', label: string, chosen: boolean): string =>
    `<button type="submit" name="a" value="${answer}" class="okr-answer-btn${chosen ? ' is-chosen' : ''}"${chosen ? ' aria-pressed="true"' : ''}>${label}</button>`;
  const answerForm = (event: MailingAnswerEvent): string =>
    `<form method="post" action="${escapeHtml(p.postUrl)}" style="margin:8px 0 0;">${hidden(event)}`
    + submit('accept', 'Ich nehme teil', event.state === 'accepted' || event.state === 'waiting')
    + submit('decline', 'Ich nehme nicht teil', event.state === 'declined')
    + `</form>`;
  const ownComments = (event: MailingAnswerEvent): string => (event.comments ?? [])
    .map((c) => `<p class="okr-own-comment"><small>Dein Kommentar, ${escapeHtml(c.when)}</small>${paragraphText(c.text)}</p>`).join('');
  const commentForm = (event: MailingAnswerEvent): string =>
    `<form method="post" action="${escapeHtml(p.postUrl)}" class="okr-composer">${hidden(event)}`
    + `<textarea name="c" rows="2" required maxlength="${MAILING_COMMENT_MAX}" placeholder="Kommentar schreiben …" aria-label="Kommentar zu ${escapeHtml(event.name)}"></textarea>`
    + `<div class="okr-composer-row"><button type="submit" name="a" value="comment" class="okr-send" aria-label="Kommentar senden">${SEND_ICON}</button></div>`
    + `</form>`;
  const block = (event: MailingAnswerEvent): string => {
    const rows = [
      `<strong>${escapeHtml(event.name)}</strong>`,
      event.when ? escapeHtml(event.when) : '',
      event.location ? escapeHtml(event.location) : '',
    ].filter(Boolean).join('<br>');
    const actions = event.refusal
      ? `<p style="margin:8px 0 0;color:#57606a;">${escapeHtml(REFUSAL_TEXT[event.refusal].title)}</p>`
      : answerForm(event) + ownComments(event) + commentForm(event);
    return `<div style="margin:16px 0;padding:12px 16px;background:#f6f8fa;border-radius:6px;">${rows}`
      + `<br><span style="color:#57606a;">Dein Stand: ${MAILING_STATE[event.state]}</span>${actions}</div>`;
  };
  return layout(p,
    mailingAnswerStyle(p)
    + `<h1 style="font-size:20px;margin:0 0 8px;">Hallo ${escapeHtml(p.firstName)}, nimmst du teil?</h1>`
    + (p.message ? `<p>${paragraphText(p.message)}</p>` : '')
    + p.events.map(block).join(''));
}

export function answerResultPage(p: Brand & { title: string; message: string; eventUrl?: string }): string {
  const link = p.eventUrl ? `<p>${button(p.eventUrl, 'Anlass in der App öffnen', SECONDARY)}</p>` : '';
  return layout(p,
    `<h1 style="font-size:20px;margin:0 0 8px;">${escapeHtml(p.title)}</h1>`
    + `<p>${escapeHtml(p.message)}</p>`
    + link);
}
