import { describe, expect, it } from 'vitest';
import { formatInline } from './inline-format.util';

const ok = (u: string) => (u.startsWith('https://') || u.startsWith('#') ? u : '');

describe('formatInline', () => {
  it('plain text is one escaped paragraph', () => expect(formatInline('a < b & c', ok)).toBe('<p>a &lt; b &amp; c</p>'));
  it('bold', () => expect(formatInline('**E-Banking.** Leitung', ok)).toBe('<p><strong>E-Banking.</strong> Leitung</p>'));
  it('link', () => expect(formatInline('an [PAR](https://www.partech.com/)', ok)).toBe('<p>an <a href="https://www.partech.com/">PAR</a></p>'));
  it('rejected url stays text', () => expect(formatInline('[x](javascript:alert(1))', ok)).toBe('<p>[x](javascript:alert(1))</p>'));
  it('unpaired markers stay literal', () => expect(formatInline('Preis [CHF] *neu', ok)).toBe('<p>Preis [CHF] *neu</p>'));
  it('bullets', () => expect(formatInline('- a\n- b', ok)).toBe('<ul><li>a</li><li>b</li></ul>'));
  it('numbered', () => expect(formatInline('1. a\n2. b', ok)).toBe('<ol><li>a</li><li>b</li></ol>'));
  it('blank line splits paragraphs', () => expect(formatInline('a\n\nb', ok)).toBe('<p>a</p><p>b</p>'));
  it('single newline is <br>', () => expect(formatInline('a\nb', ok)).toBe('<p>a<br>b</p>'));
  it('empty', () => expect(formatInline('  ', ok)).toBe(''));
  it('escapes a double quote in the url', () =>
    expect(formatInline('[x](https://a.ch/?q="1"&b=2)', ok)).toBe('<p><a href="https://a.ch/?q=&quot;1&quot;&amp;b=2">x</a></p>'));
  it('escapes html in label and list items', () =>
    expect(formatInline('- **<b>**\n- [<i>](https://a.ch)', ok)).toBe('<ul><li><strong>&lt;b&gt;</strong></li><li><a href="https://a.ch">&lt;i&gt;</a></li></ul>'));
  it('mixed block is a paragraph with br', () => expect(formatInline('- a\nb', ok)).toBe('<p>- a<br>b</p>'));
  it('normalises CRLF', () => expect(formatInline('a\r\n\r\nb', ok)).toBe('<p>a</p><p>b</p>'));
  it('inline code', () => expect(formatInline('`apps/` ordner', ok)).toBe('<p><code>apps/</code> ordner</p>'));
  it('code span is escaped and not formatted', () =>
    expect(formatInline('`**x** <b>`', ok)).toBe('<p><code>**x** &lt;b&gt;</code></p>'));
  it('lone backtick stays literal', () => expect(formatInline('a ` b', ok)).toBe('<p>a ` b</p>'));
  it('fenced block keeps a blank line as one pre', () =>
    expect(formatInline('```\na\n\nb\n```', ok)).toBe('<pre><code>a\n\nb</code></pre>'));
  it('fence content is escaped and unformatted', () =>
    expect(formatInline('```\n<script>x</script> **b** [x](javascript:alert(1))\n```', ok)).toBe(
      '<pre><code>&lt;script&gt;x&lt;/script&gt; **b** [x](javascript:alert(1))</code></pre>',
    ));
  it('unclosed fence stays literal', () => expect(formatInline('```\n<b>x', ok)).toBe('<p>```<br>&lt;b&gt;x</p>'));
  it('fence followed by a paragraph', () =>
    expect(formatInline('```\nx\n```\nnach', ok)).toBe('<pre><code>x</code></pre><p>nach</p>'));
});
