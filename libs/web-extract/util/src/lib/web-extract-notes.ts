/** The line that marks what a website contributed to the notes; a later run finds its own block by the URL in it. */
function isHeaderOf(line: string, url: string): boolean {
  return line.startsWith(`Quelle: ${url}, `);
}

/**
 * Adds the summary of a website to the notes (spec 1.230 §7). The block is exactly two lines, header and summary, so a
 * later run of the same URL replaces it without touching anything written around it.
 */
export function upsertSourceBlock(notes: string, url: string, viewDate: string, summary: string): string {
  const text = summary.replace(/\s+/g, ' ').trim();
  if (!text) return notes;
  const block = [`Quelle: ${url}, ${viewDate}`, text];
  const lines = notes.split('\n');
  const at = lines.findIndex((line) => isHeaderOf(line, url));
  if (at < 0) return notes.trim() ? `${notes.trimEnd()}\n\n${block.join('\n')}` : block.join('\n');
  const hasText = (lines[at + 1] ?? '').trim().length > 0;
  return [...lines.slice(0, at), ...block, ...lines.slice(at + (hasText ? 2 : 1))].join('\n');
}

/** The notes already carry this very summary of this website. */
export function hasSourceBlock(notes: string, url: string, summary: string): boolean {
  const lines = notes.split('\n');
  const at = lines.findIndex((line) => isHeaderOf(line, url));
  return at >= 0 && lines[at + 1] === summary.replace(/\s+/g, ' ').trim();
}
