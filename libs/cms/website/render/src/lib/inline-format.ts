/**
 * Node-safe twin of `formatInline` (shared-util-core, inline-format.util.ts): render must not import the
 * util-core barrel (it pulls @angular/common, rxjs and vest). A parity spec keeps the two in step.
 */
const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const INLINE = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

function formatLine(line: string, safeUrl: (url: string) => string): string {
  let out = '';
  let last = 0;
  for (const m of line.matchAll(INLINE)) {
    out += escapeHtml(line.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      out += `<strong>${escapeHtml(m[1])}</strong>`;
    } else {
      const url = safeUrl(m[3]);
      out += url ? `<a href="${escapeHtml(url)}">${escapeHtml(m[2])}</a>` : escapeHtml(m[0]);
    }
  }
  return out + escapeHtml(line.slice(last));
}

/**
 * Renders the small inline format of tile text / facts (**bold**, [label](url), `- ` and `1. ` lists,
 * blank line = paragraph) to escaped HTML using only p, strong, a, ul, ol, li. `safeUrl` returns ''
 * for a rejected url, which then stays literal text.
 */
export function formatInline(text: string, safeUrl: (url: string) => string): string {
  const blocks = text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);
  return blocks
    .map((block) => {
      const lines = block.split('\n').map((l) => l.trim());
      if (lines.every((l) => l.startsWith('- '))) {
        return `<ul>${lines.map((l) => `<li>${formatLine(l.slice(2), safeUrl)}</li>`).join('')}</ul>`;
      }
      if (lines.every((l) => /^\d+\. /.test(l))) {
        return `<ol>${lines.map((l) => `<li>${formatLine(l.replace(/^\d+\. /, ''), safeUrl)}</li>`).join('')}</ol>`;
      }
      return `<p>${lines.map((l) => formatLine(l, safeUrl)).join('<br>')}</p>`;
    })
    .join('');
}
