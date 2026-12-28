import { allTermsMatch, nameMatches } from './type.util';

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

/**
 * The items whose name contains the term as it is written; only when there are none, those that sound like it.
 * For a search field that is also filled by the keyboard's microphone ('Seventy five.' for 'Seventy-Five').
 */
export function filterByName<T>(items: T[], nameOf: (item: T) => string, searchTerm: string | null | undefined): T[] {
  const written = items.filter((item) => nameMatches(nameOf(item), searchTerm));
  return written.length > 0 ? written : items.filter((item) => spokenMatches(nameOf(item), searchTerm));
}
