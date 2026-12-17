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

export interface NewsItem {
  action: 'gemini-warning' | 'gemini-auto-block' | 'gemini-refused';
  /** Stable per piece of news and a valid document id: the claim row of the trigger. */
  id: string;
  payload: Record<string, number | string>;
  mail: WarningMail;
}

const idPart = (value: string | number): string => String(value).replace(/[^A-Za-z0-9]/g, '_');

/**
 * What is new in `after` compared to `before` (a warning claimed, a day Google refused), each with its mail and its
 * claim id. Anything else (one more call) gives none. If both thresholds are new in one step only the 100 % item
 * remains, since the 80 % text would promise a limit already reached. `pageUrl` is the absolute link to the page.
 */
export function newsItems(
  before: Partial<GeminiUsageDoc> | undefined,
  after: GeminiUsageDoc,
  control: Partial<GeminiControlDoc> | undefined,
  pageUrl: string,
): NewsItem[] {
  const fresh = freshWarnings(before, after);
  const costChf = usdToChf(after.costUsd, control);
  const items: NewsItem[] = [];

  const reached = fresh.find((w) => w.percent === 100);
  const warned = fresh.find((w) => w.percent === 80);
  if (reached) {
    items.push({
      action: 'gemini-auto-block',
      id: `gemini-auto-block-${after.month}-100-${idPart(reached.limitChf)}`,
      payload: { limitChf: reached.limitChf },
      mail: {
        subject: 'Gemini-Kosten: 100 % des Budgets erreicht, Gemini ist gesperrt',
        content: [
          `<p>Die Gemini-Kosten dieses Monats liegen bei ${chf(costChf)} und haben das Limit von ${chf(reached.limitChf)} erreicht. Gemini ist deshalb gesperrt.</p>`,
          '<p>Alle Funktionen laufen ohne Gemini weiter, mit einfacheren Ergebnissen. Auf der Seite kannst du das Budget ändern oder die Sperre aufheben.</p>',
          link(pageUrl),
        ].join('\n'),
      },
    });
  } else if (warned) {
    // the cost can jump past 80 % in one call: name what it is, rounded down, never below the 80 % that was crossed
    const percent = warned.limitChf > 0 ? Math.max(80, Math.floor((costChf / warned.limitChf) * 100)) : 80;
    items.push({
      action: 'gemini-warning',
      id: `gemini-warning-${after.month}-80-${idPart(warned.limitChf)}`,
      payload: { percent: 80, limitChf: warned.limitChf },
      mail: {
        subject: 'Gemini-Kosten: 80 % des Budgets erreicht',
        content: [
          `<p>Die Gemini-Kosten dieses Monats liegen bei ${chf(costChf)}. Das sind ${percent} % des Limits von ${chf(warned.limitChf)}.</p>`,
          '<p>Ab 100 % laufen die Funktionen ohne Gemini weiter. Auf der Seite kannst du das Budget bei Bedarf ändern.</p>',
          link(pageUrl),
        ].join('\n'),
      },
    });
  }

  const knownDays = before?.refusedDays ?? [];
  const newDays = (after.refusedDays ?? []).filter((day) => !knownDays.includes(day)).sort();
  if (newDays.length > 0) {
    const day = newDays[newDays.length - 1];
    items.push({
      action: 'gemini-refused',
      id: `gemini-refused-${idPart(day)}`,
      payload: { day },
      mail: {
        subject: 'Google hat Gemini-Anfragen abgelehnt',
        content: [
          '<p>Google hat heute mindestens eine Gemini-Anfrage abgelehnt. Das kann bedeuten, dass das Guthaben oder das Tageskontingent aufgebraucht ist, es kann aber auch nur eine kurze Überlastung gewesen sein.</p>',
          '<p>Solange Google ablehnt, laufen die Funktionen ohne Gemini weiter, mit einfacheren Ergebnissen. Schau am besten in deinem Google-Konto nach.</p>',
          link(pageUrl),
        ].join('\n'),
      },
    });
  }
  return items;
}

export function newMails(
  before: Partial<GeminiUsageDoc> | undefined,
  after: GeminiUsageDoc,
  control: Partial<GeminiControlDoc> | undefined,
  pageUrl: string,
): WarningMail[] {
  return newsItems(before, after, control, pageUrl).map((item) => item.mail);
}
