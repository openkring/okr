/**
 * Basic word filter for member-written text (chat messages, comments) — App Store guideline 1.2.
 * Deliberately small: only words that are abusive in any context, matched as whole words, so that
 * ordinary club talk is never held back. Everything else is handled by «Melden» and blocking.
 */
const BLOCKED_WORDS: ReadonlySet<string> = new Set([
  // de
  'arschloch', 'arschlöcher', 'wichser', 'hurensohn', 'hurensöhne', 'fotze', 'missgeburt', 'schlampe', 'nutte',
  'neger', 'kanake', 'schwuchtel',
  // en
  'fuck', 'fucking', 'fucker', 'motherfucker', 'asshole', 'cunt', 'nigger', 'nigga', 'faggot', 'whore', 'slut',
  // fr
  'connard', 'connasse', 'salope', 'enculé', 'pute',
  // it
  'stronzo', 'stronza', 'vaffanculo', 'troia', 'puttana',
  // es
  'gilipollas', 'hijoputa', 'maricón', 'puta',
]);

/** True when the text contains one of the blocked words as a whole word (case-insensitive). */
export function containsBlockedWord(text: string): boolean {
  return text.normalize('NFC').toLocaleLowerCase('de-CH')
    .split(/[^\p{L}]+/u)
    .some((word) => BLOCKED_WORDS.has(word));
}
