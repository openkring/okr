import { describe, expect, it } from 'vitest';
import { stripTitleAccent, titleAccentHtml } from './title-accent';

describe('titleAccentHtml', () => {
  it('wraps the marked part in an accent span', () => {
    expect(titleAccentHtml('Die Energiewende beginnt **vor der Haustür**.'))
      .toBe('Die Energiewende beginnt <span class="accent">vor der Haustür</span>.');
  });
  it('escapes html', () => {
    expect(titleAccentHtml('a <b> & "c"')).toBe('a &lt;b&gt; &amp; &quot;c&quot;');
  });
  it('leaves a lone marker alone', () => {
    expect(titleAccentHtml('a ** b')).toBe('a ** b');
  });
  it('handles several accents', () => {
    expect(titleAccentHtml('**x** und **y**')).toBe('<span class="accent">x</span> und <span class="accent">y</span>');
  });
  it('does not render an empty accent', () => {
    expect(titleAccentHtml('****')).toBe('****');
  });
});

describe('stripTitleAccent', () => {
  it('removes the markers', () => {
    expect(stripTitleAccent('A **B** C')).toBe('A B C');
  });
});
