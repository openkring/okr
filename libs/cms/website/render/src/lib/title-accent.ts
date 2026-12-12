const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const ACCENT = /\*\*([^*]+?)\*\*/g;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/** Hero title line to HTML: escapes, then `**x**` becomes `<span class="accent">x</span>`. */
export function titleAccentHtml(line: string): string {
  return escapeHtml(line).replace(ACCENT, '<span class="accent">$1</span>');
}

/** Hero title line as plain text: the `**` markers removed, the text unchanged. */
export function stripTitleAccent(line: string): string {
  return line.replace(ACCENT, '$1');
}
