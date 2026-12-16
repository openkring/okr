import { classifyStoreDate } from '@okr/shared-util-core';

/** Beginnings of the month names in de, fr, it, en and es, without accents; the longer ones that share a beginning come first. */
const MONTHS: [RegExp, number][] = [
  [/^(jan|gen|ene)/, 1], [/^(feb|fev)/, 2], [/^(mar|mae)/, 3], [/^(apr|avr|abr)/, 4], [/^(mai|may|mag)/, 5], [/^(juin|jun|giu)/, 6],
  [/^(juil|jul|lug)/, 7], [/^(aug|aou|ago)/, 8], [/^(sep|set)/, 9], [/^(okt|oct|ott)/, 10], [/^nov/, 11], [/^(dez|dec|dic)/, 12],
];
const monthOf = (word: string): number => MONTHS.find(([start]) => start.test(word))?.[1] ?? 0;

/**
 * Every complete date a page writes out, as StoreDates. `text` is lower case without accents. A date of the model counts
 * only when it is among these: a year that merely occurs somewhere on the page proves nothing about day and month.
 */
export function collectDates(text: string): Set<string> {
  const dates = new Set<string>();
  const add = (year: string, month: number | string, day: string): void => {
    const date = `${year}${String(month).padStart(2, '0')}${day.padStart(2, '0')}`;
    if (classifyStoreDate(date) === 'full') dates.add(date);
  };
  for (const [, y, m, d] of text.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) add(y, m, d);
  for (const [, d, m, y] of text.matchAll(/(?<!\d)(\d{1,2})\. ?(\d{1,2})\. ?(\d{4})(?!\d)/g)) add(y, m, d);
  // 03/04/1980 is read day first in Europe and month first in the USA; the page does not say which
  for (const [, a, b, y] of text.matchAll(/(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?!\d)/g)) { add(y, b, a); add(y, a, b); }
  for (const [, d, month, y] of text.matchAll(/(?<!\d)(\d{1,2})(?:\.|er|st|nd|rd|th|º|°)? ?(?:de |of )?([a-z]{3,10})\.?,? (?:de |del )?(\d{4})(?!\d)/g)) add(y, monthOf(month), d);
  for (const [, month, d, y] of text.matchAll(/([a-z]{3,10})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})(?!\d)/g)) add(y, monthOf(month), d);
  return dates;
}
