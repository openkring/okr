import { JOURNAL_GUEST_TAG } from '@okr/shared-constants';

/** What the person picker's custom row stands for: a typed name (default) or an email to invite (spec 1.232 §5.7). */
export type PersonCustomAs = 'name' | 'email';

/**
 * Whether the person picker may offer its custom row for the typed term (ruling R4). As a name: at least
 * `minLength` characters once the whitespace is normalised. As an email: the term has the shape of one address
 * (one `@`, a dot in the domain, no whitespace — the same loose rule as the server); a plain name is not offered.
 */
export function customEntryAllowed(term: string, customAs: PersonCustomAs, minLength: number): boolean {
  const normalised = (term ?? '').trim().replace(/\s+/g, ' ');
  if (customAs === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalised);
  return normalised.length >= minLength;
}

/** Whether a person's comma-separated `tags` mark it as a travel-journal guest created by email (`JOURNAL_GUEST_TAG`). */
export function isJournalGuestPerson(tags: string | undefined | null): boolean {
  return typeof tags === 'string' && tags.split(',').some((t) => t.trim() === JOURNAL_GUEST_TAG);
}
