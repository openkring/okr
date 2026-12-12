/**
 * Node-safe twin of `formatInline` (shared-util-core, inline-format.util.ts): render must not import the
 * util-core barrel (it pulls @angular/common, rxjs and vest). A parity spec keeps the two in step.
 */
const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

function formatLine(line: string, safeUrl: (url: string) => string): string {
  let out = '';
  let last = 0;
  for (const m of line.matchAll(INLINE)) {
    out += escapeHtml(line.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      out += `<code>${escapeHtml(m[1])}</code>`;
    } else if (m[2] !== undefined) {
      out += `<strong>${escapeHtml(m[2])}</strong>`;
    } else {
      const url = safeUrl(m[4]);
      out += url ? `<a href="${escapeHtml(url)}">${escapeHtml(m[3])}</a>` : escapeHtml(m[0]);
    }
  }
  return out + escapeHtml(line.slice(last));
}

/**
 * Pulls fenced code blocks (a line that is exactly three backticks up to the next such line) out of the
 * text and leaves a placeholder block in their place, so blank lines inside a fence never split it. An
 * unclosed fence is left as literal text.
 */
function extractFences(text: string): { text: string; fences: string[] } {
  const lines = text.split('\n');
  const out: string[] = [];
  const fences: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '```') {
      const close = lines.findIndex((l, j) => j > i && l.trim() === '```');
      if (close > i) {
        out.push('', `\uE000${fences.length}\uE000`, '');
        fences.push(lines.slice(i + 1, close).join('\n'));
        i = close;
        continue;
      }
    }
    out.push(lines[i]);
  }
  return { text: out.join('\n'), fences };
}

/**
 * Renders the small inline format of tile text / facts (**bold**, `code`, ``` fenced code, [label](url), `- ` and `1. ` lists,
 * blank line = paragraph) to escaped HTML using only p, strong, code, pre, a, ul, ol, li. `safeUrl` returns ''
 * for a rejected url, which then stays literal text.
 */
export function formatInline(text: string, safeUrl: (url: string) => string): string {
  const { text: stripped, fences } = extractFences(text.replace(/\uE000/g, '').replace(/\r\n?/g, '\n'));
  const blocks = stripped
    .split(/\n[ \t]*\n/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);
  return blocks
    .map((block) => {
      const fence = /^\uE000(\d+)\uE000$/.exec(block);
      if (fence) return `<pre><code>${escapeHtml(fences[Number(fence[1])])}</code></pre>`;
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
