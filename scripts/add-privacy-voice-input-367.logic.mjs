/** Pure planning logic of add-privacy-voice-input-367.mjs (spec 3.67). */
export const SECTION_ID = 'privacy12dataProcessing';
const MARKER = '<strong>Spracheingabe.</strong>';

export const VOICE_PARAGRAPH =
  `<p>${MARKER} Wenn du im Logbuch oder im Übersetzer auf das Mikrofon tippst, wandelt die Spracherkennung deines Browsers ` +
  'das Gesprochene in Text um. Dabei kann die Tonaufnahme an den Anbieter des Browsers übermittelt und dort verarbeitet werden, ' +
  'bei Safari an Apple und bei Chrome an Google, auch ausserhalb der Schweiz. Wir selbst erhalten und speichern keine Tonaufnahme, ' +
  'sondern nur den erkannten Text. Im Logbuch dient er nur als Suchbegriff. Das Mikrofon wird erst aktiv, wenn du darauf tippst und ' +
  'deinem Browser den Zugriff erlaubst. Die Spracheingabe ist freiwillig, du kannst stattdessen immer tippen. Für die Verarbeitung ' +
  'durch Apple und Google gelten deren Datenschutzbestimmungen.</p>';

/** Appends the paragraph to the last text block; every other block and property stays as it is. */
export function planSection(doc) {
  if (!doc) return { action: 'warn', reason: 'section not found' };
  if (doc.isArchived) return { action: 'warn', reason: 'archived, not touched' };
  const blocks = doc.properties?.blocks ?? [];
  if (blocks.some((b) => b.html?.includes(MARKER))) return { action: 'skip', reason: 'paragraph is already there' };
  const at = blocks.findLastIndex((b) => b.type === 'text' && b.html);
  if (at < 0) return { action: 'warn', reason: 'no text block to extend' };
  return {
    action: 'update',
    reason: 'append the paragraph «Spracheingabe»',
    blocks: blocks.map((b, i) => (i === at ? { ...b, html: b.html + VOICE_PARAGRAPH } : b)),
  };
}

export function parseArgs(args) {
  const unknown = args.filter((a) => a !== '--apply');
  return unknown.length ? { error: `Unknown argument: ${unknown.join(' ')}` } : { apply: args.includes('--apply') };
}
