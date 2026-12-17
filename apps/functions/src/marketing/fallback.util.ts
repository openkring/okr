// apps/functions/src/marketing/fallback.util.ts
//
// The marketing assistant without Gemini (spec 2026-12-16 §6.4): simple drafts made from the data itself. Pure.
// Nothing here claims more than the data says: no invented facts, no prices, no promises.

import { DateFormat, convertDateFormatToString } from '@okr/shared-util-core';

import type { SiteFacts } from '../web-extract/rule-answer.util';
import {
  enrichDraftFrom, escapeHtml, paragraphsToHtml, type EnrichDraft, type FollowUpDraft, type FollowUpKind, type NewsletterDraft,
  type NewsletterSource, type TimelineEntry,
} from './prompts';

const SUMMARY_ENTRIES = 5;
const ENTRY_TEXT_MAX = 500;
const BEGINNING_MAX = 300;
const SUBJECT_HINT_MAX = 200;
const NEUTRAL_SUBJECT = 'Neues von Kring';

/** The activity types of a timeline entry; a Map, so that a word like `constructor` is no kind. */
const KIND_NAMES = new Map([['call', 'Anruf'], ['mail', 'E-Mail'], ['demo', 'Demo'], ['note', 'Notiz'], ['system', 'System']]);

/** One line of text: every run of white space, line breaks included, becomes a space. */
function oneLine(text: string): string {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function viewDate(storeDateTime: string): string {
  try {
    return convertDateFormatToString(storeDateTime, DateFormat.StoreDateTime, DateFormat.ViewDate, false);
  } catch {
    return '';
  }
}

/** op `summarize`: the five latest entries (newest first, as delivered) with date and kind. */
export function timelineSummary(timeline: TimelineEntry[]): string {
  if (timeline.length === 0) return 'Es gibt noch keine Einträge.';
  const lines = timeline.slice(0, SUMMARY_ENTRIES).map((entry) => {
    const date = viewDate(entry.date);
    const kind = KIND_NAMES.get(entry.kind) ?? 'Eintrag';
    const text = oneLine(entry.text).slice(0, ENTRY_TEXT_MAX);
    return `${date ? `${date}, ` : ''}${kind}${text ? `: ${text}` : ''}`;
  });
  return ['Letzte Einträge:', ...lines].join('\n');
}

const FOLLOW_UP_TEXT: Record<FollowUpKind, { subject: string; paragraphs: string[] }> = {
  'after-demo': {
    subject: 'Danke für Ihr Interesse an Kring',
    paragraphs: [
      'Vielen Dank für die Zeit, die Sie sich für die Vorführung von Kring genommen haben.',
      'Wenn Sie Fragen haben, beantworten wir diese gerne. Melden Sie sich einfach bei uns.',
    ],
  },
  'after-call': {
    subject: 'Danke für das Gespräch',
    paragraphs: [
      'Vielen Dank für das Telefongespräch.',
      'Wenn noch etwas offen ist oder Sie Fragen zu Kring haben, melden Sie sich gerne bei uns.',
    ],
  },
  reminder: {
    subject: 'Kurze Nachfrage zu Kring',
    paragraphs: [
      'Wir melden uns kurz bei Ihnen, weil wir länger nichts voneinander gehört haben.',
      'Wenn Sie Fragen zu Kring haben, beantworten wir diese gerne.',
    ],
  },
};

/** op `draftFollowUp`: a fixed text per kind. The sender's hint is an instruction for the AI and does not belong in a mail. */
export function fixedFollowUp(kind: FollowUpKind, contactName: string): FollowUpDraft {
  const { subject, paragraphs } = FOLLOW_UP_TEXT[kind];
  const name = oneLine(contactName);
  const body = [name ? `Guten Tag ${name}` : 'Guten Tag', ...paragraphs, 'Freundliche Grüsse\nKring'];
  return { subject, body: paragraphsToHtml(body.join('\n\n')) };
}

/** op `enrichFromWebsite`: what the page states itself, with the checks of `parseEnrichResponse`. Segment and size stay empty. */
export function enrichFromFacts(facts: SiteFacts, url: string): EnrichDraft {
  return enrichDraftFrom({ name: facts.name, city: facts.city, email: facts.email, phone: facts.phone }, url);
}

/** The first 300 characters on one line, cut at the end of a word. */
function beginning(text: string): string {
  const flat = oneLine(text);
  if (flat.length <= BEGINNING_MAX) return flat;
  let cut = flat.slice(0, BEGINNING_MAX);
  if (!/\s/.test(flat.charAt(BEGINNING_MAX))) {
    const space = cut.lastIndexOf(' ');
    if (space > 0) cut = cut.slice(0, space);
  }
  return `${cut.trimEnd()} …`;
}

function articleHtml(source: NewsletterSource): string {
  const intro = paragraphsToHtml(beginning(source.text));
  // only a web address becomes a link: never a javascript: or relative one
  const link = /^https?:\/\//i.test(source.url) ? `<p><a href="${escapeHtml(source.url)}">Zum Artikel</a></p>` : '';
  return intro + link;
}

/** op `draftNewsletter`: one block per article; without articles the hint becomes the subject of an empty draft. */
export function articleBlocks(sources: NewsletterSource[], hint: string): NewsletterDraft {
  if (sources.length === 0) return { subject: oneLine(hint).slice(0, SUBJECT_HINT_MAX) || NEUTRAL_SUBJECT, blocks: [] };
  return {
    subject: (sources.length === 1 && oneLine(sources[0].title)) || NEUTRAL_SUBJECT,
    blocks: sources.map((source) => ({ title: source.title, html: articleHtml(source) })),
  };
}
