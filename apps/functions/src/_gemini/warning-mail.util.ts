import { GeminiControlDoc, GeminiUsageDoc, GeminiWarning } from '@okr/shared-models';
import { usdToChf } from '@okr/shared-util-core';

export interface WarningMail {
  subject: string;
  /** Escaped HTML, the body for sendMarketplaceMail. */
  content: string;
}

const chf = (amount: number): string => `CHF ${amount.toFixed(2)}`;

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const link = (url: string): string => `<p><a href="${escapeAttr(url)}">Gemini-Kosten ansehen</a></p>`;

function sameWarning(a: GeminiWarning, b: GeminiWarning): boolean {
  return a.percent === b.percent && a.limitChf === b.limitChf;
}

function freshWarnings(before: Partial<GeminiUsageDoc> | undefined, after: GeminiUsageDoc): GeminiWarning[] {
  const known = before?.warnings ?? [];
  return (after.warnings ?? []).filter((w) => !known.some((k) => sameWarning(k, w)));
}

function hasFreshRefusal(before: Partial<GeminiUsageDoc> | undefined, after: GeminiUsageDoc): boolean {
  const knownDays = before?.refusedDays ?? [];
  return (after.refusedDays ?? []).some((day) => !knownDays.includes(day));
}

/** Cheap check for the trigger: false for every ordinary call, so it ends without reading anything. */
export function hasNews(before: Partial<GeminiUsageDoc> | undefined, after: GeminiUsageDoc): boolean {
  return freshWarnings(before, after).length > 0 || hasFreshRefusal(before, after);
}

/** True when `after` carries a 100 % warning that `before` did not. */
export function hasNewLimitReached(before: Partial<GeminiUsageDoc> | undefined, after: GeminiUsageDoc): boolean {
  return freshWarnings(before, after).some((w) => w.percent === 100);
}

/**
 * The mails for what is new in `after` compared to `before`: a warning claimed, a day Google refused. Anything else
 * (one more call) gives none. If both thresholds are new in one step only the 100 % mail goes out, since the 80 % one
 * would promise a limit that is already reached. `pageUrl` is the absolute link to the Gemini page.
 */
export function newMails(
  before: Partial<GeminiUsageDoc> | undefined,
  after: GeminiUsageDoc,
  control: Partial<GeminiControlDoc> | undefined,
  pageUrl: string,
): WarningMail[] {
  const fresh = freshWarnings(before, after);
  const costChf = usdToChf(after.costUsd, control);
  const mails: WarningMail[] = [];

  const reached = fresh.find((w) => w.percent === 100);
  const warned = fresh.find((w) => w.percent === 80);
  if (reached) {
    mails.push({
      subject: 'Gemini-Kosten: 100 % des Budgets erreicht, Gemini ist gesperrt',
      content: [
        `<p>Die Gemini-Kosten dieses Monats liegen bei ${chf(costChf)} und haben das Limit von ${chf(reached.limitChf)} erreicht. Gemini ist deshalb gesperrt.</p>`,
        '<p>Alle Funktionen laufen ohne Gemini weiter, mit einfacheren Ergebnissen. Auf der Seite kannst du das Budget ändern oder die Sperre aufheben.</p>',
        link(pageUrl),
      ].join('\n'),
    });
  } else if (warned) {
    mails.push({
      subject: 'Gemini-Kosten: 80 % des Budgets erreicht',
      content: [
        `<p>Die Gemini-Kosten dieses Monats liegen bei ${chf(costChf)}. Das sind 80 % des Limits von ${chf(warned.limitChf)}.</p>`,
        '<p>Ab 100 % laufen die Funktionen ohne Gemini weiter. Auf der Seite kannst du das Budget bei Bedarf ändern.</p>',
        link(pageUrl),
      ].join('\n'),
    });
  }

  if (hasFreshRefusal(before, after)) {
    mails.push({
      subject: 'Google lehnt die Gemini-Anfragen ab',
      content: [
        '<p>Google hat die Gemini-Anfragen von heute abgelehnt, weil das Guthaben oder das Kontingent aufgebraucht ist.</p>',
        '<p>Alle Funktionen laufen ohne Gemini weiter, mit einfacheren Ergebnissen. Schau am besten in deinem Google-Konto nach, bis wann das Guthaben wieder reicht.</p>',
        link(pageUrl),
      ].join('\n'),
    });
  }
  return mails;
}
