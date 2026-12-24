import { allTermsMatch } from './type.util';

/** The languages spoken in Switzerland are recognised in their Swiss form; any other language as it is. */
export function speechLocale(lang: string | null | undefined): string {
  const base = (lang || 'de').split('-')[0].toLowerCase();
  return ['de', 'fr', 'it'].includes(base) ? `${base}-CH` : lang as string;
}

/** A recognised phrase as a search term: without the full stop or question mark the browser puts at its end. */
export function toSpokenTerm(text: string | null | undefined): string {
  return (text ?? '').trim().replace(/[.,;:!?\s]+$/u, '');
}

/** lower case, without accents, every punctuation mark a space */
function normalizeSpoken(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Like allTermsMatch, for a spoken term: how a name is written cannot be heard, so accents, hyphens and
 * word breaks do not count ('seventy five' finds 'Seventy-Five', 'sturm wind' finds 'Sturmwind').
 */
export function spokenMatches(nameProperty: string, searchTerm: string | null | undefined): boolean {
  const term = normalizeSpoken(searchTerm ?? '');
  if (!term) return true;
  const name = normalizeSpoken(nameProperty ?? '');
  return allTermsMatch(name, term) || name.replace(/ /g, '').includes(term.replace(/ /g, ''));
}
